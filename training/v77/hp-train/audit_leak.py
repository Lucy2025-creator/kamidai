"""KAMIDAI v7.7 · HP 轨迹 0 泄漏审计。

逐条检查轨迹记录：
  * 对手侧不得出现手牌内容 / 牌库身份 / 奥秘 cardId（只允许张数与公开场面）；
  * 记录不得夹带第三方自对局内部隐藏字段（OppHandIds / OppDeckCounts / truth …）；
  * HP 软标签一致性：hpScores 长度与合法动作数一致，hpIndex 落在合法区间。

审计结论写入 results/audit-leak.json；发现泄漏时进程退出码非 0。
注意：本审计只校验落盘轨迹，不读取/不复制 AGPL 第三方源码；第三方权重仅离线研究。
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path
from typing import Any, Dict, List

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (  # noqa: E402
    FORBIDDEN_INTERNAL_KEYS, FORBIDDEN_OPP_KEYS, RESULTS_DIR, list_trajectory_files,
)

# 对手侧允许保留的键（公开场面 / 张数 / 英雄状态）；大小写不敏感匹配。
OPP_ALLOWED_KEYS_LOWER = {
    "heroid", "heroclass", "hp", "armor", "mana", "basemana", "fatigue",
    "handcount", "deckcount", "secretcount", "overloadowed", "overloadlocked",
    "corpses", "weapon", "board", "quests", "locations", "played",
    # hand/deck 键允许出现，但值必须为空（见下方断言）。
    "hand", "deck",
}


def _scan_forbidden(obj: Any, issues: List[str], path: str) -> None:
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k in FORBIDDEN_INTERNAL_KEYS:
                issues.append(f"{path}.{k} present (hidden internal field)")
            _scan_forbidden(v, issues, f"{path}.{k}")
    elif isinstance(obj, list):
        for i, v in enumerate(obj[:50]):
            _scan_forbidden(v, issues, f"{path}[{i}]")


def audit_record(rec: Dict[str, Any]) -> tuple[List[str], List[str], bool]:
    """返回 (泄漏问题, 一致性警告, 是否桥接失败行)。失败行/标签错位行不计为泄漏。"""
    issues: List[str] = []
    consistency: List[str] = []
    failed = bool(rec.get("failure"))
    obs = rec.get("obs", {}) or {}
    opp = obs.get("Opponent", obs.get("opponent", {})) or {}

    # 1) 对手侧禁止字段：手牌/牌库/奥秘身份。
    for key in FORBIDDEN_OPP_KEYS:
        if key in opp:
            val = opp[key]
            if isinstance(val, list) and len(val) > 0:
                issues.append(f"opponent.{key} nonempty ({len(val)} entries)")
            elif isinstance(val, dict) and val:
                issues.append(f"opponent.{key} nonempty dict")
    # 对手侧未知键登记（便于发现观测口径回退）；大小写不敏感。
    for k in opp:
        if k.lower() not in OPP_ALLOWED_KEYS_LOWER:
            issues.append(f"opponent.{k} unexpected key")

    # 2) 记录级内部隐藏字段递归扫描。
    _scan_forbidden(rec, issues, "rec")

    # 3) HP 标签一致性（仅对成功决策；失败行 scores 为空，单独统计）。
    if not failed:
        legal = rec.get("legalActions", []) or []
        scores = rec.get("hpScores", []) or []
        idx = rec.get("hpIndex")
        if legal and scores and len(scores) != len(legal):
            consistency.append(f"hpScores len {len(scores)} != legalActions len {len(legal)}")
        if isinstance(idx, int) and legal and (idx < 0 or idx >= len(legal)):
            consistency.append(f"hpIndex {idx} out of range [0,{len(legal)})")

    # 4) 对手手牌/牌库列表必须显式为空（归一化阶段已清空；此处再断言原始观测）。
    for side_key, hand_key, deck_key in (("Opponent", "Hand", "Deck"), ("opponent", "hand", "deck")):
        side = obs.get(side_key)
        if isinstance(side, dict):
            if isinstance(side.get(hand_key), list) and side[hand_key]:
                issues.append(f"obs.{side_key}.{hand_key} leaks opponent hand")
            if isinstance(side.get(deck_key), list) and side[deck_key]:
                issues.append(f"obs.{side_key}.{deck_key} leaks opponent deck")
    return issues, consistency, failed


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--files", nargs="*", default=None, help="指定轨迹 jsonl；默认扫描 TRAJ_DIR")
    ap.add_argument("--out", default=str(RESULTS_DIR / "audit-leak.json"))
    a = ap.parse_args()

    files = [Path(f) for f in a.files] if a.files else list_trajectory_files()
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)

    audit: Dict[str, Any] = {
        "schema": "v77-hp-audit-1",
        "auditedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "files": [str(p) for p in files],
        "rowsChecked": 0,
        "leakRows": 0,
        "consistencyRows": 0,
        "issueCount": 0,
        "issues": [],
        "consistencyWarnings": [],
        "perDeck": {},
        "hpDecisions": 0,
        "hpFailures": 0,
        "softLabelCoverage": 0.0,
        "forbiddenInternalKeys": FORBIDDEN_INTERNAL_KEYS,
        "forbiddenOppKeys": FORBIDDEN_OPP_KEYS,
        "ok": True,
    }

    for fp in files:
        if not fp.exists():
            audit["issues"].append(f"missing file: {fp}")
            continue
        with open(fp, encoding="utf-8") as fh:
            for line in fh:
                if not line.strip():
                    continue
                try:
                    rec = json.loads(line)
                except json.JSONDecodeError as exc:
                    audit["issues"].append(f"{fp.name}: JSON decode {exc}")
                    continue
                audit["rowsChecked"] += 1
                issues, consistency, failed = audit_record(rec)
                deck = rec.get("deckB") or rec.get("deckA") or "unknown"
                per = audit["perDeck"].setdefault(deck, {"rows": 0, "leaks": 0, "failures": 0, "misaligned": 0})
                per["rows"] += 1
                if issues:
                    audit["leakRows"] += 1
                    per["leaks"] += 1
                    audit["issues"].extend(f"{fp.name}: {x}" for x in issues)
                if consistency:
                    audit["consistencyRows"] += 1
                    per["misaligned"] += 1
                    audit["consistencyWarnings"].extend(f"{fp.name}: {x}" for x in consistency)
                if failed:
                    audit["hpFailures"] += 1
                    per["failures"] += 1
                if rec.get("hpScores"):
                    audit["hpDecisions"] += 1

    if audit["rowsChecked"]:
        audit["softLabelCoverage"] = round(audit["hpDecisions"] / audit["rowsChecked"], 4)
    audit["issueCount"] = len(audit["issues"])
    audit["ok"] = audit["leakRows"] == 0 and audit["issueCount"] == 0

    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(audit, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({
        "ok": audit["ok"], "rowsChecked": audit["rowsChecked"],
        "leakRows": audit["leakRows"], "issueCount": audit["issueCount"],
        "hpDecisions": audit["hpDecisions"], "softLabelCoverage": audit["softLabelCoverage"],
        "out": str(out),
    }, ensure_ascii=False))
    return 0 if audit["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
