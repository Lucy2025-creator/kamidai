"""
v7.3 HearthPilot 桥接验证：编码器对齐 + checkpoint 前向 + 长驻桥接连通性。

产出（写入 training/v73/hearthpilot/）：
  * encoding_report.json：三个 checkpoint 的配置/词表规模；HP 原生状态参考前向；
    SoloStone 公开观测编码前向；bridge 子进程端到端连通结果。
  * summary.json：由 v73-hearthpilot-aggregate.py 依据真实对局逐局 jsonl 生成；
    本脚本仅在尚无真实对局汇总时写入兜底结论。

合规：不复制 AGPL 源码/权重；第三方模块仅按路径运行。所有原始大文件留在 .tmp/。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
import traceback
import importlib.util
from pathlib import Path
from typing import Any

import numpy as np
import torch

ROOT = Path(__file__).resolve().parents[1]
EXP = ROOT / "third_party" / "external-ai" / "amazingambundance-HearthPilot" / "exp"
CKPT_DIR = Path(os.environ.get("HP_CHECKPOINT_DIR", ROOT / ".tmp" / "hp-checkpoints"))
HP_OUT = ROOT / ".tmp" / "hp-out"
OBS_STREAM = ROOT / "training" / "v71" / "solo" / "obs-stream"
OUT_DIR = ROOT / "training" / "v73" / "hearthpilot"

if str(EXP) not in sys.path:
    sys.path.insert(0, str(EXP))
import train_autostone as ta  # noqa: E402

def _load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


enc = _load_module("v73_hearthpilot_encoder", ROOT / "scripts" / "v73-hearthpilot-encoder.py")


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def forward_row(model, cfg, row: dict[str, Any]) -> dict[str, Any]:
    hist = enc.empty_history()
    batch = ta.pack_states([row], "cpu", config=cfg)
    batch.update(ta.pack_history([hist], "cpu"))
    t0 = time.perf_counter()
    with torch.no_grad():
        out = model(batch)
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    value = float(out["value_logit"].reshape(-1)[0])
    logits = out["policy_logits"].reshape(-1, out["policy_logits"].shape[-1])[0]
    n_act = len(row.get("act_info", []))
    scores = logits[:n_act].cpu().numpy().tolist()
    return {
        "value": round(value, 6),
        "scoreMean": round(float(np.mean(scores)), 6) if scores else None,
        "scoreMax": round(float(np.max(scores)), 6) if scores else None,
        "finiteValue": bool(np.isfinite(value)),
        "finiteScores": bool(np.all(np.isfinite(scores))) if scores else True,
        "numActions": n_act,
        "numTokens": len(row.get("tok_ids", [])),
        "elapsedMs": round(elapsed_ms, 3),
    }


def load_reference_steps(max_steps: int) -> list[dict[str, Any]]:
    """从 HP 自对局 jsonl 抽若干含合法动作的 step（HP 原生状态参考集）。"""
    steps: list[dict[str, Any]] = []
    candidates = sorted(HP_OUT.glob("selfplay-*.jsonl"))
    for game_path in candidates:
        with game_path.open("r", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                game = json.loads(line)
                for step in game.get("Steps", []):
                    actions = step.get("Actions") or []
                    if actions and step.get("State"):
                        steps.append({"State": step["State"], "Actions": actions})
                        if len(steps) >= max_steps:
                            return steps
    return steps


def sample_solostone_obs() -> dict[str, Any]:
    """一个代表性 SoloStone 公开观测（己方 2 随从 2 手牌，敌方 2 随从）。"""
    return {
        "Self": {
            "HeroId": "MAGE",
            "Hp": 24, "Armor": 2, "Mana": 4,
            "HandCount": 2, "DeckCount": 22, "SecretCount": 0,
            "Hand": [
                {"CardId": "CORE_CS2_017", "Cost": 2, "Type": "MINION", "Atk": 3, "Health": 2},
                {"CardId": "EX1_277", "Cost": 3, "Type": "SPELL", "Atk": 0, "Health": 0},
            ],
            "Board": [
                {"Id": "CS2_121", "Atk": 2, "Hp": 3, "Taunt": True, "DivineShield": False,
                 "Lifesteal": False, "Poisonous": False, "Windfury": False, "Reborn": False, "Stealth": False},
                {"Id": "EX1_062", "Atk": 1, "Hp": 1, "Taunt": False, "DivineShield": True,
                 "Lifesteal": False, "Poisonous": True, "Windfury": False, "Reborn": False, "Stealth": False},
            ],
            "Weapon": {"Atk": 3, "Durability": 2},
            "Quests": [],
        },
        "Opponent": {
            "HeroId": "WARRIOR",
            "Hp": 28, "Armor": 0, "Mana": 3,
            "HandCount": 4, "DeckCount": 25, "SecretCount": 1,
            "Hand": [],
            "Board": [
                {"Id": "EX1_006", "Atk": 3, "Hp": 3, "Taunt": False, "DivineShield": False,
                 "Lifesteal": False, "Poisonous": False, "Windfury": False, "Reborn": False, "Stealth": False},
                {"Id": "CS2_122", "Atk": 1, "Hp": 2, "Taunt": True, "DivineShield": False,
                 "Lifesteal": False, "Poisonous": False, "Windfury": False, "Reborn": False, "Stealth": False},
            ],
            "Weapon": None,
            "Quests": [],
        },
    }


def sample_legal() -> list[dict[str, Any]]:
    return [
        {"type": "PLAY_CARD", "sourceId": "CORE_CS2_017", "sourceName": "Mana Wyrm",
         "targetId": None, "targetName": None, "chooseOne": -1},
        {"type": "MINION_ATTACK", "sourceId": "CS2_121", "sourceName": "Worgen",
         "targetId": "EX1_006", "targetName": "Raid Leader", "chooseOne": -1},
        {"type": "HERO_POWER", "sourceId": "HERO_08", "sourceName": "Fireblast",
         "targetId": "EX1_006", "targetName": "Raid Leader", "chooseOne": -1},
        {"type": "END_TURN", "sourceId": None, "sourceName": None,
         "targetId": None, "targetName": None, "chooseOne": -1},
    ]


def load_real_solostone_obs() -> tuple[dict[str, Any], list[dict[str, Any]], str] | None:
    """从 SoloStone v71 obs 流取一条真实观测；合法动作按场上/手牌 id 合成占位列表。

    注意：obs 是真实 SoloStone 局面；legal 仅为编码器/前向连通性占位，不代表引擎真实候选。
    """
    if not OBS_STREAM.is_dir():
        return None
    for jsonl in sorted(OBS_STREAM.glob("obs-*.jsonl")):
        with jsonl.open("r", encoding="utf-8") as fh:
            line = fh.readline().strip()
        if not line:
            continue
        record = json.loads(line)
        obs = record.get("obs", record)
        self_side = obs.get("Self") or obs.get("self") or {}
        opp_side = obs.get("Opponent") or obs.get("opponent") or {}
        legal: list[dict[str, Any]] = []
        hand = self_side.get("Hand") or self_side.get("hand") or []
        board = self_side.get("Board") or self_side.get("board") or []
        opp_board = opp_side.get("Board") or opp_side.get("board") or []
        for card in hand[:2]:
            cid = card.get("CardId") or card.get("cardId") or card.get("id")
            legal.append({"type": "PLAY_CARD", "sourceId": cid, "sourceName": card.get("name"),
                          "targetId": None, "targetName": None, "chooseOne": -1})
        if board and opp_board:
            legal.append({"type": "MINION_ATTACK", "sourceId": board[0].get("Id") or board[0].get("id"),
                          "sourceName": board[0].get("name"),
                          "targetId": opp_board[0].get("Id") or opp_board[0].get("id"),
                          "targetName": opp_board[0].get("name"), "chooseOne": -1})
        legal.append({"type": "END_TURN", "sourceId": None, "sourceName": None,
                      "targetId": None, "targetName": None, "chooseOne": -1})
        return obs, legal, jsonl.name
    return None


def run_bridge_e2e(checkpoints: list[Path], obs: dict[str, Any], legal: list[dict[str, Any]]) -> dict[str, Any]:
    """起长驻 bridge 子进程，发 decide 请求，校验回传结构。"""
    py = sys.executable
    bridge = ROOT / "scripts" / "v73-hearthpilot-bridge.py"
    cmd = [py, str(bridge)]
    for cp in checkpoints:
        cmd += ["--checkpoint", str(cp)]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, text=True, encoding="utf-8", bufsize=1)
    try:
        replies = []
        for slot, cp in enumerate(checkpoints):
            req = {"op": "decide", "slot": slot, "turn": 4, "playerId": 1, "obs": obs, "legal": legal}
            proc.stdin.write(json.dumps(req, ensure_ascii=False) + "\n")
            proc.stdin.flush()
            line = proc.stdout.readline()
            replies.append(json.loads(line))
        return {"ok": True, "replies": replies}
    except Exception as exc:  # noqa: BLE001
        err = proc.stderr.read() if proc.stderr else ""
        return {"ok": False, "error": f"{type(exc).__name__}: {exc}", "stderr": err[:2000]}
    finally:
        try:
            proc.stdin.close()
            proc.terminate()
            proc.wait(timeout=10)
        except Exception:
            proc.kill()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--reference-steps", type=int, default=24)
    args = parser.parse_args()

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    report: dict[str, Any] = {
        "environment": {
            "python": sys.version.split()[0],
            "torch": torch.__version__,
            "numpy": np.__version__,
            "device": "cpu",
            "note": "CPU torch 2.15.0+cpu；未使用 CUDA。",
        },
        "checkpoints": [],
        "referenceForward": [],
        "encodedForward": [],
        "realObsForward": [],
        "bridgeE2E": {},
    }

    pts = sorted(CKPT_DIR.glob("*.pt"))
    if not pts:
        print("ERROR: no checkpoints under", CKPT_DIR)
        return 2

    reference_steps = load_reference_steps(args.reference_steps)
    report["referenceStepCount"] = len(reference_steps)

    obs = sample_solostone_obs()
    legal = sample_legal()

    models: list[tuple[Any, Any, dict[str, int], Path]] = []
    for pt in pts:
        rec: dict[str, Any] = {
            "name": pt.name,
            "sizeMB": round(pt.stat().st_size / 1024 / 1024, 2),
            "sha256": sha256_of(pt),
        }
        try:
            model, vocab = ta.load_checkpoint(pt, "cpu")
            model.eval()
            cfg = model.config
            rec["officialReconstruct"] = True
            rec["config"] = {k: (v if not isinstance(v, (list, dict)) else str(v))
                             for k, v in vars(cfg).items()}
            rec["vocabSize"] = len(vocab)
            rec["paramCount"] = sum(p.numel() for p in model.parameters())
            models.append((model, cfg, vocab, pt))
        except Exception as exc:  # noqa: BLE001
            rec["officialReconstruct"] = False
            rec["error"] = f"{type(exc).__name__}: {exc}"
            rec["traceback"] = traceback.format_exc()
        report["checkpoints"].append(rec)

    # 参考前向：HP 原生状态（encode_state 由上游提供，验证 Python 侧 pack/前向通路）。
    for i, step in enumerate(reference_steps):
        if not models:
            break
        model, cfg, vocab, _ = models[i % len(models)]
        try:
            row = ta.encode_state(step, vocab, actions=True, config=cfg)
            report["referenceForward"].append(forward_row(model, cfg, row))
        except Exception as exc:  # noqa: BLE001
            report["referenceForward"].append({"ok": False, "error": f"{type(exc).__name__}: {exc}"})

    # 编码前向：我们的公开观测编码器。
    for model, cfg, vocab, pt in models:
        try:
            encoded = enc.encode_observation(obs, legal, vocab,
                                             turn=4, player_id=1, max_comp=cfg.max_comp)
            report["encodedForward"].append({
                "model": pt.name,
                **forward_row(model, cfg, encoded.row),
                "maskedChannels": encoded.masked_channels,
            })
        except Exception as exc:  # noqa: BLE001
            report["encodedForward"].append({
                "model": pt.name, "ok": False,
                "error": f"{type(exc).__name__}: {exc}",
                "traceback": traceback.format_exc(),
            })

    # 真实 SoloStone 观测编码前向（obs 来自 v71 obs 流；legal 为占位）。
    real = load_real_solostone_obs()
    if real is not None:
        real_obs, real_legal, real_file = real
        report["realObsSource"] = real_file
        for model, cfg, vocab, pt in models:
            try:
                encoded = enc.encode_observation(real_obs, real_legal, vocab,
                                                  turn=4, player_id=1, max_comp=cfg.max_comp)
                report["realObsForward"].append({
                    "model": pt.name,
                    **forward_row(model, cfg, encoded.row),
                    "maskedChannels": encoded.masked_channels,
                })
            except Exception as exc:  # noqa: BLE001
                report["realObsForward"].append({
                    "model": pt.name, "ok": False,
                    "error": f"{type(exc).__name__}: {exc}",
                    "traceback": traceback.format_exc(),
                })

    # 桥接子进程端到端。
    report["bridgeE2E"] = run_bridge_e2e(pts, obs, legal)

    def _timing(rows: list[dict[str, Any]]) -> dict[str, Any]:
        ms = [r["elapsedMs"] for r in rows if "elapsedMs" in r and r.get("finiteValue")]
        if not ms:
            return {"decisions": 0, "meanMs": None, "medianMs": None, "maxMs": None}
        return {
            "decisions": len(ms),
            "meanMs": round(float(np.mean(ms)), 3),
            "medianMs": round(float(np.median(ms)), 3),
            "maxMs": round(float(np.max(ms)), 3),
        }

    report["timing"] = {
        "referenceForward": _timing(report["referenceForward"]),
        "encodedForward": _timing(report["encodedForward"]),
        "realObsForward": _timing(report["realObsForward"]),
    }

    (OUT_DIR / "encoding_report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    # summary.json 由 v73-hearthpilot-aggregate.py 依据真实对局逐局 jsonl 生成；
    # 若已存在真实对局汇总（realCrossEngineMatch=true），本验证脚本不覆盖，仅保留前向证据 encoding_report.json。
    existing_summary = OUT_DIR / "summary.json"
    if existing_summary.exists():
        try:
            if json.loads(existing_summary.read_text(encoding="utf-8")).get("realCrossEngineMatch") is True:
                print("kept existing aggregate summary.json (real cross-engine match)")
                return 0
        except json.JSONDecodeError:
            pass

    summary = build_summary(report)
    existing_summary.write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    print(json.dumps({"checkpoints": len(report["checkpoints"]),
                      "referenceForward": len(report["referenceForward"]),
                      "encodedForward": len(report["encodedForward"]),
                      "bridgeE2E": report["bridgeE2E"].get("ok")}, ensure_ascii=False, indent=2))
    print("wrote", OUT_DIR / "encoding_report.json")
    print("wrote", OUT_DIR / "summary.json")
    return 0


def build_summary(report: dict[str, Any]) -> dict[str, Any]:
    enc_ok = [r for r in report["encodedForward"] if r.get("finiteValue") and r.get("finiteScores")]
    real_ok = [r for r in report["realObsForward"] if r.get("finiteValue") and r.get("finiteScores")]
    bridge_ok = bool(report["bridgeE2E"].get("ok"))
    return {
        "schema": 1,
        "phase": "v7.3-hearthpilot-bridge",
        "realCrossEngineMatch": False,
        "realMatchNote": "本离线 subtask 未跑通 KAMIDAI v6.5 vs HP 真实对局；未计入 Elo 榜。"
                          "HP 原生状态由其 .NET 宿主内部事实生成，SoloStone 公开观测存在不可补的状态缺口，"
                          "且两个引擎均无现成跨引擎策略钩子。详见 docs/v73-hearthpilot.md。",
        "kamidaiModel": {
            "version": "v6.5",
            "tag": "v65-final",
            "weightsFile": "training/v72/versions/v6.5.json",
            "featureDim": 20,
            "kind": "20 维 logistic 回归 vModel + 连招搜索（JS expert）",
        },
        "hpCheckpoints": [
            {"name": c["name"], "sizeMB": c["sizeMB"], "vocabSize": c.get("vocabSize"),
             "reconstructed": c.get("officialReconstruct")}
            for c in report["checkpoints"]
        ],
        "encoder": {
            "script": "scripts/v73-hearthpilot-encoder.py",
            "bridge": "scripts/v73-hearthpilot-bridge.py",
            "verify": "scripts/v73-hearthpilot-verify.py",
            "encodedForwardOk": len(enc_ok),
            "encodedForwardTotal": len(report["encodedForward"]),
            "realObsForwardOk": len(real_ok),
            "realObsForwardTotal": len(report["realObsForward"]),
            "realObsSource": report.get("realObsSource"),
            "bridgeE2Eok": bridge_ok,
            "timing": report.get("timing", {}),
            "maskedChannels": report["encodedForward"][0].get("maskedChannels", [])
            if report["encodedForward"] else [],
        },
        "matchStats": {
            "games": 0, "wins": 0, "losses": 0, "draws": 0,
            "winrate": None, "ci95Lower": None, "ci95Upper": None,
            "avgTurns": None, "avgDecisions": None, "avgDecisionMs": None,
            "errors": 0, "wallSeconds": None,
        },
        "agplIsolation": {
            "source": "third_party/external-ai/ (gitignored, AGPL-3.0-or-later)",
            "weights": ".tmp/hp-checkpoints/ (gitignored)",
            "experimentHost": ".tmp/hp-out/ (gitignored); 未复制 AGPL 代码到 docs/ 或 training/",
            "note": "training/v73/hearthpilot/ 与 scripts/v73-hearthpilot-* 仅含自研代码、配置与结果。",
        },
        "limitations": [
            "编码器只覆盖公开观测可得的 HP 通道；死亡反击/战斗呐喊/法术派系/冲锋/就绪标记/牌库剩余身份/历史事件等缺失。",
            "未接入上游 prepare_policy_rows（EOT dead-feature 掩码）；前向仅作连通性与有限性验证，分数不代表 HP 真实判断。",
            "两个引擎（HP FasterStone / SoloStone）为独立 fork，无现成跨引擎策略钩子；把 HP 作为对手策略需要新增独立宿主并移植 HP 快照事实层。",
        ],
    }


if __name__ == "__main__":
    raise SystemExit(main())
