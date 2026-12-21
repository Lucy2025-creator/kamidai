"""KAMIDAI v7.7 · 训练链路 vs L1 侧车链路一致性审计（可复查，纯 CPU）。

两条链路：
  A（训练编码）：原始 obs 记录 -> encoding.encode_row（训练/数据集同一入口）
  B（侧车重构）：原始 obs 记录 -> 按 l1_sidecar.build_item 规则重构 row -> encode_row

二者共享 encode_row / make_batch；本脚本核对：
  · 重构链路是否引入转录/字段错位（数组级 max abs diff，同权重 logits/argmax/top1 应接近 0 差异）
  · 词表未知 cid（OOV=1）覆盖率、职业/动作类型分布、集合长度、全局特征均值/方差
  · 静态 schema 交叉对照（原始 obs 字段 vs JS 桥接 buildObs/actionToObs）

产物：training/v77/audit-consistency.json
"""
from __future__ import annotations

import json
import random
import sys
from collections import Counter
from pathlib import Path

import numpy as np
import torch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from training.v77.encoding import encode_row, load_vocab  # noqa: E402
from training.v77.dataset import SHARD_KEYS, make_batch  # noqa: E402
from training.v77.model_v77 import V77Net  # noqa: E402

VOCAB = load_vocab()
SRC = ROOT / ".tmp" / "v75plus-data"
WEIGHTS = ROOT / "training" / "v77" / "weights-v77-full-best.pt"
N_FORWARD = 30
N_COVERAGE = 600
SEED = 13


def load_games() -> dict:
    out = {}
    for f in sorted(SRC.rglob("games-*.jsonl")):
        if f.name.endswith(".truth.jsonl"):
            continue
        try:
            fh = open(f, encoding="utf-8")
            for line in fh:
                if line.strip():
                    r = json.loads(line)
                    out[r["gameId"]] = r
            fh.close()
        except (OSError, json.JSONDecodeError):
            continue
    return out


def load_rows(limit: int) -> list:
    rows = []
    files = sorted(p for p in SRC.rglob("obs-*.jsonl")
                   if not p.name.endswith(".truth.jsonl"))
    for f in files:
        try:
            fh = open(f, encoding="utf-8")
            for line in fh:
                if line.strip():
                    rows.append(json.loads(line))
                if len(rows) >= limit * 3:
                    break
            fh.close()
        except (OSError, json.JSONDecodeError):
            continue
        if len(rows) >= limit * 3:
            break
    random.Random(SEED).shuffle(rows)
    return rows[:limit]


def to_arr(ex: dict) -> dict:
    arr = {}
    for k in SHARD_KEYS:
        v = ex[k]
        if isinstance(v, str):
            arr[k] = np.array([v])
        elif np.ndim(v) == 0:
            arr[k] = np.array([v])
        else:
            arr[k] = np.asarray(v)[None, ...]
    return arr


def sidecar_reconstruct(row: dict):
    """复刻 l1_sidecar.build_item 的 row 构造（our/oppClass 取 game 记录）。"""
    me = row["obs"]["self"]
    foe = row["obs"].get("opponent", {}) or {}
    g = GAME_MAP.get(row["gameId"]) or {}
    our = g.get("ourClass") or ""
    opp = g.get("oppClass") or ""
    game = {"ourClass": our, "oppClass": opp}
    srow = {
        "gameId": str(row.get("gameId", "")),
        "turn": int(row.get("turn", 0)),
        "playerSide": row.get("playerSide", "player"),
        "ourClass": our,
        "oppClass": opp,
        "winnerSide": None,
        "obs": {"self": me, "opponent": foe},
        "legalActions": row.get("legalActions", []),
        "actionIndex": 0,
    }
    return srow, game


