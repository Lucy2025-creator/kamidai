"""KAMIDAI v7.7 · HP 教师评测。

两种模式：
  1) 离线标签评测（默认）：加载 checkpoint，在 HP 轨迹数据上对 HP 标签计算
     CE / top1 / KL / 价值对数损失，按弱项牌组分组。
  2) 宿主闭环对局（--host-games N）：调用 v77 宿主 exe，受测侧走现有模型桥接，
     HP 侧走离线桥接；记录每弱项牌组胜率/局数。torch 蒸馏权重接入宿主的侧车
     桥接尚未完成（见 docs/v77-hp-train.md 缺口清单），此模式先以默认专家策略
     验证 HP 已进入闭环对手池。

合规：只读公开 obs；HP 第三方 AGPL 源码/权重不并入发布产物；本脚本不修改 v3/fast/monitor。
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path
from typing import Dict, List, Optional

import numpy as np
import torch
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from training.v77.dataset import SHARD_KEYS, make_batch, split_by_gid  # noqa: E402
from training.v77.model_v77 import V77Net  # noqa: E402
from training.v77.encoding import load_vocab  # noqa: E402
import hp_adapter as ha  # noqa: E402
from common import (  # noqa: E402
    CKPT_DIR, DATA_DIR, HOST_EXE, HP_CHECKPOINT, HP_OUT_DIR, PYTHON_BIN,
    RESULTS_DIR, WEAK_DECK_IDS, load_weak_decks,
)


def load_arr() -> Dict[str, np.ndarray]:
    files = sorted(DATA_DIR.glob("*.npz"))
    if not files:
        raise SystemExit(f"[hp-eval] 无数据分片于 {DATA_DIR}")
    merged: Dict[str, List[np.ndarray]] = {k: [] for k in SHARD_KEYS}
    extra: Dict[str, List[np.ndarray]] = {"hp_index": [], "hp_soft": [], "hp_value": [], "deck_id": []}
    for f in files:
        z = np.load(f, allow_pickle=True)
        for k in SHARD_KEYS:
            merged[k].append(z[k])
        for k in extra:
            extra[k].append(z[k])
    out: Dict[str, np.ndarray] = {k: np.concatenate(v, axis=0) for k, v in merged.items()}
    for k, v in extra.items():
        out[k] = np.concatenate(v, axis=0)
    return out


def offline_eval(checkpoint: Optional[Path], device: str, split: str, batch: int) -> Dict[str, object]:
    arr = load_arr()
    vocab = ha.build_extended_vocab()
    n_decks = len(vocab["classes"])
    model = V77Net(vocab, n_decks).to(device)
    if checkpoint and checkpoint.exists():
        ck = torch.load(checkpoint, map_location=device, weights_only=False)
        ha.load_compatible(model, ck)
    else:
        print(f"[hp-eval] 未找到 checkpoint {checkpoint}，以初始权重评测（基线对照）", flush=True)
    model.eval()

    train_idx, val_idx = split_by_gid(arr["gid"])
    idx = val_idx if split == "val" else np.arange(len(arr["gid"]))

    ce = top = kl = vl = 0.0
    n = 0
    per: Dict[str, Dict[str, int]] = {}
    for s in range(0, len(idx), batch):
        sel = idx[s:s + batch]
        b = make_batch(arr, sel, device)
        # 旧分片 global 宽度落后于当前编码（G）；右侧零填充对齐模型宽度。
        from training.v77.encoding import G
        g = b["global"]
        if g.shape[1] < G:
            b["global"] = torch.cat(
                [g, torch.zeros(g.shape[0], G - g.shape[1], device=device)], dim=1)
        with torch.no_grad():
            o = model(b)
        logits = o["policyLogits"].float()
        hp_idx = torch.from_numpy(arr["hp_index"][sel]).to(device)
        hp_soft = torch.from_numpy(arr["hp_soft"][sel]).to(device)
        mask = b["actMask"] > 0
        logp = F.log_softmax(logits, -1)
        nll = -logp.gather(1, hp_idx.unsqueeze(1)).squeeze(1)
        pred = logits.masked_fill(~mask, -1e9).argmax(-1)
        teacher = hp_soft * mask.float()
        teacher = teacher / teacher.sum(1, keepdim=True).clamp(min=1e-6)
        kld = (teacher * (torch.log(teacher.clamp(min=1e-9)) - logp)).sum(1)
        p = o["value"].float().clamp(1e-6, 1 - 1e-6)
        vll = -(b["value"] * torch.log(p) + (1 - b["value"]) * torch.log(1 - p))
        B = len(sel)
        ce += float(nll.sum()); top += int((pred == hp_idx).sum())
        kl += float(kld.sum()); vl += float(vll.sum()); n += B
        for d, ok in zip(arr["deck_id"][sel], (pred == hp_idx).cpu().numpy()):
            rec = per.setdefault(str(d), {"rows": 0, "top1": 0})
            rec["rows"] += 1
            rec["top1"] += int(ok)
    n = max(1, n)
    return {
        "checkpoint": str(checkpoint) if checkpoint else None,
        "split": split, "n": n,
        "CE": round(ce / n, 4), "top1": round(top / n, 4), "KL": round(kl / n, 4),
        "valueLogloss": round(vl / n, 4),
        "perDeck": {d: {"rows": r["rows"], "top1": round(r["top1"] / r["rows"], 4)} for d, r in per.items()},
    }


def wilson_ci(wins: float, n: int, z: float = 1.96) -> Dict[str, object]:
    if n == 0:
        return {"winrate": 0.0, "lower": 0.0, "upper": 0.0, "n": 0, "wins": 0}
    p = wins / n
    denom = 1 + z * z / n
    center = (p + z * z / (2 * n)) / denom
    half = z * __import__("math").sqrt(max(0, p * (1 - p) / n) + z * z / (4 * n * n)) / denom
    return {
        "winrate": round(p, 4),
        "lower": round(max(0.0, center - half), 4),
        "upper": round(min(1.0, center + half), 4),
        "n": n, "wins": round(wins, 2),
    }


def host_eval(games: int, weights: str, seed_start: int, our_policy: str,
              v77_weights: str, tag: str, only_decks: Optional[set] = None) -> Dict[str, object]:
    """HP 进入闭环对手池的宿主对局。受测侧策略：node 专家桥接 或 v77 蒸馏权重侧车。"""
    weak = load_weak_decks()
    if only_decks:
        weak = [d for d in weak if d["id"] in only_decks]
    HP_OUT_DIR.mkdir(parents=True, exist_ok=True)
    TRAJ = HP_OUT_DIR / "trajectories"
    TRAJ.mkdir(parents=True, exist_ok=True)
    results: Dict[str, object] = {
        "gamesPerPair": games, "ourPolicy": our_policy, "v77Weights": v77_weights,
        "matchups": [],
    }
    env = {
        **__import__("os").environ,
        "DOTNET_ROOT": str(ROOT / ".tmp" / "dotnet-sdk"),
        "DOTNET_CLI_HOME": str(ROOT / ".tmp" / "dotnet-home"),
        "HOME": str(ROOT / ".tmp" / "dotnet-home"),
        "TEMP": str(ROOT / ".tmp" / "msbuild-temp"),
        "TMP": str(ROOT / ".tmp" / "msbuild-temp"),
    }
    for deck in weak:
        did = deck["id"]
        out = HP_OUT_DIR / f"host-eval-{tag}-{did}.jsonl"
        traj = TRAJ / f"host-eval-{tag}-{did}.jsonl"
        cmd = [
            str(HOST_EXE), "--root", str(ROOT),
            "--python", str(PYTHON_BIN), "--checkpoint", str(HP_CHECKPOINT),
            "--games", str(games), "--mirror", "--decks", did,
            "--deck-file", str(ROOT / "training" / "v77" / "hp-train" / "weak-decks.json"),
            "--out", str(out), "--traj-out", str(traj), "--seed-start", str(seed_start),
            "--our-policy", our_policy,
        ]
        if our_policy == "v77":
            cmd += ["--v77-weights", v77_weights]
        else:
            cmd += ["--weights", weights]
        proc = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=1800)

        wins = losses = draws = fails = 0
        first = {"n": 0, "wins": 0.0, "draws": 0}
        second = {"n": 0, "wins": 0.0, "draws": 0}
        decisions = 0
        stdout_summary: Dict[str, object] = {}
        if out.exists():
            for line in out.read_text(encoding="utf-8").splitlines():
                if not line.strip():
                    continue
                r = json.loads(line)
                seat = r.get("seat")
                decisions += r.get("decisions", 0)
                if r.get("failure"):
                    fails += 1
                elif r["winner"] == 0:
                    draws += 1
                    if seat == 1:
                        first["n"] += 1; first["draws"] += 1
                    else:
                        second["n"] += 1; second["draws"] += 1
                elif r["kamidaWon"]:
                    wins += 1
                    if seat == 1:
                        first["n"] += 1; first["wins"] += 1
                    else:
                        second["n"] += 1; second["wins"] += 1
                else:
                    losses += 1
                    if seat == 1:
                        first["n"] += 1
                    else:
                        second["n"] += 1
        try:
            if proc.stdout.strip():
                stdout_summary = json.loads(proc.stdout.strip().splitlines()[-1])
        except Exception:
            pass
        n = wins + losses + draws
        eff_wins = wins + 0.5 * draws
        results["matchups"].append({
            "deck": did, "games": n, "wins": wins, "losses": losses, "draws": draws,
            "failures": fails, "decisions": decisions,
            "winrate": round(eff_wins / n, 4) if n else None,
            "wilson95": wilson_ci(eff_wins, n),
            "first": {**first, "winrate": round(first["wins"] / first["n"], 4) if first["n"] else None},
            "second": {**second, "winrate": round(second["wins"] / second["n"], 4) if second["n"] else None},
            "sampleSufficient": n >= 100,
            "ourDecisions": stdout_summary.get("ourDecisions"),
            "ourFailures": stdout_summary.get("ourFailures"),
            "ourLastError": stdout_summary.get("ourLastError"),
            "hpDecisions": stdout_summary.get("hpDecisions"),
            "hpFailures": stdout_summary.get("hpFailures"),
            "returnCode": proc.returncode,
        })
    return results


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--checkpoint", default=str(CKPT_DIR / "weights-v77-hp-smoke-best.pt"))
    ap.add_argument("--split", default="val", choices=["val", "all"])
    ap.add_argument("--batch", type=int, default=32)
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--host-games", type=int, default=0)
    ap.add_argument("--weights", default="src/v5/expert-weights.js")
    ap.add_argument("--our-policy", default="node", choices=["node", "v77"])
    ap.add_argument("--v77-weights", default="")
    ap.add_argument("--seed-start", type=int, default=77001)
    ap.add_argument("--tag", default="v77-hp-smoke")
    ap.add_argument("--only-decks", default="", help="逗号分隔弱项牌组白名单；空=全部 6 套")
    ap.add_argument("--no-offline", action="store_true", help="跳过教师分片离线 top1（纯采集/闭环）")
    a = ap.parse_args()

    device = torch.device(a.device)
    torch.set_num_threads(4)
    report: Dict[str, object] = {"generatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
                                "weakDecks": WEAK_DECK_IDS}
    if not a.no_offline:
        report["offline"] = offline_eval(Path(a.checkpoint), device, a.split, a.batch)
    if a.host_games > 0:
        only = {d.strip() for d in a.only_decks.split(",") if d.strip()}
        report["host"] = host_eval(a.host_games, a.weights, a.seed_start, a.our_policy,
                                   a.v77_weights, a.tag, only)

    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    out = RESULTS_DIR / f"eval-hp-{a.tag}.json"
    out.write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({"offline": report.get("offline"), "host": report.get("host"), "out": str(out)},
                     ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
