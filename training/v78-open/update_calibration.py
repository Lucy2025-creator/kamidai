#!/usr/bin/env python3
"""v7.8 第3项 · 回写 rule-calibration.json 的 M1-M7 状态与证据。

只读既有校准 JSON，按本轮修复结果更新 mismatch status / evidence / counts；
不修改受保护的 V77 训练文件。可重复执行（幂等）。
"""
from __future__ import annotations

import datetime
import json
import pathlib

ROOT = pathlib.Path(r"D:\DSH\Future\kamidai")
CAL = ROOT / "training" / "v78-open" / "rule-calibration.json"

UPDATES = {
    "M1": {
        "status": "resolved",
        "detail": "三端 mulligan 口径统一为 keep-all：SoloStone 引擎未建模换牌决策；Modern 经 StartWithFullKeep 自动全留；Fireplace 透传 MULLIGAN 动作但策略不做取舍（空 mulligan_entity_ids）。评测证据 mulliganPolicy 固定为 keep-all。",
        "evidence": {
            "bridge": ".tmp/opensource-v77/tavern_bridge.py（MULLIGAN_POLICY / M1 文档段）",
            "report": "training/v78-open/tavern-kamidai-report.json（mulliganPolicy=keep-all）",
            "modern": "StartWithFullKeep，决策循环内无 mulligan 选项",
        },
    },
    "M2": {
        "status": "resolved",
        "detail": "played 历史由桥接代理本地累计：仅我方公开打出牌，衍生物入场即计入，去重，截断最近 24 张，与 SoloStone 侧车 self.played=24 口径一致；对手隐藏手牌/牌库内容不入轨。",
        "evidence": {
            "bridge": ".tmp/opensource-v77/tavern_bridge.py（played 截断 24）",
            "modernHost": ".tmp/opensource-v77/modern_kamidai_host.py（played[-24:]）",
        },
    },
    "M3": {
        "status": "resolved",
        "detail": "CHOICE 选项编码表：choices=[{index,entityId,cardId,name}]，来源 pending_choice.options 与手牌 choose_options；CHOOSE 带 choiceId，PLAY_CARD/USE_HERO_POWER 带 optionId；实体解析不到保持 None，不回灌原始引擎实体 id。",
        "evidence": {
            "encoding": ".tmp/opensource-v77/tavern_bridge.py（choice_encoding / choice_index / fireplace_action_to_solostone）",
            "modernHost": ".tmp/opensource-v77/modern_kamidai_host.py（build_entity_index / map_action）",
        },
    },
    "M4": {
        "status": "resolved",
        "detail": "Fireplace 手牌类型优先经 cards.db 按 card_id 取 CardType 枚举映射（HERO/MINION/SPELL/ENCHANTMENT/WEAPON/LOCATION）；DB 未收录再按观测属性回退（耐久→WEAPON，攻/血→MINION，否则 SPELL），不再无条件 OTHER。",
        "evidence": {
            "bridge": ".tmp/opensource-v77/tavern_bridge.py（_card_type_label / _CARD_TYPE_MAP）",
            "test": ".tmp/opensource-v77/tavern_bridge_test.py（16 断言全 PASS）",
        },
    },
    "M5": {
        "status": "resolved",
        "detail": "卡级静态普查补到 Modern 侧：解析隔离克隆 CardDefs.xml（build 38377），与 SoloStone 内部校准并表；18 个机制标签给两端计数与差值，牌型分布并表。战吼/光环/buff/复制/发现/tradeable 无静态 GameTag，标 not-static-tag，不做差值结论。",
        "evidence": {
            "census": "training/v78-open/m5-census.json（SoloStone 11867 / Modern 8303）",
            "script": "training/v78-open/m5_static_census.py",
        },
    },
    "M6": {
        "status": "completed-partial",
        "detail": "逐卡黄金对照已执行：34 卡（固定 13 张抽样 + 战吼/亡语/奥秘/光环/buff/复制/发现/武器/法术等代表卡），静态字段 + 最小对局可观测结果类跨引擎 diff。9 卡两端动态打出且结果类一致；12 卡静态一致但一端未合法打出（partial，不下结算结论）；13 张较新扩展卡不在 Fireplace 9611 卡库（not-comparable，不冒充对照）。可比字段内未检出引擎分叉；probe-gap 字段仅代表探针拿不到标签。",
        "evidence": {
            "diff": "training/v78-open/m6-golden-diff.json",
            "soloSnapshot": "training/v78-open/m6-solo-snapshot.json",
            "fireSnapshot": "training/v78-open/m6-fireplace-snapshot.json",
            "scripts": ["training/v78-open/m6_golden_solo.mjs", "training/v78-open/m6_golden_fireplace.py", "training/v78-open/m6_compare.py"],
        },
    },
    "M7": {
        "status": "resolved",
        "detail": "KAMIDAI 决策回喂 Modern oracle 桥接打通：host 常驻 v77 侧车 + ModernOracle.dll，每个 decision 把 Modern 公开观测投影成侧车请求，decide 后按 actionIndex 回选 Modern legal 动作。实测 1 局完整对局，49 决策，0 错误，outcome Completed=true。",
        "evidence": {
            "host": ".tmp/opensource-v77/modern_kamidai_host.py",
            "report": ".tmp/opensource-v77/modern-kamidai-report.json（49 decisions / 0 errors / Completed）",
        },
    },
}


def main() -> None:
    data = json.loads(CAL.read_text(encoding="utf-8"))
    by_id = {m["id"]: m for m in data["mismatches"]}
    for mid, upd in UPDATES.items():
        m = by_id[mid]
        m["status"] = upd["status"]
        m["detail"] = upd["detail"]
        m["evidence"] = upd["evidence"]

    # 证据块刷新到本轮报告
    data["evidence"]["fireplace"] = {
        "source": "training/v78-open/tavern-kamidai-report.json",
        "engine": "TavernLab-HSsim fireplace",
        "games": 1,
        "completed": True,
        "decisions": 29,
        "bridgeErrors": 0,
        "note": "Kamidai 侧执 p0，对手内建 RandomAgent；mulligan 全留。",
    }
    data["evidence"]["modern"] = {
        "source": ".tmp/opensource-v77/modern-kamidai-report.json",
        "engine": "SabberStone-Modern oracle",
        "games": 1,
        "completed": True,
        "decisions": 49,
        "bridgeErrors": 0,
        "outcome": {"Completed": True, "WinnerPlayerId": 2},
        "note": "KAMIDAI(v78-best) 逐决策回喂 Modern；侧车只推理不训练。",
    }

    statuses = [m["status"] for m in data["mismatches"]]
    data["counts"] = {
        "mechanicsRows": len(data["mechanics"]),
        "resolvedMismatches": sum(s == "resolved" for s in statuses),
        "partialPass": sum(s == "completed-partial" for s in statuses),
        "openMismatches": sum(s == "open" for s in statuses),
        "blockedMismatches": sum(s == "open-blocked" for s in statuses),
        "sampledKeyCards": 13,
        "m6ComparedCards": 34,
    }
    data["generatedAt"] = datetime.datetime.now().isoformat(timespec="seconds")
    CAL.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"ok": True, "out": str(CAL), **data["counts"]}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
