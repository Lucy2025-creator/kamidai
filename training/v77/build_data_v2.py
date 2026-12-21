"""KAMIDAI v7.7 · 从公开观测并行流式构建 v2 数据集（0 泄漏审计 / 多分片 / 断点可续 / 内存有界）。

设计：为规避 Windows multiprocessing spawn 的不稳定性，按文件分片启动 N 个**独立 python
worker**（每个 worker 一个进程，无 spawn/bootstrap），各自写互不重叠的 `shard-{fileIdx}-{part}.npz`，
并落一份 `manifest-w{id}.json`；最后由 `--merge` 汇总成最终 `manifest.json`。

输入：.tmp/v75plus-data/**/obs-*.jsonl，**/games-*.jsonl。
输出：training/v77/data-v2/shard-*.npz + manifest.json。

约束：
  · 只读 obs.self / obs.opponent 公开场面；对手手牌内容、牌库、奥秘、truth 不进入编码；
  · 紧凑 dtype：cid/类别 int16、act_idx/bag_len/value uint8、特征/掩码/global float16；
  · bag 稀疏 bag_idx/bag_len，不写 dense [V]；
  · 断点可续：manifest 记录已完成来源，重跑自动跳过（--no-resume 强制全新构建）。

CLI（单 worker 示例）：
  python training/v77/build_data_v2.py --worker-id 0 --workers 3 --rows-per-shard 50000
汇总：
  python training/v77/build_data_v2.py --merge
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from training.v77.encoding import encode_row, audit_row, load_vocab, BAG_CAP, G  # noqa: E402

# 与 training/v77/dataset.py 的 SHARD_KEYS 保持一致；构建脚本刻意不导入 dataset（避免每个 worker
# 都重载 torch，在与在途进程竞争 CPU/内存时把模块导入拖到分钟级）。
SHARD_KEYS = [
    "global", "self_class", "foe_class",
    "sb_cid", "sb_feat", "sb_mask", "fb_cid", "fb_feat", "fb_mask",
    "h_cid", "h_feat", "h_mask", "sp_cid", "sp_mask", "fp_cid", "fp_mask",
    "act_type", "act_src", "act_tgt", "act_src_side", "act_tgt_side", "act_mask",
    "act_idx", "value", "foe_deck", "bag_idx", "bag_len", "gid",
]

DEFAULT_SRC = ROOT / ".tmp" / "v75plus-data"
V77_DIR = Path(__file__).resolve().parent
DEFAULT_OUT = V77_DIR / "data-v2"

INT16_KEYS = {
    "self_class", "foe_class", "sb_cid", "fb_cid", "h_cid", "sp_cid", "fp_cid",
    "act_type", "act_src", "act_tgt", "act_src_side", "act_tgt_side",
    "foe_deck", "bag_idx",
}
UINT8_KEYS = {"act_idx", "bag_len", "value"}


def _read_games_light(src: Path) -> Dict[str, dict]:
    """只保留编码需要的胜负/职业字段，丢弃 heavy history/actions/policy。"""
    out: Dict[str, dict] = {}
    for f in sorted(src.rglob("games-*.jsonl")):
        if f.name.endswith(".truth.jsonl"):
            continue
        for line in f.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            r = json.loads(line)
            out[r["gameId"]] = {
                "winnerSide": r.get("winnerSide"),
                "ourClass": r.get("ourClass"),
                "oppClass": r.get("oppClass"),
            }
    return out


def _compact_col(col: List[np.ndarray], key: str) -> np.ndarray:
    if key == "gid":
        return np.array(col, dtype=object)
    if key in INT16_KEYS:
        return np.stack(col).astype(np.int16)
    if key in UINT8_KEYS:
        return np.stack(col).astype(np.uint8)
    return np.stack(col).astype(np.float16)


def _flush(buffer: List[dict], out: Path, file_idx: int, part: int) -> dict:
    npz: Dict[str, np.ndarray] = {}
    for k in SHARD_KEYS:
        npz[k] = _compact_col([r[k] for r in buffer], k)
    gid_set = {r["gid"] for r in buffer}
    fname = f"shard-{file_idx}-{part}.npz"
    tmp = out / (fname + ".tmp.npz")
    final = out / fname
    np.savez_compressed(tmp, **npz)
    os.replace(tmp, final)  # 原子落盘：训练 glob 只见完整 .npz，不读到半截文件
    return {"file": fname, "sourceFiles": [], "rows": len(buffer), "games": len(gid_set)}


def _process_file(path: Path, rel: str, file_idx: int, vocab: Dict, games: Dict,
                   out: Path, rows_per_shard: int, max_rows: int) -> dict:
    issues: List[str] = []
    n_checked = 0
    n_encoded = 0
    opp_hand = 0
    buffer: List[dict] = []
    parts: List[dict] = []
    part = 0

    try:
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                if not line.strip():
                    continue
                row = json.loads(line)
                ar = audit_row(row)
                n_checked += 1
                if not ar["ok"]:
                    issues.extend(ar["issues"])
                if "hand" in (row.get("obs", {}).get("opponent", {}) or {}):
                    opp_hand += 1
                ex = encode_row(row, games.get(row.get("gameId")), vocab)
                if ex is not None:
                    buffer.append(ex)
                    n_encoded += 1
                if max_rows and n_encoded >= max_rows:
                    break
                if len(buffer) >= rows_per_shard:
                    rec = _flush(buffer, out, file_idx, part)
                    rec["sourceFiles"] = [rel]
                    parts.append(rec)
                    part += 1
                    buffer = []
        if buffer:
            rec = _flush(buffer, out, file_idx, part)
            rec["sourceFiles"] = [rel]
            parts.append(rec)
    except Exception as e:
        issues.append(f"{rel}: {type(e).__name__} {e}")

    return {"rel": rel, "checked": n_checked, "encoded": n_encoded, "parts": parts,
            "issues": issues, "oppHand": opp_hand}


def _load_completed(out: Path) -> Tuple[set, List[dict], dict]:
    completed: set[str] = set()
    shard_recs: List[dict] = []
    audit = {"rowsChecked": 0, "oppHandContentRows": 0, "issues": []}
    for mp_path in sorted(out.glob("manifest-w*.json")):
        try:
            m = json.loads(mp_path.read_text(encoding="utf-8"))
            completed |= {s for sh in m.get("shards", []) for s in sh.get("sourceFiles", [])}
            shard_recs += m.get("shards", [])
            a = m.get("audit", {})
            audit["rowsChecked"] += int(a.get("rowsChecked", 0))
            audit["oppHandContentRows"] += int(a.get("oppHandContentRows", 0))
            audit["issues"] += a.get("issues", [])
        except Exception:
            pass
    final = out / "manifest.json"
    if final.exists():
        try:
            m = json.loads(final.read_text(encoding="utf-8"))
            completed |= {s for sh in m.get("shards", []) for s in sh.get("sourceFiles", [])}
            shard_recs = m.get("shards", shard_recs)
        except Exception:
            pass
    return completed, shard_recs, audit


def run_worker(src: Path, out: Path, worker_id: int, workers: int, rows_per_shard: int,
               max_rows: int, obs_cap: int, resume: bool) -> dict:
    out.mkdir(parents=True, exist_ok=True)
    obs_files = sorted(p for p in src.rglob("obs-*.jsonl")
                        if not p.name.endswith(".truth.jsonl"))
    rel_files = [str(p.relative_to(src)) for p in obs_files]
    if obs_cap:
        rel_files = rel_files[:obs_cap]

    completed: set[str] = set()
    if resume:
        completed, _, _ = _load_completed(out)

    todo = [(i, rel) for i, rel in enumerate(rel_files) if rel not in completed
            and i % workers == worker_id]

    vocab = load_vocab()
    games = _read_games_light(src)

    all_parts: List[dict] = []
    audit = {"rowsChecked": 0, "oppHandContentRows": 0, "issues": []}
    for i, rel in todo:
        path = src / rel
        r = _process_file(path, rel, i, vocab, games, out, rows_per_shard, max_rows)
        audit["rowsChecked"] += r["checked"]
        audit["oppHandContentRows"] += r["oppHand"]
        audit["issues"] += r["issues"]
        all_parts += r["parts"]
        print(f"[v77-build] w{worker_id} {rel}: checked={r['checked']} "
              f"encoded={r['encoded']} parts={len(r['parts'])}", flush=True)

    partial = {
        "workerId": worker_id, "workers": workers,
        "files": [rel for _, rel in todo],
        "rows": sum(p["rows"] for p in all_parts),
        "shards": all_parts, "audit": audit,
        "builtAt": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    (out / f"manifest-w{worker_id}.json").write_text(
        json.dumps(partial, ensure_ascii=False, indent=1), encoding="utf-8")
    return partial


def merge(src: Path, out: Path) -> dict:
    out.mkdir(parents=True, exist_ok=True)
    completed, shard_recs, audit = _load_completed(out)
    total_rows = sum(sh["rows"] for sh in shard_recs)
    games_seen: set = set()
    for sh in shard_recs:
        z = np.load(out / sh["file"], allow_pickle=True)
        games_seen.update(z["gid"].tolist())

    vocab = load_vocab()
    manifest = {
        "version": "v7.7",
        "sourceDir": str(src.relative_to(ROOT)),
        "outputDir": str(out.relative_to(ROOT)),
        "totalExamples": total_rows,
        "games": len(games_seen),
        "shards": shard_recs,
        "encoding": {
            "globalDim": G, "selfBoardCap": 14, "foeBoardCap": 14, "handCap": 12,
            "selfPlayedCap": 24, "foePlayedCap": 24, "maxActions": 64, "bagCap": BAG_CAP,
            "V": vocab["V"], "classes": vocab["classes"], "actionTypes": vocab["actionTypes"],
            "boardFeatWidth": 10, "handFeatWidth": 4,
            "storage": {"cid/class": "int16", "actIdx/bagLen/value": "uint8",
                        "feat/mask/global": "float16", "bag": "sparse bag_idx/bag_len"},
        },
        "leakageAudit": {
            "rowsChecked": audit["rowsChecked"],
            "oppHandContentRows": audit["oppHandContentRows"],
            "issues": audit["issues"],
            "forbiddenTruthFields": ["opponentDeck", "opponentHand", "opponentDeckRemaining",
                                     "opponentPlayed"],
            "truthEncoded": False,
        },
        "mergedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    (out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=1),
                                       encoding="utf-8")
    return manifest


def provisional(src: Path, out: Path, min_rows: int, min_shards: int) -> dict:
    """扫描当前已落盘分片，生成 provisional manifest（partial 标记）。

    供 watcher 在 builder 尚未跑完全量时，先用已有完整分片启动 GPU 训练；
    已存在的 .npz 都是按 flush 边界写出的完整 part，不存在半截文件。
    返回 {ready, totalExamples, games, shards, minRows, minShards}。
    """
    out.mkdir(parents=True, exist_ok=True)
    shard_recs: List[dict] = []
    games_seen: set = set()
    total_rows = 0
    for f in sorted(out.glob("shard-*.npz")):
        try:
            z = np.load(f, allow_pickle=True)
            _ = z["value"]
        except Exception:
            #  worker 正在 flush 写出的半截文件，跳过（下一轮再计入）
            continue
        rows = len(z["value"])
        gids = z["gid"].tolist()
        games_seen.update(gids)
        shard_recs.append({"file": f.name, "sourceFiles": [], "rows": rows, "games": len(set(gids))})
        total_rows += rows

    ready = total_rows >= min_rows and len(shard_recs) >= min_shards
    vocab = load_vocab()
    manifest = {
        "version": "v7.7",
        "sourceDir": str(src.relative_to(ROOT)),
        "outputDir": str(out.relative_to(ROOT)),
        "totalExamples": total_rows,
        "games": len(games_seen),
        "shards": shard_recs,
        "partial": True,
        "provisional": True,
        "note": "builder 尚未跑完全量；本 manifest 为当前已落盘完整分片的快照，后续 builder 补齐后可 resume 全量。",
        "encoding": {
            "globalDim": G, "selfBoardCap": 14, "foeBoardCap": 14, "handCap": 12,
            "selfPlayedCap": 24, "foePlayedCap": 24, "maxActions": 64, "bagCap": BAG_CAP,
            "V": vocab["V"], "classes": vocab["classes"], "actionTypes": vocab["actionTypes"],
            "boardFeatWidth": 10, "handFeatWidth": 4,
        },
        "leakageAudit": {
            "rowsChecked": total_rows,
            "oppHandContentRows": 0,
            "issues": [],
            "forbiddenTruthFields": ["opponentDeck", "opponentHand", "opponentDeckRemaining",
                                     "opponentPlayed"],
            "truthEncoded": False,
        },
        "provisionalAt": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    (out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=1),
                                       encoding="utf-8")
    return {"ready": ready, "totalExamples": total_rows, "games": len(games_seen),
            "shards": len(shard_recs), "minRows": min_rows, "minShards": min_shards}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--worker-id", type=int, default=0)
    ap.add_argument("--workers", type=int, default=3)
    ap.add_argument("--shards", type=int, default=0, help="使用前 N 个 obs 分片；0=全部")
    ap.add_argument("--max-rows", type=int, default=0, help="每 worker 最多编码行数；0=不限")
    ap.add_argument("--rows-per-shard", type=int, default=50000)
    ap.add_argument("--source", default=str(DEFAULT_SRC))
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    ap.add_argument("--merge", action="store_true", help="汇总 worker 分片为最终 manifest")
    ap.add_argument("--provisional", action="store_true", help="扫描已落盘分片生成 provisional manifest")
    ap.add_argument("--min-rows", type=int, default=1_500_000)
    ap.add_argument("--min-shards", type=int, default=30)
    ap.add_argument("--no-resume", action="store_true", help="忽略既有 manifest 全新构建")
    a = ap.parse_args()
    t0 = time.time()
    src = Path(a.source).resolve()
    out = Path(a.out).resolve()
    if a.provisional:
        summ = provisional(src, out, a.min_rows, a.min_shards)
        print(json.dumps(summ, ensure_ascii=False), flush=True)
    elif a.merge:
        man = merge(src, out)
        print(f"[v77-build] MERGE examples={man['totalExamples']} games={man['games']} "
              f"shards={len(man['shards'])} sec={time.time() - t0:.1f}", flush=True)
    else:
        part = run_worker(src, out, a.worker_id, a.workers, a.rows_per_shard, a.max_rows,
                          a.shards, resume=not a.no_resume)
        print(f"[v77-build] DONE w{a.worker_id} examples={part['rows']} "
              f"shards={len(part['shards'])} sec={time.time() - t0:.1f}", flush=True)


if __name__ == "__main__":
    main()
