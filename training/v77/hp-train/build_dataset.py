"""KAMIDAI v7.7 · HP 轨迹 → v77 编码数据集（0 泄漏，软标签保留）。

输入：.tmp/hp-v77-out/trajectories/*.jsonl（HP 公开观测 + 合法动作 + 选中/分数/价值）。
输出：training/v77/hp-train/data/shard-*.npz + manifest.json。

口径：
  * 复用 training/v77/encoding.py 编码器，输入仅公开 obs（己方手牌+双方公开场面+合法动作）；
  * HP 软标签：hpIndex（硬标签）、hpScores 经 softmax 的动作分布（软目标）、hpValue（教师估值）；
  * 胜负标签按 HP 侧视角归一化；同局决策不跨 train/val（划分在训练脚本按 gameId 哈希完成）；
  * 对手手牌/牌库/奥秘身份不进入编码；第三方 AGPL 源码/权重不复制进本目录。
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from training.v77.encoding import encode_row, load_vocab, MAX_ACT  # noqa: E402
from training.v77.dataset import SHARD_KEYS  # noqa: E402
from common import (  # noqa: E402
    DATA_DIR, HP_CHECKPOINT, actor_won, list_trajectory_files,
    normalize_legal, normalize_obs,
)


def softmax(xs: List[float]) -> np.ndarray:
    arr = np.asarray(xs, dtype=np.float32)
    if arr.size == 0:
        return np.zeros(MAX_ACT, dtype=np.float32)
    arr = arr - arr.max()
    e = np.exp(arr)
    e = e / e.sum()
    out = np.zeros(MAX_ACT, dtype=np.float32)
    n = min(MAX_ACT, e.size)
    out[:n] = e[:n]
    return out


def remap_chosen(legal: List[Dict[str, Any]], scores: List[float], idx: int):
    """动作超过 MAX_ACT 时保留被选动作在首位，并对齐分数。"""
    if len(legal) <= MAX_ACT:
        return legal, scores, idx
    chosen = legal[idx]
    keep = [legal[i] for i in range(len(legal)) if i != idx][:MAX_ACT - 1]
    keep_scores = [scores[i] for i in range(len(legal)) if i != idx][:MAX_ACT - 1]
    return [chosen, *keep], [scores[idx], *keep_scores], 0


def _alignment_map() -> Dict[tuple, Dict[str, Any]]:
    """加载回放对齐标签（recover_labels.py 产物）；按 gameId/seat/turn/playerId 关联。"""
    align_path = DATA_DIR / "alignment.jsonl"
    if not align_path.exists():
        return {}
    out: Dict[tuple, Dict[str, Any]] = {}
    for line in align_path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        r = json.loads(line)
        out[(r.get("seq"),)] = r
    return out


def build(source_files: List[Path], out_dir: Path, max_rows: int = 0) -> Dict[str, Any]:
    vocab = load_vocab()
    classes = vocab["classes"]
    out_dir.mkdir(parents=True, exist_ok=True)

    align = _alignment_map()
    rows: List[Dict[str, Any]] = []
    per_deck: Dict[str, Dict[str, int]] = {}
    skipped = {"no_winner": 0, "encode_none": 0, "bad_index": 0, "failure": 0, "misaligned": 0}
    games: set[str] = set()
    masked_seen: set[str] = set()
    recovered_rows = 0
    align_seq = 0

    for fp in source_files:
        if not fp.exists():
            continue
        with open(fp, encoding="utf-8") as fh:
            for line in fh:
                if not line.strip():
                    continue
                rec = json.loads(line)
                align_seq += 1
                won = actor_won(rec)
                if won is None:
                    skipped["no_winner"] += 1
                    continue
                # 桥接超时/失败行：无 HP 标签，不进入训练集。
                if rec.get("failure"):
                    skipped["failure"] += 1
                    continue
                obs = normalize_obs(rec.get("obs", {}) or {})
                legal = normalize_legal(rec.get("legalActions", []) or [])
                aligned = align.get((align_seq,))
                if aligned is not None:
                    # 回放对齐标签：分数/下标已对齐到 legalActions。
                    scores = list(aligned.get("hpScores", []) or [])
                    idx = int(aligned.get("hpIndex", 0))
                    hp_value = aligned.get("hpValue", 0.0)
                    recovered_rows += 1
                else:
                    scores = list(rec.get("hpScores", []) or [])
                    idx = int(rec.get("hpIndex", 0))
                    hp_value = rec.get("hpValue", 0.0)
                if idx < 0 or idx >= len(legal):
                    skipped["bad_index"] += 1
                    idx = 0
                # 教师分数与合法动作错位（编码器过滤子集）：无法对齐软分布，丢弃。
                if len(scores) != len(legal):
                    skipped["misaligned"] += 1
                    continue
                legal, scores, idx = remap_chosen(legal, scores, idx)

                our_cls = obs["self"]["heroClass"] or "OTHER"
                opp_cls = obs["opponent"]["heroClass"] or "OTHER"
                row = {
                    "obs": obs,
                    "legalActions": legal,
                    "actionIndex": idx,
                    "playerSide": rec.get("hpSide") or ("player" if rec.get("playerId") == 1 else "opponent"),
                    "turn": rec.get("turn", 0),
                    "gameId": rec.get("gameId", ""),
                }
                game = {
                    "winnerSide": "player" if won else "opponent",
                    "ourClass": our_cls,
                    "oppClass": opp_cls,
                }
                ex = encode_row(row, game, vocab)
                if ex is None:
                    skipped["encode_none"] += 1
                    continue

                ex["hp_index"] = np.int64(idx)
                ex["hp_soft"] = softmax(scores)
                ex["hp_value"] = np.float32(hp_value)
                deck_id = rec.get("deckB") or rec.get("deckA") or "unknown"
                ex["deck_id"] = deck_id
                ex["value"] = np.float32(1.0 if won else 0.0)

                for m in rec.get("maskedChannels", []) or []:
                    if m:
                        masked_seen.add(m)
                rows.append(ex)
                games.add(row["gameId"])
                per = per_deck.setdefault(deck_id, {"rows": 0, "wins": 0})
                per["rows"] += 1
                if won:
                    per["wins"] += 1

                if max_rows and len(rows) >= max_rows:
                    break
        if max_rows and len(rows) >= max_rows:
            break

    # 落盘分片（pilot 单分片；放量时按行数切多分片）。
    arrays: Dict[str, List[Any]] = {k: [] for k in SHARD_KEYS}
    hp_index: List[Any] = []
    hp_soft: List[Any] = []
    hp_value: List[Any] = []
    deck_ids: List[Any] = []
    for r in rows:
        for k in SHARD_KEYS:
            arrays[k].append(r[k])
        hp_index.append(r["hp_index"])
        hp_soft.append(r["hp_soft"])
        hp_value.append(r["hp_value"])
        deck_ids.append(r["deck_id"])

    npz_kwargs: Dict[str, np.ndarray] = {}
    for k in SHARD_KEYS:
        if k == "gid":
            npz_kwargs[k] = np.array(arrays[k], dtype=object)
        else:
            npz_kwargs[k] = np.stack(arrays[k], axis=0)
    npz_kwargs["hp_index"] = np.asarray(hp_index, dtype=np.int64)
    npz_kwargs["hp_soft"] = np.stack(hp_soft, axis=0) if hp_soft else np.zeros((0, MAX_ACT), np.float32)
    npz_kwargs["hp_value"] = np.asarray(hp_value, dtype=np.float32)
    npz_kwargs["deck_id"] = np.array(deck_ids, dtype=object)
    np.savez_compressed(out_dir / "shard-0.npz", **npz_kwargs)

    manifest = {
        "version": "v7.7-hp",
        "builtAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "sourceFiles": [str(p) for p in source_files],
        "totalExamples": len(rows),
        "games": len(games),
        "recoveredRows": recovered_rows,
        "perDeck": per_deck,
        "skipped": skipped,
        "hpCheckpoint": str(HP_CHECKPOINT),
        "maskedChannels": sorted(masked_seen),
        "encoding": {
            "globalDim": 16, "selfBoardCap": 14, "foeBoardCap": 14, "handCap": 12,
            "selfPlayedCap": 24, "foePlayedCap": 24, "maxActions": MAX_ACT, "V": vocab["V"],
            "classes": classes, "actionTypes": vocab["actionTypes"],
        },
        "leakageNote": "对手手牌/牌库身份/奥秘 cardId 不进入编码；HP 标签仅离线研究，AGPL 第三方源码/权重不并入发布产物。",
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")
    return manifest


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--max-rows", type=int, default=0)
    ap.add_argument("--source", nargs="*", default=None)
    ap.add_argument("--out", default=str(DATA_DIR))
    a = ap.parse_args()
    files = [Path(f) for f in a.source] if a.source else list_trajectory_files()
    man = build(files, Path(a.out), a.max_rows)
    print(json.dumps({
        "examples": man["totalExamples"], "games": man["games"],
        "perDeck": man["perDeck"], "skipped": man["skipped"], "out": a.out,
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
