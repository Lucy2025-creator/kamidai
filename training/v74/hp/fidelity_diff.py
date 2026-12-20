"""v74 HP 保真差分 / 重放一致性测试（离线参考夹具）。

口径（见 docs/v74-hp-fidelity-sa.md）：
  * A 口径：上游 ``ta.encode_state(step, vocab, config=cfg)`` 完整事实层打包前向；
  * B- 口径：把 v74 补全槽位在 dense / 属性通道置零后前向，模拟旧编码器信息受损；
  * 重放一致率：模型 argmax 与记录 ChosenIdx 一致比例（反映 checkpoint 自身策略确定性，
    不等同于我方 SoloStone 编码器与参考行的逐字段保真）。

输出 ``training/v74/hp/fidelity-sa.json``：一致率、A/B- top-1 一致、分数差、秩相关、
不一致根因分类、纳入事件数、配置与定级备注。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

import numpy as np
import torch

ROOT = Path(__file__).resolve().parents[3]
EXP = ROOT / "third_party" / "external-ai" / "amazingambundance-HearthPilot" / "exp"
if str(EXP) not in sys.path:
    sys.path.insert(0, str(EXP))
import train_autostone as ta  # noqa: E402

# B- 近似置零的 v74 补全槽位（dense 128 / 属性 44）。
B_ZERO_DENSE = {19, 20, 25, 26, 27, 28, 29, 30, 31, 32,
                64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 79, 80, 81, 82}
B_ZERO_ATTRS = {6, 12, 13, 14, 15, 16, 17, 18, 21, 22, 23, 24, 25, 26, 27, 28}


def _zero_b(row: dict[str, Any]) -> dict[str, Any]:
    b = dict(row)
    dense = np.asarray(row["dense"], dtype=np.float32).copy()
    for i in B_ZERO_DENSE:
        if i < dense.shape[0]:
            dense[i] = 0.0
    b["dense"] = dense
    attrs = [list(a) for a in row["tok_attrs"]]
    for a in attrs:
        for i in B_ZERO_ATTRS:
            if i < len(a):
                a[i] = 0.0
    b["tok_attrs"] = attrs
    return b


def _rank(arr: np.ndarray) -> np.ndarray:
    order = arr.argsort()
    ranks = np.empty(len(arr))
    ranks[order] = np.arange(1, len(arr) + 1)
    return ranks


def _spearman(x: np.ndarray, y: np.ndarray) -> float:
    if len(x) < 2:
        return 0.0
    rx, ry = _rank(x), _rank(y)
    rx = rx - rx.mean()
    ry = ry - ry.mean()
    denom = np.sqrt((rx * rx).sum() * (ry * ry).sum())
    return float(np.corrcoef(rx, ry)[0, 1]) if denom > 0 else 0.0


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--checkpoint", required=True)
    ap.add_argument("--selfplay", required=True)
    ap.add_argument("--limit", type=int, default=120)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    device = "cpu"
    model, vocab = ta.load_checkpoint(args.checkpoint, device)
    model.eval()
    cfg = model.config
    global_ids, eot_ids = ta.eot_mask_tag_ids(vocab, cfg)

    rows: list[dict[str, Any]] = []
    with open(args.selfplay, encoding="utf-8") as fh:
        for line in fh:
            if line.strip():
                rows.append(json.loads(line))

    replay_hit = 0
    ab_top1_hit = 0
    score_diffs: list[float] = []
    rank_corrs: list[float] = []
    mismatch: list[dict[str, Any]] = []
    events_total = 0
    actions_per_step: list[float] = []

    compared = 0
    for match in rows:
        if compared >= args.limit:
            break
        seat_key = "EventsSeat1" if match.get("Seat", 1) == 1 else "EventsSeat2"
        for step in match.get("Steps", []):
            if compared >= args.limit:
                break
            chosen = int(step.get("ChosenIdx", -1))
            legal = step.get("Actions", []) or []
            if chosen < 0 or chosen >= len(legal) or not legal:
                continue

            row_a = ta.encode_state(step, vocab, actions=True, config=cfg)
            row_a = ta.strip_global_dead_tags_row(row_a, global_ids, version=cfg.eot_mask_version)
            if cfg.mask_eot_dead_features:
                row_a = ta.mask_eot_dead_features_row(
                    row_a, version=cfg.eot_mask_version, strip_ids=eot_ids,
                    global_strip_ids=global_ids)

            events = match.get(f"EventsSeat{step['Seat']}", [])[:step.get("EventCursor", 0)]
            hist = ta.encode_events(events, vocab)
            events_total += len(events)

            def forward(row: dict[str, Any]) -> np.ndarray:
                batch = ta.pack_states([row], device, config=cfg)
                batch.update(ta.pack_history([hist], device))
                with torch.no_grad():
                    out = model(batch)
                return out["policy_logits"].reshape(-1, out["policy_logits"].shape[-1])[0].cpu().numpy()

            scores_a = forward(row_a)
            n = len(legal)
            scores_a = scores_a[:n]
            arg_a = int(scores_a.argmax())
            actions_per_step.append(float(n))
            if arg_a == chosen:
                replay_hit += 1
            else:
                order = scores_a.argsort()[::-1]
                rank = int(np.where(order == chosen)[0][0])
                margin = float(scores_a[arg_a] - scores_a[chosen])
                mismatch.append({
                    "turn": step.get("Turn"),
                    "actions": n,
                    "chosen": chosen,
                    "argmax": arg_a,
                    "chosenRank": rank,
                    "margin": round(margin, 4),
                })

            row_b = _zero_b(row_a)
            scores_b = forward(row_b)[:n]
            if int(scores_b.argmax()) == arg_a:
                ab_top1_hit += 1
            score_diffs.append(float(np.abs(scores_a - scores_b).mean()))
            if n >= 2:
                rank_corrs.append(_spearman(scores_a, scores_b))

            compared += 1

    close_rank1 = sum(1 for m in mismatch if m["chosenRank"] == 1)
    rank2_plus = sum(1 for m in mismatch if m["chosenRank"] >= 2)
    summary = {
        "checkpoint": Path(args.checkpoint).name,
        "config": {
            "dense_dim": getattr(cfg, "dense_dim", None),
            "tok_attr_dim": getattr(cfg, "tok_attr_dim", None),
            "max_comp": getattr(cfg, "max_comp", None),
            "mask_eot_dead_features": getattr(cfg, "mask_eot_dead_features", None),
            "eot_mask_version": getattr(cfg, "eot_mask_version", None),
            "vocab": len(vocab),
        },
        "compared": compared,
        "replayConsistencyA": round(replay_hit / compared, 4) if compared else 0.0,
        "aVsBTop1Agreement": round(ab_top1_hit / compared, 4) if compared else 0.0,
        "meanAbsScoreDiffAB": round(float(np.mean(score_diffs)), 4) if score_diffs else 0.0,
        "meanRankCorrelationAB": round(float(np.mean(rank_corrs)), 4) if rank_corrs else 0.0,
        "historyEventsIncluded": events_total,
        "meanActionsPerStep": round(float(np.mean(actions_per_step)), 4) if actions_per_step else 0.0,
        "mismatchBreakdown": {
            "total": len(mismatch),
            "closeMissRank1": close_rank1,
            "rank2Plus": rank2_plus,
            "meanTop1ChosenMargin": round(float(np.mean([m["margin"] for m in mismatch])), 4) if mismatch else 0.0,
            "samples": mismatch[:30],
        },
        "denseCoverage": "dense 128；v74 补全 BaseMana/DeckCount/Fatigue/Overload/Corpses/冻结/免疫/就绪/死亡反击/场面费用和",
        "attrCoverage": "attr 44；v74 补全死亡反击/突袭/冲锋/吸血/剧毒/复生/风怒/战吼/派系/冻结/免疫/潜行/就绪/法强/休眠/沉默/地标",
        "bZeroedDenseSlots": sorted(B_ZERO_DENSE),
        "bZeroedAttrSlots": sorted(B_ZERO_ATTRS),
        "gradeNote": ("A 口径为上游参考行完整事实层；重放一致率反映 checkpoint 策略确定性，"
                      "我方 SoloStone 编码器与参考行的逐字段夹具 diff 尚未实现。"),
    }
    Path(args.out).write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"compared": compared, "replay": summary["replayConsistencyA"],
                      "abAgree": summary["aVsBTop1Agreement"], "out": args.out}, ensure_ascii=False))


if __name__ == "__main__":
    main()
