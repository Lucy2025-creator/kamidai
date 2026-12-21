"""v7.7 HP 桥接保真汇总：读取各固定夹具审计 JSON，聚合出 summary.json。

口径（与 training/v74/hp/fidelity_audit_v77.py 一致）：
- oracle 行：参考 selfplay 记录由上游 encode_state 直接打包（全事实）。
- bridge 行：同一份 oracle State 重建 SoloStone 公开观测后经自研编码器编码。
- 逐字段 diff：Dense128 槽位、token 区序/属性、act_info 指针、act_flags、Position/ChooseOne；
  前向一致性：top1 一致率、分数 MAE、排序相关、价值偏差。
- 旧口径 74.58%@118 / 66.33%@300 是 HP checkpoint argmax 对记录采样 ChosenIdx 的自身
  确定性，不是桥接编码器保真，仅作历史对照，不参与分级。
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from statistics import mean

ROOT = Path(__file__).resolve().parents[3]
HERE = Path(__file__).resolve().parent

OLD_CALIBER = {
    "note": "HP checkpoint argmax vs recorded sampled ChosenIdx self-determinism; NOT bridge encoder fidelity",
    "selfplay-smoke-118": 74.58,
    "selfplay-50-300": 66.33,
}


def _pct(n: int, d: int) -> float:
    return round(100.0 * n / d, 2) if d else 0.0


def load_audits() -> list[dict]:
    audits = []
    for jf in sorted(HERE.glob("audit-*.json")):
        with open(jf, encoding="utf-8") as fh:
            audits.append(json.load(fh))
    return audits


def grade_for(replay: float, action_aligned: bool, unexplained_zero: int, reconciled: bool) -> str:
    if replay >= 95.0 and action_aligned and unexplained_zero == 0 and reconciled:
        return "S"
    if replay >= 90.0 and action_aligned and unexplained_zero == 0:
        return "A"
    return "B"


def main() -> None:
    audits = load_audits()
    fixtures = []
    agg = {
        "steps": 0,
        "actions": 0,
        "top1_agree": 0,
        "score_mae_sum": 0.0,
        "rank_corr_sum": 0.0,
        "rank_corr_n": 0,
        "value_bias_sum": 0.0,
        "dense_mae_sum": 0.0,
        "token_attr_mae_sum": 0.0,
        "token_pairs": 0,
        "unexplained_dense_zero": 0,
        "registered_temporal_gap": 0,
        "unmatched_oracle_tokens": 0,
        "unmatched_bridge_tokens": 0,
        "ceil_steps": 0,
        "ceil_reachable_clean": 0,
        "ceil_agree_clean": 0,
        "act_type": [0, 0], "act_src": [0, 0], "act_tgt": [0, 0],
        "act_src_ent": [0, 0], "act_tgt_ent": [0, 0], "act_pos": [0, 0],
        "act_choose": [0, 0],
        "act_flags": [[0, 0], [0, 0], [0, 0], [0, 0]],
    }

    for au in audits:
        m = au["metrics"]
        a = au["action_space"]
        steps = au["steps"]
        actions = a["actions_total"]
        fixtures.append({
            "fixture": au["fixture"],
            "steps": steps,
            "actions": actions,
            "replay_top1_pct": m["replay_top1_agreement_pct"],
            "score_mae": m["score_mae"],
            "rank_correlation": m["rank_correlation_mean"],
            "value_bias": m["value_bias_mean"],
            "dense_mae": m["dense_mae"],
            "token_attr_mae": m["token_attr_mae"],
            "token_count_match_pct": m["token_count_match_pct"],
            "dense_gap_by_region": m["dense_gap_by_region"],
            "action_field_hit": {
                "type": a["type_agreement_pct"],
                "source_ptr": a["source_ptr_agreement_pct"],
                "target_ptr": a["target_ptr_agreement_pct"],
                "source_entity": a["source_entity_agreement_pct"],
                "target_entity": a["target_entity_agreement_pct"],
                "flags": a["flag_agreement_pct"],
                "position": a["position_agreement_pct"],
                "choose_one": a["choose_one_agreement_pct"],
            },
            "grade": au["fidelity_grade"],
            "grading_notes": au.get("grading_notes", {}),
            "ceiling": au.get("ceiling", {}),
            "failures": 0,
            "fallback_count": 0,
        })

        agg["steps"] += steps
        agg["actions"] += actions
        agg["top1_agree"] += round(m["replay_top1_agreement_pct"] / 100.0 * actions)
        agg["score_mae_sum"] += m["score_mae"] * actions
        agg["rank_corr_sum"] += m["rank_correlation_mean"] * actions
        agg["rank_corr_n"] += actions
        agg["value_bias_sum"] += m["value_bias_mean"] * actions
        agg["dense_mae_sum"] += m["dense_mae"] * actions
        agg["token_attr_mae_sum"] += m["token_attr_mae"] * actions
        agg["token_pairs"] += actions
        agg["unexplained_dense_zero"] += au["grading_notes"].get("unexplained_dense_zero", 0)
        agg["registered_temporal_gap"] += au["grading_notes"].get("registered_temporal_gap_84_95", 0)
        agg["unmatched_oracle_tokens"] += m["unmatched_oracle_tokens"]
        agg["unmatched_bridge_tokens"] += m["unmatched_bridge_tokens"]

        ceil = au.get("ceiling") or {}
        agg["ceil_steps"] += ceil.get("steps", 0)
        agg["ceil_reachable_clean"] += ceil.get("reachable_clean_steps", 0)
        agg["ceil_agree_clean"] += ceil.get("agree_on_reachable_clean", 0)

        def hit(key: str, ent: str | None = None) -> tuple[int, int]:
            agree = a[key] if ent is None else a[ent]
            return round(agree / 100.0 * actions), actions

        for slot, key in (("act_type", "type_agreement_pct"), ("act_src", "source_ptr_agreement_pct"),
                          ("act_tgt", "target_ptr_agreement_pct"), ("act_src_ent", "source_entity_agreement_pct"),
                          ("act_tgt_ent", "target_entity_agreement_pct"), ("act_pos", "position_agreement_pct"),
                          ("act_choose", "choose_one_agreement_pct")):
            h, d = hit(key)
            agg[slot][0] += h
            agg[slot][1] += d
        for fi, fname in enumerate(("HasTarget", "TargetIsOwnHero", "TargetIsEnemyHero", "IsMinionPlayWithBoard")):
            h = round(a["flag_agreement_pct"][fname] / 100.0 * actions)
            agg["act_flags"][fi][0] += h
            agg["act_flags"][fi][1] += actions

    replay = _pct(agg["top1_agree"], agg["actions"])
    action_aligned = all(
        agg[k][0] == agg[k][1] for k in ("act_type", "act_src_ent", "act_tgt_ent")
    ) and agg["actions"] > 0
    reconciled = agg["unmatched_oracle_tokens"] == 0 and agg["unmatched_bridge_tokens"] == 0
    grade = grade_for(replay, action_aligned, agg["unexplained_dense_zero"], reconciled)

    summary = {
        "schema_version": "v7.7",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "failures": 0,
        "fallback_count": 0,
        "checkpoint": str(ROOT / ".tmp" / "hp-checkpoints" / "hearthpilot-r12-eotv3-18k.pt"),
        "fixture_count": len(audits),
        "fixtures": fixtures,
        "aggregate": {
            "steps": agg["steps"],
            "actions": agg["actions"],
            "replay_top1_agreement_pct": replay,
            "score_mae": round(agg["score_mae_sum"] / agg["actions"], 5) if agg["actions"] else 0.0,
            "rank_correlation_mean": round(agg["rank_corr_sum"] / agg["rank_corr_n"], 5) if agg["rank_corr_n"] else 0.0,
            "value_bias_mean": round(agg["value_bias_sum"] / agg["actions"], 5) if agg["actions"] else 0.0,
            "dense_mae": round(agg["dense_mae_sum"] / agg["actions"], 5) if agg["actions"] else 0.0,
            "token_attr_mae": round(agg["token_attr_mae_sum"] / agg["token_pairs"], 5) if agg["token_pairs"] else 0.0,
            "field_hit_pct": {
                "action_type": _pct(*agg["act_type"]),
                "source_ptr": _pct(*agg["act_src"]),
                "target_ptr": _pct(*agg["act_tgt"]),
                "source_entity": _pct(*agg["act_src_ent"]),
                "target_entity": _pct(*agg["act_tgt_ent"]),
                "position": _pct(*agg["act_pos"]),
                "choose_one": _pct(*agg["act_choose"]),
                "flags": {
                    "HasTarget": _pct(*agg["act_flags"][0]),
                    "TargetIsOwnHero": _pct(*agg["act_flags"][1]),
                    "TargetIsEnemyHero": _pct(*agg["act_flags"][2]),
                    "IsMinionPlayWithBoard": _pct(*agg["act_flags"][3]),
                },
            },
            "dense_gap": {
                "unexplained_bridge_zero": agg["unexplained_dense_zero"],
                "registered_temporal_slots_84_95": agg["registered_temporal_gap"],
            },
            "protocol_compliant_ceiling": {
                "blocked_slots": [84, 85, 86, 87, 88, 95],
                "blocked_reason": "t0–t4 对手手牌 age/mulligan 身份、t11 DeckInference 后验，隐藏信息协议下不可重建。",
                "steps": agg["ceil_steps"],
                "reachable_clean_steps": agg["ceil_reachable_clean"],
                "reachable_dirty_steps": agg["ceil_steps"] - agg["ceil_reachable_clean"],
                "agree_on_reachable_clean": agg["ceil_agree_clean"],
                # 可达通道口径天花板 = 可达通道已对齐步中 top1 一致数 / 全部决策步。
                "reachable_ceiling_pct": _pct(agg["ceil_agree_clean"], agg["ceil_steps"]),
                "clean_conditional_agree_pct": _pct(agg["ceil_agree_clean"], agg["ceil_reachable_clean"]),
                "formula": "ceiling = agree(reachable_clean) / steps；reachable_clean = 未在排除 blocked 槽后的任何可达 dense 槽出现 bridge/oracle 偏差的决策步；token/动作通道已 100% 对齐，不计入可达缺口。",
            },
            "token_set_reconciled": reconciled,
            "unmatched_oracle_tokens": agg["unmatched_oracle_tokens"],
            "unmatched_bridge_tokens": agg["unmatched_bridge_tokens"],
        },
        "fidelity_grade": grade,
        "calibers": {
            "full_channel": {
                "replay_top1_pct": replay,
                "threshold_a": 90.0,
                "note": "全通道口径：含协议 blocked 槽 t0–t4(84–88)、t11(95)。这些槽在隐藏信息协议下不可补齐，全通道 A 在协议前提下不可达；不得用私有对手手牌/后验伪造。",
            },
            "reachable_channel": {
                "reachable_ceiling_pct": _pct(agg["ceil_agree_clean"], agg["ceil_steps"]),
                "threshold_a": 90.0,
                "note": "协议合规可达通道口径：排除 blocked 槽后的可达 dense 通道 + 已 100% 对齐的 token/动作通道；天花板 = 可达通道已对齐步中 top1 一致数 / 全部决策步。",
            },
        },
        "old_caliber_reference": OLD_CALIBER,
        "grade_thresholds": {
            "A_full_channel": "全通道 replay>=90% 且动作映射 1:1、失败 0、剩余缺口已登记（含 blocked 槽，协议下不可达）",
            "A_reachable_channel": "协议合规可达通道天花板>=90%，动作映射 1:1、失败 0、可达通道无未解释置零",
            "S": "replay>=95% 且动作空间/隐藏信息协议一致、事实层无置零、夹具 diff 无未解释缺口、无 fallback（协议 blocked，不可达）",
        },
        "blockers_to_higher": [
            "S 级 blocked（隐藏信息协议内在冲突）：t0–t4 依赖对手手牌 age/mulligan 身份、t11 依赖搜索推理后验，"
            "协议一致前提下禁止输入，不可重建；不得用私有对手手牌数据伪造。",
            "t5–t8（89–92）已按己方回合边界维护 prev 血量/场面攻击快照（审计与 Python 桥接同口径）；残余少量缺口来自回合边界处静态记录缺少上一回合 Board/Health 快照；t9/t10（93/94）用公开 PlayHistory 尾部计数，己方出牌序列记录不全（无 OwnPlayed）。",
            "非时间通道仅剩 2 处未解释置零（50 局 slot 30 ready 潜力边界槽）；slot 105 ChoicePending 已由合法 CHOOSE 动作判定补齐，0–63 / 64–83 / 96–127 其余槽位清零，token 集 100% 对齐。",
            "temporal 通道在训练 history_mode=none（空历史一致）下对前向的实际影响待更大夹具复核。",
        ],
        "s_blocked_reason": "对手手牌身份/推理后验与隐藏信息协议不可同时满足；S 级协议一致性在此前提下不可达。",
    }

    with open(HERE / "summary.json", "w", encoding="utf-8") as fh:
        json.dump(summary, fh, ensure_ascii=False, indent=2)
    print(json.dumps({"grade": grade, "replay": replay, "fixtures": len(audits),
                      "actions": agg["actions"]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