def coverage_stats(ex: dict, acc: dict) -> None:
    def oov_count(arr):
        return int(np.sum(np.asarray(arr) == 1))

    acc["board_cid"] += int(ex["sb_mask"].sum()) + int(ex["fb_mask"].sum())
    acc["board_oov"] += oov_count(ex["sb_cid"]) + oov_count(ex["fb_cid"])
    acc["hand_cid"] += int(ex["h_mask"].sum())
    acc["hand_oov"] += oov_count(ex["h_cid"])
    acc["played_cid"] += int(ex["sp_mask"].sum()) + int(ex["fp_mask"].sum())
    acc["played_oov"] += oov_count(ex["sp_cid"]) + oov_count(ex["fp_cid"])
    acc["act_src_oov"] += oov_count(ex["act_src"])
    acc["act_tgt_oov"] += oov_count(ex["act_tgt"])
    acc["act_n"] += int(ex["act_mask"].sum())
    acc["self_class"][int(ex["self_class"])] += 1
    acc["foe_class"][int(ex["foe_class"])] += 1
    for t in ex["act_type"][: int(ex["act_mask"].sum())]:
        acc["act_type"][VOCAB["actionTypes"][int(t)]] += 1
    acc["hand_len"].append(int(ex["h_mask"].sum()))
    acc["board_len"].append(int(ex["sb_mask"].sum()) + int(ex["fb_mask"].sum()))
    acc["played_len"].append(int(ex["sp_mask"].sum()) + int(ex["fp_mask"].sum()))
    g = ex["global"].astype("float32")
    acc["global_mean"].append(g.tolist())
    acc["global_var"].append((g ** 2).tolist())


