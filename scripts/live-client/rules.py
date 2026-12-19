"""
rules.py — L3 关键词 / 状态位解析骨架

炉石关键词（嘲讽、圣盾、潜行、冻结、风怒、突袭、冲锋、剧毒、吸血、重生等）
在客户端以角标 / 发光 / 图标的形式呈现；PoC 阶段先提供卡面关键词的归一化与
标记接口，真实图标识别在 P1/P2 阶段接入。
"""

from __future__ import annotations

from typing import Dict, List

# 引擎内部关键词 → 展示/归一化名（与 cards.js KW_NAME 口径保持一致）
KEYWORD_ALIASES: Dict[str, List[str]] = {
    "taunt": ["嘲讽", "taunt"],
    "divine_shield": ["圣盾", "divine shield"],
    "stealth": ["潜行", "stealth"],
    "frozen": ["冻结", "frozen"],
    "windfury": ["风怒", "windfury"],
    "rush": ["突袭", "rush"],
    "charge": ["冲锋", "charge"],
    "poisonous": ["剧毒", "poisonous"],
    "lifesteal": ["吸血", "lifesteal"],
    "rebirth": ["重生", "rebirth"],
}


def normalize_keywords(kw: List[str]) -> List[str]:
    """归一化关键词列表，去重并保持顺序。"""
    seen: List[str] = []
    for k in kw or []:
        if k and k not in seen:
            seen.append(k)
    return seen


def has_keyword(kw: List[str], name: str) -> bool:
    aliases = {a.lower() for a in KEYWORD_ALIASES.get(name, [])}
    return any(k.lower() in aliases for k in kw or [])


def status_flags(can_attack: bool | None, can_play: bool | None,
                 power_used: bool | None) -> Dict[str, bool | None]:
    """回合状态位汇总；None 表示视觉未能确认。"""
    return {
        "canAttack": can_attack,
        "canPlay": can_play,
        "heroPowerUsed": power_used,
    }
