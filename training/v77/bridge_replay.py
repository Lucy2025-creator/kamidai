"""KAMIDAI v7.7 · 桥接偏差修复闭环回放验证（CPU，轻量，不训练）。

对照「旧映射」（训练编码补丁前的 inline 复刻）与「新映射」（encoding.py 当前实现）：
  · 类别通道：archetype/heroId/heroClass 归一到 13 职业，统计 OTHER 占比；
  · 卡牌词表：大小写不敏感 + 衍生物后缀回退 + COIN/HERO 令牌，统计 OOV 与逐 token 频次；
  · 动作源：HERO_POWER/HERO_ATTACK 源指针在 train/serve 一致（旧桥接填 HERO 令牌，新链路置 null）。

输入：
  · 训练 raw：.tmp/v75plus-data/**/obs-*.jsonl（抽样 N 行，OSError errno22 自动跳过）；
  · 部署回放：training/v77/l1/onpolicy-dump.jsonl（368 决策，补丁前 dump）。

产物：training/v77/bridge-replay.json
"""
from __future__ import annotations

import json
import re
import sys
import glob
from collections import Counter
from pathlib import Path
from typing import Dict, List, Optional

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from training.v77.encoding import encode_row, load_vocab, _lookup, _class_idx  # noqa: E402

VOCAB = load_vocab()
ID2 = VOCAB["idToIdx"]
CLASSES = VOCAB["classes"]
N_RAW = 1200  # 抽样 raw 行数（CPU 100% 下保持轻量）


# ---- 旧映射复刻（补丁前行为，仅用于对照） ----
def _old_lookup(cid: Optional[str], id_to_idx: Dict[str, int]) -> int:
    if cid is None or cid == "":
        return 0
    if cid.startswith("HERO_"):
        return 2
    if cid == "coin":
        return 3
    return id_to_idx.get(cid, 1)


def _old_class_idx(cls: Optional[str], classes: List[str]) -> int:
    if not cls:
        return len(classes) - 1
    m = {c.upper(): i for i, c in enumerate(classes)}
    return m.get(cls.upper(), len(classes) - 1)


def _cid_tokens(row: dict) -> List[str]:
    me, foe = row["obs"]["self"], row["obs"].get("opponent", {}) or {}
    toks: List[str] = []
    for b in me.get("board", []):
        toks.append(b.get("id"))
    for b in foe.get("board", []):
        toks.append(b.get("id"))
    for h in me.get("hand", []):
        toks.append(h.get("id"))
    toks += list(me.get("played", []) or [])
    toks += list(foe.get("played", []) or [])
    for a in row.get("legalActions", []):
        toks.append(a.get("sourceId"))
        toks.append(a.get("targetId"))
    return [t for t in toks if t]


def old_encode_class(row: dict, game: Optional[dict]) -> tuple[int, int]:
    me, foe = row["obs"]["self"], row["obs"].get("opponent", {}) or {}
    our = (game or {}).get("ourClass")
    opp = (game or {}).get("oppClass")
    return _old_class_idx(our, CLASSES), _old_class_idx(opp, CLASSES)


def sample_raw(games: Dict[str, dict]) -> List[dict]:
    rows: List[dict] = []
    for f in sorted(glob.glob(str(ROOT / ".tmp" / "v75plus-data" / "**" / "obs-*.jsonl"), recursive=True)):
        try:
            fh = open(f, encoding="utf-8")
        except OSError:
            continue
        with fh:
            for line in fh:
                if not line.strip():
                    continue
                try:
                    rows.append(json.loads(line))
                except Exception:
                    continue
                if len(rows) >= N_RAW:
                    return rows
    return rows


def load_games() -> Dict[str, dict]:
    games: Dict[str, dict] = {}
    for f in sorted(glob.glob(str(ROOT / ".tmp" / "v75plus-data" / "**" / "games-*.jsonl"), recursive=True)):
        if f.endswith(".truth.jsonl"):
            continue
        try:
            for line in Path(f).read_text(encoding="utf-8").splitlines():
                if line.strip():
                    r = json.loads(line)
                    games[r["gameId"]] = r
        except OSError:
            continue
    return games


