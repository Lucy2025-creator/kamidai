"""v7.8 data-v3 全量审计：类别 OTHER / 卡牌 OOV / 武器槽位 / 动作类型覆盖 / 全局宽度。

只读分片，落盘 data-v3/audit.json。不修改任何训练产物。
"""
from __future__ import annotations

import json
import glob
import collections
import numpy as np
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "training/v77/data-v3"


def main():
    files = sorted(OUT.glob("shard-*.npz"))
    n = 0
    self_other = foe_other = oov = weapon_rows = 0
    act = collections.Counter()
    gwidth = None
    oov_tokens = collections.Counter()
    per_shard = []
    for f in files:
        d = np.load(f, allow_pickle=True)
        g = d["global"]
        gwidth = g.shape[1]
        r = len(g)
        n += r
        so = int((d["self_class"] == 12).sum())
        fo = int((d["foe_class"] == 12).sum())
        self_other += so
        foe_other += fo
        oov += int((d["sb_cid"] == 1).sum() + int((d["fb_cid"] == 1).sum()) +
                   int((d["h_cid"] == 1).sum()) + int((d["sp_cid"] == 1).sum()) +
                   int((d["fp_cid"] == 1).sum()))
        weapon_rows += int(((g[:, 16] != 0) | (g[:, 17] != 0)).sum())
        # 动作类型分布（取被选动作 act_idx 对应的类型）
        ai = d["act_idx"]
        at = d["act_type"]
        chosen = at[np.arange(r), ai]
        for t, c in zip(*np.unique(chosen, return_counts=True)):
            act[int(t)] += int(c)
        per_shard.append({"file": f.name, "rows": r, "selfOther": so, "foeOther": fo})

    summary = {
        "shards": len(files),
        "rows": n,
        "globalWidth": gwidth,
        "selfOtherPct": round(self_other / n * 100, 4),
        "foeOtherPct": round(foe_other / n * 100, 4),
        "oovTokenCount": oov,
        "oovPct": round(oov / max(1, n * 5) * 100, 4),
        "weaponRowsPct": round(weapon_rows / n * 100, 4),
        "actionTypeDist": {str(k): v for k, v in sorted(act.items())},
        "selfOther": self_other,
        "foeOther": foe_other,
        "weaponRows": weapon_rows,
    }
    (OUT / "audit.json").write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
