"""v7.7 HP 保真审计：参考夹具（selfplay jsonl）结构与 oracle 统计探索。

只读 third_party 上游 train_autostone 做 vocab/打包对齐；不复制 AGPL 源码。
产物：打印 dense 非零槽位直方图、token zone 分布、attr 非零分布、动作字段分布。
"""
from __future__ import annotations

import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
EXP = ROOT / "third_party" / "external-ai" / "amazingambundance-HearthPilot" / "exp"
if str(EXP) not in sys.path:
    sys.path.insert(0, str(EXP))

FIXTURE = ROOT / ".tmp" / "hp-out" / "selfplay-smoke.jsonl"


def main() -> None:
    dense_hist = Counter()
    zone_hist = Counter()
    attr_nonzero = defaultdict(Counter)
    action_type = Counter()
    flag_hist = Counter()
    pointer_issues = []
    pos_vals = Counter()
    choose_vals = Counter()
    n_steps = 0
    n_actions = 0
    token_len = Counter()

    with open(FIXTURE, encoding="utf-8") as fh:
        for line in fh:
            if not line.strip():
                continue
            rec = json.loads(line)
            for step in rec.get("Steps", []):
                st = step.get("State") or {}
                tokens = st.get("Tokens") or []
                if not tokens:
                    continue
                n_steps += 1
                dense = st.get("Dense128") or []
                for i, v in enumerate(dense):
                    if abs(float(v)) > 1e-6:
                        dense_hist[i] += 1
                token_len[len(tokens)] += 1
                for t in tokens:
                    zone = int(t.get("Zone", -1))
                    zone_hist[zone] += 1
                    for a_i, v in enumerate(t.get("Attrs") or []):
                        if abs(float(v)) > 1e-6:
                            attr_nonzero[zone][a_i] += 1
                for a in step.get("Actions") or []:
                    n_actions += 1
                    action_type[int(a.get("ActionType", -1))] += 1
                    flag_hist["HasTarget"] += 1 if a.get("HasTarget") else 0
                    flag_hist["TargetIsOwnHero"] += 1 if a.get("TargetIsOwnHero") else 0
                    flag_hist["TargetIsEnemyHero"] += 1 if a.get("TargetIsEnemyHero") else 0
                    flag_hist["IsMinionPlayWithBoard"] += 1 if a.get("IsMinionPlayWithBoard") else 0
                    pos_vals[a.get("Position", -1)] += 1
                    choose_vals[a.get("ChooseOne", -1)] += 1
                    # 校验 1-based 指针解析到的 token 与 CardId 一致
                    src = int(a.get("SourceTokenIdx", -1))
                    tgt = int(a.get("TargetTokenIdx", -1))
                    src_card = a.get("SourceCardId") or ""
                    tgt_card = a.get("TargetCardId") or ""
                    if src > 0:
                        tok = tokens[src - 1]
                        if tok.get("CardId") != src_card:
                            pointer_issues.append(("src", src, tok.get("CardId"), src_card))
                    if tgt > 0:
                        tok = tokens[tgt - 1]
                        if tok.get("CardId") != tgt_card:
                            pointer_issues.append(("tgt", tgt, tok.get("CardId"), tgt_card))

    print(f"steps={n_steps} actions={n_actions}")
    print("\n== dense non-zero slots (slot: steps) ==")
    for i in range(128):
        if dense_hist[i]:
            print(f"  [{i:3d}] {dense_hist[i]}")
    print("\n== token zone histogram ==")
    for z, c in sorted(zone_hist.items()):
        print(f"  zone {z}: {c}")
    print("\n== token length histogram ==")
    for k, c in sorted(token_len.items()):
        print(f"  {k} tokens: {c}")
    print("\n== attr non-zero by zone (slot: count) ==")
    for z in sorted(attr_nonzero):
        print(f"  zone {z}: " + ", ".join(f"{s}:{c}" for s, c in sorted(attr_nonzero[z].items())))
    print("\n== action type ==", dict(sorted(action_type.items())))
    print("== action flags ==", dict(flag_hist))
    print("== position values ==", dict(pos_vals))
    print("== chooseOne values ==", dict(choose_vals))
    print(f"== pointer issues: {len(pointer_issues)}")
    for issue in pointer_issues[:10]:
        print("  ", issue)


if __name__ == "__main__":
    main()