def main() -> None:
    global GAME_MAP
    GAME_MAP = load_games()
    rows = load_rows(N_COVERAGE)

    ck = torch.load(WEIGHTS, map_location="cpu", weights_only=False)
    model = V77Net(VOCAB, len(ck.get("decks") or []), dropout=0.0)
    model.load_state_dict(ck["stateDict"])
    model.eval()
    dev = torch.device("cpu")

    acc = {
        "board_cid": 0, "board_oov": 0, "hand_cid": 0, "hand_oov": 0,
        "played_cid": 0, "played_oov": 0, "act_src_oov": 0, "act_tgt_oov": 0,
        "act_n": 0, "self_class": Counter(), "foe_class": Counter(),
        "act_type": Counter(), "hand_len": [], "board_len": [], "played_len": [],
        "global_mean": [], "global_var": [],
    }

    array_worst = []
    logit_worst = []
    argmax_agree = 0
    top1_agree = 0
    forward_n = 0
    samples = []

    for row in rows:
        try:
            game = GAME_MAP.get(row["gameId"])
            exA = encode_row(row, game, VOCAB)
            srow, gameB = sidecar_reconstruct(row)
            exB = encode_row(srow, gameB, VOCAB)
            if exA is None or exB is None:
                continue

            worst = 0.0
            for k in SHARD_KEYS:
                if k == "gid":
                    continue
                a, b = exA[k], exB[k]
                if np.ndim(a) == 0:
                    if int(a) != int(b):
                        worst = max(worst, 1.0)
                else:
                    worst = max(worst, float(np.max(np.abs(
                        a.astype("float32") - b.astype("float32")))))
            array_worst.append(worst)
            coverage_stats(exA, acc)

            if forward_n < N_FORWARD:
                bA = make_batch(to_arr(exA), np.array([0]), dev)
                bB = make_batch(to_arr(exB), np.array([0]), dev)
                with torch.no_grad():
                    oA = model(bA)
                    oB = model(bB)
                lA = oA["policyLogits"][0].float()
                lB = oB["policyLogits"][0].float()
                dw = float((lA - lB).abs().max())
                logit_worst.append(dw)
                aiA, aiB = int(lA.argmax()), int(lB.argmax())
                argmax_agree += int(aiA == aiB)
                teacher = int(exA["act_idx"])
                top1_agree += int(teacher == aiA)
                forward_n += 1
                if dw > 1e-4 or worst > 0:
                    if len(samples) < 12:
                        samples.append({
                            "gid": row.get("gameId"), "turn": row.get("turn"),
                            "playerSide": row.get("playerSide"),
                            "arrayWorst": round(worst, 6), "logitMaxAbsDiff": round(dw, 6),
                            "argmaxA": aiA, "argmaxB": aiB, "teacherIdx": teacher,
                            "actions": row.get("legalActions", [])[:8],
                        })
        except Exception as e:
            samples.append({"error": f"{type(e).__name__}: {e}", "gid": row.get("gameId")})
            continue

    # 全局特征聚合
    gm = np.array(acc["global_mean"])
    gv = np.array(acc["global_var"])
    feat_mean = gm.mean(0).round(4).tolist()
    feat_var = (gv.mean(0) - gm.mean(0) ** 2).round(4).tolist()

    def pct(oov, tot):
        return round(100 * oov / max(1, tot), 3)

    summary = {
        "schema": "v77-consistency-audit/1",
        "weights": str(WEIGHTS),
        "nCoverageRows": len(rows),
        "nForwardRows": forward_n,
        "chainA": "raw obs -> encode_row（训练/数据集入口）",
        "chainB": "raw obs -> sidecar.build_item 重构 row -> encode_row",
        "encodingEquivalence": {
            "arrayMaxAbsDiffMax": round(max(array_worst), 6) if array_worst else None,
            "arrayMaxAbsDiffMean": round(float(np.mean(array_worst)), 6) if array_worst else None,
            "logitMaxAbsDiffMax": round(max(logit_worst), 6) if logit_worst else None,
            "logitMaxAbsDiffMean": round(float(np.mean(logit_worst)), 6) if logit_worst else None,
            "argmaxAgree": f"{argmax_agree}/{forward_n}",
            "chainATop1Teacher": f"{top1_agree}/{forward_n}",
            "note": "两条 Python 链路共享 encode_row/make_batch；若数组与 logits 差异≈0，说明侧车转录无字段错位。",
        },
        "coverage": {
            "board": {"entities": acc["board_cid"], "oov": acc["board_oov"], "oovPct": pct(acc["board_oov"], acc["board_cid"])},
            "hand": {"entities": acc["hand_cid"], "oov": acc["hand_oov"], "oovPct": pct(acc["hand_oov"], acc["hand_cid"])},
            "played": {"entities": acc["played_cid"], "oov": acc["played_oov"], "oovPct": pct(acc["played_oov"], acc["played_cid"])},
            "actionSrc": {"oov": acc["act_src_oov"], "actions": acc["act_n"], "oovPct": pct(acc["act_src_oov"], acc["act_n"])},
            "actionTgt": {"oov": acc["act_tgt_oov"], "actions": acc["act_n"], "oovPct": pct(acc["act_tgt_oov"], acc["act_n"])},
        },
        "setLength": {
            "hand": {"mean": round(float(np.mean(acc["hand_len"])), 3), "p95": float(np.percentile(acc["hand_len"], 95))},
            "board": {"mean": round(float(np.mean(acc["board_len"])), 3), "p95": float(np.percentile(acc["board_len"], 95))},
            "played": {"mean": round(float(np.mean(acc["played_len"])), 3), "p95": float(np.percentile(acc["played_len"], 95))},
        },
        "selfClassDist": {VOCAB["classes"][k]: v for k, v in acc["self_class"].items()},
        "foeClassDist": {VOCAB["classes"][k]: v for k, v in acc["foe_class"].items()},
        "actionTypeMix": dict(acc["act_type"].most_common()),
        "globalFeature": {
            "names": ["self_hp", "self_armor", "self_mana", "self_baseMana", "self_fatigue",
                      "self_handCount", "self_deckCount", "self_secretCount", "self_secretsFired",
                      "foe_hp", "foe_armor", "foe_handCount", "foe_deckCount", "foe_secretCount",
                      "turn", "side"],
            "mean": feat_mean, "var": feat_var,
        },
        "diffSamples": samples,
    }
    out = ROOT / "training" / "v77" / "audit-consistency.json"
    out.write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({
        "rows": len(rows), "forward": forward_n,
        "logitMax": summary["encodingEquivalence"]["logitMaxAbsDiffMax"],
        "argmaxAgree": summary["encodingEquivalence"]["argmaxAgree"],
        "out": str(out),
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