def main() -> None:
    games = load_games()
    rows = sample_raw(games)

    # ---- 单元映射断言 ----
    checks = {
        "coin_lower": _lookup("coin", ID2) == 3,
        "coin_upper": _lookup("COIN", ID2) == 3,
        "hero_plain": _lookup("HERO", ID2) == 2,
        "hero_prefix": _lookup("HERO_01", ID2) == 2,
        "case_insensitive": _lookup("CS2_101T", ID2) == ID2["CS2_101t"],
        "derivative_strip": _lookup("TSC_937T3", ID2) == ID2["TSC_937"],
        "dyn_oov": _lookup("DYN_MIRROR_IMAGE", ID2) == 1,
        "class_paladin_control": _class_idx("paladin-control", CLASSES) == CLASSES.index("PALADIN"),
        "class_warrior": _class_idx("warrior", CLASSES) == CLASSES.index("WARRIOR"),
        "class_heroClass": _class_idx("MAGE", CLASSES) == CLASSES.index("MAGE"),
        "class_none": _class_idx(None, CLASSES) == len(CLASSES) - 1,
    }

    def tally(raw_rows: List[dict], use_new: bool) -> dict:
        n = 0
        other_self = 0
        other_foe = 0
        oov = Counter()
        token_total = 0
        src_hero_new_null = 0
        src_hero_old_hero = 0
        for row in raw_rows:
            game = games.get(row.get("gameId"))
            ex = encode_row(row, game, VOCAB) if use_new else None
            if use_new:
                if ex is None:
                    continue
                sc, fc = int(ex["self_class"]), int(ex["foe_class"])
            else:
                sc, fc = old_encode_class(row, game)
            n += 1
            other_self += sc == len(CLASSES) - 1
            other_foe += fc == len(CLASSES) - 1
            for t in _cid_tokens(row):
                token_total += 1
                idx = _lookup(t, ID2) if use_new else _old_lookup(t, ID2)
                if idx == 1:
                    oov[t] += 1
            for a in row.get("legalActions", []):
                if a.get("type") in ("HERO_POWER", "HERO_ATTACK"):
                    if not a.get("sourceId"):
                        src_hero_new_null += 1
                    elif a.get("sourceId") == "HERO":
                        src_hero_old_hero += 1
        return {
            "n": n,
            "otherSelfPct": round(other_self / max(1, n), 4),
            "otherFoePct": round(other_foe / max(1, n), 4),
            "oovPct": round(sum(oov.values()) / max(1, token_total), 4),
            "oovTokens": oov.most_common(20),
            "tokenTotal": token_total,
            "heroSrcNull": src_hero_new_null,
            "heroSrcHeroToken": src_hero_old_hero,
        }

    raw_old = tally(rows, use_new=False)
    raw_new = tally(rows, use_new=True)

    # ---- 部署回放（on-policy dump；self/foe 无 heroClass，侧车从 ourClass/oppClass 注入） ----
    dump_path = ROOT / "training" / "v77" / "l1" / "onpolicy-dump.jsonl"
    dump_rows: List[dict] = []
    if dump_path.exists():
        with open(dump_path, encoding="utf-8") as fh:
            for line in fh:
                if line.strip():
                    dump_rows.append(json.loads(line))

    def replay_dump(use_new: bool) -> dict:
        n = 0
        other_self = other_foe = 0
        oov = Counter()
        token_total = 0
        for r in dump_rows:
            me, foe = dict(r["self"]), dict(r["foe"])
            me["heroClass"] = r.get("ourClass") or ""
            foe["heroClass"] = r.get("oppClass") or ""
            row = {"obs": {"self": me, "opponent": foe}, "legalActions": r.get("actions", []),
                   "playerSide": r.get("side", "player"), "actionIndex": 0}
            game = {"ourClass": r.get("ourClass"), "oppClass": r.get("oppClass")}
            if use_new:
                ex = encode_row(row, game, VOCAB)
                if ex is None:
                    continue
                sc, fc = int(ex["self_class"]), int(ex["foe_class"])
            else:
                sc, fc = _old_class_idx(r.get("ourClass"), CLASSES), _old_class_idx(r.get("oppClass"), CLASSES)
            n += 1
            other_self += sc == len(CLASSES) - 1
            other_foe += fc == len(CLASSES) - 1
            for t in _cid_tokens(row):
                token_total += 1
                idx = _lookup(t, ID2) if use_new else _old_lookup(t, ID2)
                if idx == 1:
                    oov[t] += 1
        return {
            "n": n,
            "otherSelfPct": round(other_self / max(1, n), 4),
            "otherFoePct": round(other_foe / max(1, n), 4),
            "oovPct": round(sum(oov.values()) / max(1, token_total), 4),
            "oovTokens": oov.most_common(20),
            "tokenTotal": token_total,
        }

    dump_old = replay_dump(use_new=False)
    dump_new = replay_dump(use_new=True)

    out = {
        "schema": "v77-bridge-replay/1",
        "checks": checks,
        "allChecksPass": all(checks.values()),
        "raw": {"old": raw_old, "new": raw_new},
        "dump": {"old": dump_old, "new": dump_new},
        "note": "旧映射为补丁前 inline 复刻；新映射走 encoding.py。DYN_* 动态名仍归 OOV=1（无新 embedding 槽位）。",
    }
    (ROOT / "training" / "v77" / "bridge-replay.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(out, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
