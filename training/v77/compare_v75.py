"""V77 vs V75PlusNet 离线 holdout 指标对照（只读，不训练）。

口径与可比性说明（务必随结果一起引用）：
  · V77 训练侧 val：data-v2 val 分片内 split_by_gid = crc32(gid) % 5 == 0 整局 holdout；
  · V75 v3 训练侧 val：data-scale 分片内 gidh(blake2b 8B) % 5 == 0 整局 holdout。
  · 两者哈希函数不同 → holdout 局集合**不完全相同**，不是严格同局配对对照；
    两边均为 ~20% 随机整局 holdout，聚合 CE/Top1/type/value 指标可作量级参考，
    不能当作同测试集上的显著胜负配对结论。同局配对评测需双特征管线，本轮未做。

输出：training/v77/comparison-v75.json（含对照表 + 口径限制）。
"""
from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
V77 = ROOT / "training" / "v77"
V75_V3 = ROOT / "training" / "v75" / "scaling" / "result-14m-full-v3.json"


def _pick_v77(res: dict) -> dict:
    """取 V77 best 记录；若无 best 则用 curve 最后一个 epoch。"""
    if res.get("best"):
        b = res["best"]
        return {"epoch": b.get("epoch"), "val": {k: b.get(k) for k in
                ["n", "CE", "top1", "typeCE", "typeTop1", "valueLogloss", "deckAcc", "bagBCE"]},
                "source": "v77-full best(score=CE+0.5*vLL)"}
    curve = res.get("curve") or []
    if curve:
        c = curve[-1]
        return {"epoch": c["epoch"], "val": c.get("val", {}), "source": f"v77-full epoch{c['epoch']}"}
    return {"epoch": None, "val": {}, "source": "v77-full（无曲线记录）"}


def _row(model: str, params: int, val: dict, source: str, epoch, note: str) -> dict:
    def g(k):
        return val.get(k)
    return {
        "model": model, "params": params, "epoch": epoch, "source": source, "note": note,
        "val": {
            "n": g("n"), "CE": g("CE"), "top1": g("top1"), "typeCE": g("typeCE"),
            "typeTop1": g("typeTop1"), "valueLogloss": g("valueLogloss"),
            "deckAcc": g("deckAcc"), "bagBCE": g("bagBCE"),
        },
    }


def main() -> None:
    v77_res = json.loads((V77 / "result-v77-full.json").read_text(encoding="utf-8"))
    v77_pick = _pick_v77(v77_res)
    v77_row = _row("V77Net (v7.7)", v77_res.get("params"), v77_pick["val"],
                    v77_pick["source"], v77_pick["epoch"],
                    "crc32(gid)%5==0 holdout；v2 状态/动作表征")

    rows = [v77_row]
    if V75_V3.exists():
        v75 = json.loads(V75_V3.read_text(encoding="utf-8"))
        b = v75.get("best") or {}
        v75_val = {k: b.get(k) for k in
                   ["n", "CE", "top1", "typeCE", "typeTop1", "valueLogloss", "deckAcc", "bagBCE"]}
        rows.append(_row("V75PlusNet 14M (v3 best)", v75.get("params"), v75_val,
                         "14m-full-v3 best(score)", b.get("epoch"),
                         "blake2b(gidh)%5==0 holdout；v75 表征"))
    else:
        rows.append({"model": "V75PlusNet 14M (v3 best)", "note": "reference result 缺失", "val": {}})

    out = {
        "schema": "v77-vs-v75-comparison/1",
        "generatedAt": __import__("time").strftime("%Y-%m-%d %H:%M:%S"),
        "comparability": [
            "V77 val 划分：crc32(gid) % 5 == 0 整局 holdout；V75 v3 val 划分：blake2b(gidh) % 5 == 0。",
            "哈希函数不同 → 两边 holdout 局集合不完全相同，本对照**不是同局配对评测**；聚合指标仅供量级参考。",
            "两边 val 均约 20% 随机整局 holdout；同测试集配对比较需双特征管线，本轮未实现。",
            "V75 v3 结果未记录 deckAcc/bagBCE，对应字段为 null。",
            "指标口径：CE=所选动作平均 NLL；top1=argmax 命中率；typeCE/typeTop1=动作类型分项；valueLogloss=胜负二分类 BCE。",
        ],
        "rows": rows,
    }
    (V77 / "comparison-v75.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")

    # 终端表
    hdr = f"{'model':28} {'CE':>7} {'top1':>7} {'typeCE':>7} {'typeTop1':>9} {'vLL':>7}"
    print(hdr)
    for r in rows:
        v = r["val"]
        print(f"{r['model']:28} {str(v.get('CE')):>7} {str(v.get('top1')):>7} {str(v.get('typeCE')):>7} "
              f"{str(v.get('typeTop1')):>9} {str(v.get('valueLogloss')):>7}")
    print("\n口径限制见 comparison-v75.json comparability 段。")


if __name__ == "__main__":
    main()
