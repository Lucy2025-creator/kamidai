"""KAMIDAI v7.8 · 闭环特征/动作空间对齐诊断。

目的：判断 13.33% 闭环胜率是「编码/动作空间错配」还是「纯 BC 上限」。
方法：回放 host-eval 轨迹（HP 观测 + HP 标签），分别走两条编码路径：
  A) 数据集路径：normalize_obs/legal → encode_row → make_batch → 模型前向（与离线 top1 同口径）；
  B) 侧车路径：复刻 policy_server.decide 的归一化/编码/前向（与真机闭环同口径）。
对比两路编码张量是否一致，模型 argmax 与 HP 标签是否命中；按动作类型/牌组拆解，
统计 OOV source/target、choose-one、side 视角、mask 长度、选中动作 source/target 映射。

合规：只读公开观测；不读取对手手牌/牌库/奥秘身份；不复制 HP 第三方权重。
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np
import torch

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from training.v77.encoding import encode_row, load_vocab, MAX_ACT  # noqa: E402
from training.v77.dataset import make_batch, split_by_gid  # noqa: E402
from training.v77.model_v77 import V77Net  # noqa: E402
from common import (  # noqa: E402
    DATA_DIR, RESULTS_DIR, WEAK_DECK_IDS, normalize_legal, normalize_obs,
)

TYPE_KEYS = ["END_TURN", "HERO_POWER", "MINION_ATTACK", "HERO_ATTACK",
             "PLAY_CARD", "CHOOSE", "TRADE_CARD", "ACTIVATE_OLD_GOD", "OTHER"]


def build_ex(rec: Dict[str, Any], vocab: Dict) -> Optional[Dict[str, Any]]:
    obs = normalize_obs(rec.get("obs", {}) or {})
    legal = normalize_legal(rec.get("legalActions", []) or [])
    if not legal:
        return None
    our_cls = obs["self"]["heroClass"] or "OTHER"
    opp_cls = obs["opponent"]["heroClass"] or "OTHER"
    player_side = rec.get("hpSide") or ("player" if rec.get("playerId") == 1 else "opponent")
    row = {
        "obs": obs, "legalActions": legal, "actionIndex": int(rec.get("hpIndex", 0)),
        "playerSide": player_side, "turn": rec.get("turn", 0),
        "gameId": rec.get("gameId", ""),
    }
    game = {"winnerSide": "player" if rec.get("winner") == 1 else "opponent",
            "ourClass": our_cls, "oppClass": opp_cls}
    ex = encode_row(row, game, vocab)
    if ex is None:
        return None
    return {"ex": ex, "legal": legal, "obs": obs, "our_cls": our_cls, "opp_cls": opp_cls,
            "playerSide": player_side}


def encode_server_path(rec: Dict[str, Any], vocab: Dict) -> Optional[Dict[str, Any]]:
    """复刻 policy_server.decide（wrapper 归一化修复后）。"""
    raw_self = (rec.get("obs", {}) or {}).get("Self", (rec.get("obs", {}) or {}).get("self", {}))
    raw_foe = (rec.get("obs", {}) or {}).get("Opponent", (rec.get("obs", {}) or {}).get("opponent", {}))
    obs = normalize_obs({"self": raw_self, "opponent": raw_foe})
    legal = normalize_legal(rec.get("legalActions", []) or [])
    if not legal:
        return None
    our_cls = obs["self"]["heroClass"] or "OTHER"
    opp_cls = obs["opponent"]["heroClass"] or "OTHER"
    ps = rec.get("hpSide") or ("player" if rec.get("playerId") == 1 else "opponent")
    row = {"obs": obs, "legalActions": legal, "actionIndex": int(rec.get("hpIndex", 0)),
           "playerSide": ps, "turn": rec.get("turn", 0), "gameId": rec.get("gameId", "")}
    game = {"winnerSide": "player", "ourClass": our_cls, "oppClass": opp_cls}
    return encode_row(row, game, vocab)


def tensor_dict(ex: Dict[str, Any]) -> Dict[str, np.ndarray]:
    out = {}
    for k in ("global", "sb_cid", "sb_feat", "sb_mask", "fb_cid", "fb_feat", "fb_mask",
              "h_cid", "h_feat", "h_mask", "sp_cid", "sp_mask", "fp_cid", "fp_mask",
              "act_type", "act_src", "act_tgt", "act_src_side", "act_tgt_side", "act_mask"):
        out[k] = np.asarray(ex[k])
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--checkpoint", default=str(DATA_DIR.parent / "checkpoints" / "weights-v77-hp-r4-best.pt"))
    ap.add_argument("--files", nargs="*", default=None)
    ap.add_argument("--max-rows", type=int, default=0)
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--tag", default="r4-best")
    a = ap.parse_args()

    torch.set_num_threads(2)
    device = torch.device(a.device)
    vocab = load_vocab()
    ck = torch.load(a.checkpoint, map_location=device, weights_only=False)
    n_decks = len(ck.get("decks") or vocab["classes"])
    model = V77Net(vocab, n_decks).to(device)
    model.load_state_dict(ck["stateDict"])
    model.eval()

    files = [Path(f) for f in a.files] if a.files else sorted(
        (DATA_DIR.parent.parent.parent / ".tmp" / "hp-v77-out" / "trajectories").glob("host-eval-*.jsonl"))
    # 只取 host-eval 闭环轨迹（排除 collect/expand/smoke）。
    files = [f for f in files if "host-eval" in f.name]

    rows: List[Dict[str, Any]] = []
    skipped = {"failure": 0, "no_winner": 0, "encode_none": 0, "bad_index": 0}
    skew = {"server_none": 0, "tensor_mismatch": 0, "server_vs_dataset_diff": 0}

    for fp in files:
        if not fp.exists():
            continue
        for line in fp.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            rec = json.loads(line)
            if rec.get("failure"):
                skipped["failure"] += 1
                continue
            if rec.get("winner") in (0, None):
                skipped["no_winner"] += 1
                continue
            built = build_ex(rec, vocab)
            if built is None:
                skipped["encode_none"] += 1
                continue
            ex, legal = built["ex"], built["legal"]
            if ex["act_idx"] < 0 or ex["act_idx"] >= len(legal):
                skipped["bad_index"] += 1
                continue

            # B 路：侧车编码路径
            ex_srv = encode_server_path(rec, vocab)
            if ex_srv is None:
                skew["server_none"] += 1
            else:
                dA, dB = tensor_dict(ex), tensor_dict(ex_srv)
                mismatch = False
                for k in dA:
                    if dA[k].shape != dB[k].shape or not np.allclose(dA[k], dB[k], atol=1e-6):
                        mismatch = True
                if mismatch:
                    skew["tensor_mismatch"] += 1

            # 前向（数据集路径编码）
            arr = {k: np.asarray([ex[k]]) for k in ex}
            batch = make_batch(arr, np.array([0]), device)
            with torch.no_grad():
                o = model(batch)
            logits = o["policyLogits"][0].float()
            mask = batch["actMask"][0].bool()
            logits = logits.masked_fill(~mask, -1e9)
            pred = int(logits.argmax(-1))
            probs = torch.softmax(logits, -1)
            hp_idx = int(ex["act_idx"])
            hit = pred == hp_idx

            hp_act = legal[hp_idx]
            pred_act = legal[pred] if pred < len(legal) else {}
            id_to_idx = vocab["idToIdx"]
            def oov(cid: Any) -> bool:
                return bool(cid) and cid not in id_to_idx and not str(cid).startswith("HERO_") and cid != "coin"

            rows.append({
                "file": fp.name, "deck": rec.get("deckB") or rec.get("deckA") or "unknown",
                "turn": rec.get("turn", 0), "playerSide": built["playerSide"],
                "nLegal": len(legal), "hit": hit,
                "hpType": hp_act.get("type"), "predType": pred_act.get("type"),
                "hpSrc": hp_act.get("sourceId"), "predSrc": pred_act.get("sourceId"),
                "hpTgt": hp_act.get("targetId"), "predTgt": pred_act.get("targetId"),
                "chooseOne": hp_act.get("chooseOne"),
                "hpSrcOov": oov(hp_act.get("sourceId")), "hpTgtOov": oov(hp_act.get("targetId")),
                "predSrcOov": oov(pred_act.get("sourceId")), "predTgtOov": oov(pred_act.get("targetId")),
                "srcMatch": hp_act.get("sourceId") == pred_act.get("sourceId"),
                "tgtMatch": hp_act.get("targetId") == pred_act.get("targetId"),
                "hpProb": round(float(probs[hp_idx]), 4),
                "predProb": round(float(probs[pred]), 4),
                "overMaxAct": len(legal) > MAX_ACT,
            })
            if a.max_rows and len(rows) >= a.max_rows:
                break
        if a.max_rows and len(rows) >= a.max_rows:
            break

    n = len(rows)
    hits = sum(r["hit"] for r in rows)
    by_type: Dict[str, Dict[str, int]] = {}
    by_deck: Dict[str, Dict[str, Any]] = {}
    for r in rows:
        t = r["hpType"] or "OTHER"
        tt = by_type.setdefault(t, {"n": 0, "hit": 0, "srcMatch": 0, "tgtMatch": 0,
                                    "chooseOne": 0, "hpSrcOov": 0, "hpTgtOov": 0})
        tt["n"] += 1
        tt["hit"] += int(r["hit"])
        tt["srcMatch"] += int(r["srcMatch"])
        tt["tgtMatch"] += int(r["tgtMatch"])
        tt["chooseOne"] += int(r["chooseOne"] is not None)
        tt["hpSrcOov"] += int(r["hpSrcOov"])
        tt["hpTgtOov"] += int(r["hpTgtOov"])
        dk = by_deck.setdefault(r["deck"], {"n": 0, "hit": 0, "srcMatch": 0, "tgtMatch": 0})
        dk["n"] += 1
        dk["hit"] += int(r["hit"])
        dk["srcMatch"] += int(r["srcMatch"])
        dk["tgtMatch"] += int(r["tgtMatch"])

    for t, v in by_type.items():
        v["top1"] = round(v["hit"] / v["n"], 4) if v["n"] else None
        v["srcMatchRate"] = round(v["srcMatch"] / v["n"], 4) if v["n"] else None
        v["tgtMatchRate"] = round(v["tgtMatch"] / v["n"], 4) if v["n"] else None
    for d, v in by_deck.items():
        v["top1"] = round(v["hit"] / v["n"], 4) if v["n"] else None
        v["srcMatchRate"] = round(v["srcMatch"] / v["n"], 4) if v["n"] else None
        v["tgtMatchRate"] = round(v["tgtMatch"] / v["n"], 4) if v["n"] else None

    summary = {
        "generatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "checkpoint": a.checkpoint, "tag": a.tag, "device": a.device,
        "total": n, "hit": hits, "top1": round(hits / n, 4) if n else None,
        "skipped": skipped, "skew": skew,
        "nLegal": {"min": min((r["nLegal"] for r in rows), default=0),
                   "max": max((r["nLegal"] for r in rows), default=0),
                   "mean": round(float(np.mean([r["nLegal"] for r in rows])), 2) if rows else 0},
        "overMaxAct": sum(r["overMaxAct"] for r in rows),
        "chooseOne": sum(r["chooseOne"] is not None for r in rows),
        "hpSrcOov": sum(r["hpSrcOov"] for r in rows),
        "hpTgtOov": sum(r["hpTgtOov"] for r in rows),
        "byType": by_type, "byDeck": by_deck,
        # 错配样本（最多 200 条）便于人工核对。
        "mismatches": [r for r in rows if not r["hit"]][:200],
    }
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    out = RESULTS_DIR / f"diagnose-{a.tag}.json"
    out.write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({"total": n, "hit": hits, "top1": summary["top1"],
                      "tensorMismatch": skew["tensor_mismatch"], "serverNone": skew["server_none"],
                      "out": str(out)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
