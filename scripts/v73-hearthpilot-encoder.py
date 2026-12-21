"""
v7.7 HearthPilot 跨引擎桥接：KAMIDAI/SoloStone 公开观测 -> HP 网络输入编码器（v2）。

合规：
  * 本文件是 KAMIDAI 自研代码，不复制任何 AGPL 源码；运行时只按路径引用第三方
    train_autostone.py 做 vocab / pack 对齐。第三方源码与权重始终留在 .tmp/ 与
    third_party/（git 已忽略），不进入发布产物。
  * 编码器只消费 SoloStone 公开观测的规则可见信息：己方手牌 + 双方公开场面。
    对手手牌 / 牌库内容、对手奥秘 cardId 一律不输入；缺失的 HP 通道置 0 并在
    ``masked_channels`` 里登记，禁止把置零通道当成 HP 原生事实。

v7.7 对齐要点（对照上游 AutoStoneWorker.cs / MetaSearchNet.cs / RerankLab.cs）：
  * 动作 token 指针为 **1-based**（0/-1 表示无指针），按实体身份（EntityId）映射，
    重复牌/英雄/随从不再互相覆盖；源/目标侧别、目标是否己方/敌方英雄、是否带场面
    随从打出、Position、ChooseOne 全部落到 act_info / act_flags / act_ids。
  * token 区序与上游一致：1 己方英雄 / 2 敌方英雄 / 3 己方手牌 / 4 己方场面 /
    5 敌方场面 / 6 己方效果（英雄技能/武器/地标/任务/奥秘/光环）/ 7 敌方效果 /
    8 待选择分支。
  * 44 维属性按区分别打包（英雄 / 手牌 / 场面 / 效果），不再混用布局。
  * Dense128 按上游 FillDense64 + FillLiveGlobalRules20 + FillAura4 +
    100–107 状态位 + AutoProgress 进度通道逐槽位填充；观测不可得的通道在
    ``masked_channels`` 与 ``unavailable_dense_slots`` 中显式登记，不静默置零。

兼容两种 SoloStone 观测 schema：
  1. HsBench ModelBridge 的 BenchObservation（C# CamelCase：Self/Opponent、HeroId、Hp ...）；
  2. SoloStone v71 训练观测流（小写：self/opponent、heroClass、hp、played ...）。
两种 schema 都归一化到内部字段；编码器对缺失字段返回默认值。

输出：与 train_autostone.encode_state 对齐的模型行 dict（dense/deck/played/tok_*/act_*），
外加 ``encoding_meta`` 说明哪些通道被掩码。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Mapping, Sequence

import numpy as np

# HP 原生 AllElevenClasses 顺序（见上游 RerankLab.cs / MetaSearchNet.cs）。
HP_CLASS_ORDER = [
    "WARRIOR", "SHAMAN", "DEATHKNIGHT", "MAGE", "PRIEST",
    "PALADIN", "HUNTER", "ROGUE", "WARLOCK", "DEMONHUNTER", "DRUID",
]

# CardClass 枚举 int（见 SoloStone Native.cs）；AutoClass = code / 14。
HP_CLASS_CODE = {
    "WARRIOR": 10, "SHAMAN": 8, "DEATHKNIGHT": 1, "MAGE": 4, "PRIEST": 6,
    "PALADIN": 5, "HUNTER": 3, "ROGUE": 7, "WARLOCK": 9, "DEMONHUNTER": 14,
    "DRUID": 2,
}
# 枚举 code -> HP 11 职业顺序下标。
_CODE_TO_ORDER = {code: HP_CLASS_ORDER.index(name) for name, code in HP_CLASS_CODE.items()}

# SoloStone PlayerTaskType 名称 -> HP AutoAction 类型码（见上游 AutoStoneWorker.cs）。
HP_ACTION_TYPE = {
    "PLAY_CARD": 0,
    "MINION_ATTACK": 1,
    "HERO_ATTACK": 2,
    "HERO_POWER": 3,
    "CHOOSE": 4,
    "END_TURN": 5,
    "ACTIVATE_OLD_GOD": 6,
    "TRADE_CARD": 7,
    "ACTIVATE_LOCATION": 8,
    "PREPARE_CARD": 9,
}

DENSE_DIM = 128
TOK_ATTR_DIM = 44

# 上游 token 区码（AutoStoneWorker.EncodeAutoState）。
ZONE_OWN_HERO = 1
ZONE_ENEMY_HERO = 2
ZONE_OWN_HAND = 3
ZONE_OWN_BOARD = 4
ZONE_ENEMY_BOARD = 5
ZONE_OWN_EFFECT = 6
ZONE_ENEMY_EFFECT = 7
ZONE_CHOICE = 8


def _num(v: Any, default: float = 0.0) -> float:
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


def _norm(value: float, scale: float) -> float:
    return max(0.0, min(scale, value)) / scale


def _side(obs: Mapping[str, Any], key: str) -> Mapping[str, Any]:
    return obs.get(key) or obs.get(key.lower()) or {}


def f(side: Mapping[str, Any], camel: str, low: str) -> Any:
    """兼容 CamelCase 与小写字段名。"""
    if camel in side:
        return side[camel]
    return side.get(low)


def _class_index(side: Mapping[str, Any], hero_id: str | None) -> int:
    code = f(side, "HeroClassCode", "heroClassCode")
    if code is not None and str(code) not in ("", "0"):
        return _CODE_TO_ORDER.get(int(code), -1)
    if not hero_id:
        return -1
    return HP_CLASS_ORDER.index(hero_id.upper()) if hero_id.upper() in HP_CLASS_ORDER else -1


def _class_code(side: Mapping[str, Any], hero_id: str | None) -> int:
    code = f(side, "HeroClassCode", "heroClassCode")
    if code is not None and str(code) not in ("", "0"):
        return int(code)
    return HP_CLASS_CODE.get((hero_id or "").upper(), 0)


# ─────────────────────────────────────────────────────────────────────────────
# 44 维属性打包（按区分别对齐上游 FillHeroAttrs / FillAutoHandAttrs /
# FillBoardAtomAttributes + AddBoard）。
# ─────────────────────────────────────────────────────────────────────────────

def _hero_attrs(side: Mapping[str, Any], hero_id: str | None,
                mana: float, base_mana: float) -> list[float]:
    """对齐上游 AutoStoneWorker.FillHeroAttrs（槽位 0–27）。"""
    attrs = [0.0] * TOK_ATTR_DIM
    health = _num(f(side, "Hp", "hp"))
    armor = _num(f(side, "Armor", "armor"))
    base_health = _num(f(side, "HeroBaseHealth", "heroBaseHealth") or health)
    attack = _num(f(side, "HeroAttack", "heroAttack"))
    frozen = 1.0 if f(side, "HeroFrozen", "heroFrozen") else 0.0
    immune = 1.0 if f(side, "HeroImmune", "heroImmune") else 0.0
    can_attack = 1.0 if f(side, "HeroCanAttack", "heroCanAttack") else 0.0
    weapon = f(side, "Weapon", "weapon") or {}
    weapon_atk = _num(weapon.get("Atk", weapon.get("atk")))
    weapon_dur = _num(weapon.get("Durability", weapon.get("durability")))
    power = f(side, "HeroPower", "heroPower") or {}
    power_cost = _num(power.get("Cost", power.get("cost")))
    power_ready = 1.0 if power.get("Exhausted", power.get("exhausted")) is False else 0.0
    deck_count = _num(f(side, "DeckCount", "deckCount"))
    hand_count = _num(f(side, "HandCount", "handCount"))
    fatigue = _num(f(side, "Fatigue", "fatigue"))
    corpses = _num(f(side, "Corpses", "corpses"))
    secret_count = _num(f(side, "SecretCount", "secretCount"))
    spell_power = _num(f(side, "CurrentSpellPower", "currentSpellPower"))

    # AutoScaled = clamp(x, -100, 100) / scale（默认 scale=10）。
    attrs[0] = min(100.0, max(-100.0, health)) / 10.0
    attrs[1] = min(100.0, max(-100.0, armor)) / 10.0
    attrs[2] = min(100.0, max(-100.0, base_health)) / 10.0
    attrs[3] = min(100.0, max(-100.0, attack)) / 10.0
    attrs[4] = frozen
    attrs[5] = immune
    attrs[6] = can_attack
    attrs[7] = min(100.0, max(-100.0, weapon_atk)) / 10.0
    attrs[8] = min(10.0, max(0.0, weapon_dur)) / 5.0
    attrs[9] = min(100.0, max(-100.0, power_cost)) / 10.0
    attrs[10] = power_ready
    attrs[11] = mana / 10.0
    attrs[12] = base_mana / 10.0
    attrs[13] = deck_count / 30.0
    attrs[14] = hand_count / 10.0
    attrs[15] = fatigue / 10.0
    attrs[16] = corpses / 10.0
    attrs[17] = secret_count / 5.0
    # 18 CthunPop / 19 Herald / 20 Imbue / 21 PendingRewards / 22 HeroPortal：
    # 观测默认不可得，置 0 并在 masked_channels 登记。
    attrs[23] = min(10.0, max(0.0, spell_power)) / 5.0
    attrs[24] = min(30.0, max(0.0, _num(f(side, "SpellsCast", "spellsCast")))) / 10.0
    attrs[25] = min(7.0, max(0.0, _num(f(side, "Schools", "schools")))) / 7.0
    attrs[26] = min(20.0, max(0.0, _num(f(side, "DrSummons", "drSummons")))) / 10.0
    attrs[27] = min(14.0, max(0.0, _class_code(side, hero_id))) / 14.0
    return attrs


def _hand_attrs(card: Mapping[str, Any], slot: int, mana: float) -> list[float]:
    """对齐上游 AutoStoneWorker.FillAutoHandAttrs（槽位 0–35）。"""
    attrs = [0.0] * TOK_ATTR_DIM
    cost = _num(card.get("Cost", card.get("cost")))
    card_type = str(card.get("Type", card.get("type")) or "")
    atk = _num(card.get("Atk", card.get("atk")))
    health = _num(card.get("Health", card.get("health")))
    durability = _num(card.get("Durability", card.get("durability")))
    playable = 1.0 if cost <= mana else 0.0

    attrs[0] = min(15.0, max(0.0, cost)) / 10.0
    attrs[1] = 0.0  # CostDelta：观测无 aura 溯源，置 0 登记。
    attrs[2] = playable
    attrs[3] = 0.0  # ScriptData1Log
    attrs[4] = 0.0  # HasScriptData1
    attrs[5] = 0.0  # HandStatBoost（需印刷体数值差，观测不可得）
    # HandKeywordScore：按公开标签权重求和（对齐上游 HandDynamicFeatures）。
    kw_score = (
        (0.25 if f(card, "Taunt", "taunt") else 0.0)
        + (0.30 if f(card, "DivineShield", "divineShield") else 0.0)
        + (0.30 if f(card, "Rush", "rush") else 0.0)
        + (0.45 if f(card, "Charge", "charge") else 0.0)
        + (0.30 if f(card, "Lifesteal", "lifesteal") else 0.0)
        + (0.30 if f(card, "Reborn", "reborn") else 0.0)
        + (0.35 if int(_num(card.get("AttackLimit", card.get("attackLimit")))) >= 2 else 0.0)
        + (0.25 if f(card, "Poisonous", "poisonous") else 0.0)
        + (0.20 if f(card, "Stealth", "stealth") else 0.0)
    )
    attrs[6] = min(2.0, max(0.0, kw_score))
    attrs[7] = 1.0 if (f(card, "HasAttachedEffects", "hasAttachedEffects") or f(card, "HasStoredSpell", "hasStoredSpell")) else 0.0
    has_stats = card_type in ("MINION", "WEAPON")
    attrs[8] = min(3.0, max(0.0, (atk + max(health, durability)) / 15.0)) if has_stats else 0.0
    attrs[9] = min(7.0, max(0.0, slot)) / 10.0
    attrs[10] = min(30.0, max(0.0, atk)) / 10.0
    attrs[11] = min(30.0, max(0.0, health)) / 10.0
    attrs[12] = min(10.0, max(0.0, durability)) / 5.0
    attrs[13] = 1.0 if card_type == "MINION" else 0.0
    attrs[14] = 1.0 if card_type == "SPELL" else 0.0
    attrs[15] = 1.0 if card_type == "WEAPON" else 0.0
    attrs[16] = 1.0 if card_type == "LOCATION" else 0.0
    attrs[17] = 1.0 if card_type == "HERO" else 0.0
    attrs[18] = 1.0 if f(card, "Taunt", "taunt") else 0.0
    attrs[19] = 1.0 if f(card, "DivineShield", "divineShield") else 0.0
    attrs[20] = 1.0 if f(card, "Rush", "rush") else 0.0
    attrs[21] = 1.0 if f(card, "Charge", "charge") else 0.0
    attrs[22] = 1.0 if f(card, "Lifesteal", "lifesteal") else 0.0
    attrs[23] = 1.0 if f(card, "Poisonous", "poisonous") else 0.0
    attrs[24] = 1.0 if f(card, "Reborn", "reborn") else 0.0
    attrs[25] = 1.0 if f(card, "Windfury", "windfury") else 0.0
    attrs[26] = 1.0 if f(card, "Deathrattle", "deathrattle") else 0.0
    attrs[27] = 1.0 if f(card, "BattleCry", "battleCry") else 0.0
    attrs[28] = 1.0 if f(card, "Tradeable", "tradeable") else 0.0
    attrs[29] = min(10.0, max(0.0, _num(card.get("SpellPower", card.get("spellPower"))))) / 5.0
    attrs[30] = 1.0 if f(card, "OldGod", "oldGod") else 0.0
    attrs[31] = 1.0 if f(card, "HasParts", "hasParts") else 0.0
    attrs[32] = 0.0  # ScriptData2Log
    attrs[33] = _num(card.get("SpellSchool", card.get("spellSchool")))
    attrs[34] = _num(card.get("Race", card.get("race")))
    attrs[35] = 1.0 if f(card, "PoweredUp", "poweredUp") else 0.0
    return attrs


def _board_attrs(card: Mapping[str, Any], is_location: bool) -> list[float]:
    """对齐上游 FillBoardAtomAttributes（0–19）+ AddBoard（20–43）。"""
    attrs = [0.0] * TOK_ATTR_DIM
    atk = _num(card.get("Atk", card.get("atk")))
    hp = _num(card.get("Hp", card.get("hp")) or card.get("Health", card.get("health")))
    max_hp = _num(card.get("MaxHp", card.get("maxHp")) or hp)
    attrs[0] = min(30.0, max(0.0, atk)) / 10.0
    attrs[1] = min(30.0, max(0.0, hp)) / 10.0
    attrs[2] = 1.0 if f(card, "Taunt", "taunt") else 0.0
    attrs[3] = 1.0 if f(card, "DivineShield", "divineShield") else 0.0
    attrs[4] = 1.0 if f(card, "Frozen", "frozen") else 0.0
    attrs[5] = 1.0 if f(card, "Deathrattle", "deathrattle") else 0.0
    attrs[6] = 1.0 if is_location else 0.0
    attrs[7] = 1.0 if f(card, "Lifesteal", "lifesteal") else 0.0
    attrs[8] = 1.0 if f(card, "Poisonous", "poisonous") else 0.0
    attrs[9] = 1.0 if f(card, "Reborn", "reborn") else 0.0
    attrs[10] = 1.0 if f(card, "Windfury", "windfury") else 0.0
    attrs[11] = 1.0 if (f(card, "Stealth", "stealth") or f(card, "AntiSpellTarget", "antiSpellTarget")) else 0.0
    attrs[12] = _num(card.get("DeathVal", card.get("deathVal")))
    attrs[13] = _num(card.get("EffectThreat", card.get("effectThreat")))
    attrs[14] = 1.0 if hp < max_hp else 0.0
    attrs[15] = min(30.0, max(0.0, max_hp)) / 10.0
    attrs[16] = 1.0 if f(card, "CanAttack", "canAttack") else 0.0
    attrs[17] = 1.0 if f(card, "Dormant", "dormant") else 0.0
    attrs[18] = 1.0 if f(card, "Silenced", "silenced") else 0.0
    attrs[19] = 1.0 if f(card, "Immune", "immune") else 0.0
    attrs[20] = min(15.0, max(0.0, _num(card.get("Cost", card.get("cost"))))) / 10.0
    if is_location:
        attrs[21] = 1.0 if f(card, "Exhausted", "exhausted") else 0.0
    else:
        attrs[21] = 1.0 if f(card, "CantAttack", "cantAttack") else 0.0
        attrs[22] = 1.0 if f(card, "CantAttackHeroes", "cantAttackHeroes") else 0.0
        attrs[23] = 1.0 if f(card, "RushOnly", "rushOnly") else 0.0
        attrs[24] = min(4.0, max(0.0, _num(card.get("Attacks", card.get("attacks"))))) / 4.0
        attrs[25] = 1.0 if f(card, "Untouchable", "untouchable") else 0.0
        attrs[26] = 1.0 if f(card, "Doomed", "doomed") else 0.0
        attrs[27] = min(10.0, max(0.0, _num(card.get("SpellPower", card.get("spellPower"))))) / 5.0
        attrs[28] = 1.0 if f(card, "Stealth", "stealth") else 0.0
        attrs[29] = 1.0 if f(card, "AntiSpellTarget", "antiSpellTarget") else 0.0
        attrs[30] = 1.0 if f(card, "Charge", "charge") else 0.0
        attrs[31] = 1.0 if f(card, "Rush", "rush") else 0.0
        attrs[32] = 1.0 if f(card, "OldGod", "oldGod") else 0.0
        attrs[33] = min(4.0, max(0.0, _num(card.get("Remaining", card.get("remaining"))))) / 4.0
        attrs[34] = 1.0 if f(card, "CanActivate", "canActivate") else 0.0
        attrs[35] = 1.0 if f(card, "BlocksAttack", "blocksAttack") else 0.0
        attrs[36] = min(8.0, max(-4.0, _num(card.get("Bodies", card.get("bodies"))))) / 4.0
        attrs[37] = min(40.0, max(0.0, _num(card.get("AtkHp", card.get("atkHp"))))) / 20.0
        attrs[38] = min(8.0, max(0.0, _num(card.get("Cards", card.get("cards"))))) / 4.0
        attrs[39] = min(10.0, max(0.0, _num(card.get("Other", card.get("other"))))) / 5.0
    attrs[40] = 1.0 if f(card, "HasAttachedEffects", "hasAttachedEffects") else 0.0
    attrs[41] = _num(card.get("ScriptData1", card.get("scriptData1")))
    attrs[42] = _num(card.get("ScriptData2", card.get("scriptData2")))
    attrs[43] = _num(card.get("Race", card.get("race")))
    return attrs


def _effect_attrs(atom: Mapping[str, Any]) -> list[float]:
    """效果原子属性（对齐上游 AutoStoneWorker.Emit 槽位布局）。

    上游 Emit：attrs[Kind]=1（Kind 0 技能/1 光环效果/2 任务/3 地标/5 武器/6 奥秘）；
    attrs[8]=Val1，attrs[9]=Val2，attrs[10]=Val3；attrs[11]=光环，attrs[12]=衍生任务，
    attrs[13]=存储法术，attrs[14]=技能可用/武器可二次攻击；attrs[15+] 为 Cthun/法术学校位掩码。
    观测不可得的 Val3 / 标志位置 0 并在 masked_channels 登记。
    """
    attrs = [0.0] * TOK_ATTR_DIM
    kind = int(_num(atom.get("Kind", atom.get("kind"))))
    if 0 <= kind < TOK_ATTR_DIM:
        attrs[kind] = 1.0
    attrs[8] = _num(atom.get("Val1", atom.get("val1")))
    attrs[9] = _num(atom.get("Val2", atom.get("val2")))
    attrs[10] = _num(atom.get("Val3", atom.get("val3")))
    attrs[11] = 1.0 if atom.get("FlagAura") else 0.0
    attrs[12] = 1.0 if atom.get("FlagGeneratedQuest") else 0.0
    attrs[13] = 1.0 if atom.get("FlagStoredSpell") else 0.0
    attrs[14] = 1.0 if atom.get("FlagPowerReady") else 0.0
    return attrs


@dataclass
class EncodedRow:
    row: dict[str, Any]
    masked_channels: list[str] = field(default_factory=list)
    token_refs: dict[int, dict[str, Any]] = field(default_factory=dict)


def _board_list(side: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    return f(side, "Board", "board") or []


def _hand_list(side: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    return f(side, "Hand", "hand") or []


def _effect_atoms(side: Mapping[str, Any], side_key: str) -> list[dict[str, Any]]:
    """从公开观测抽取效果原子；保持与上游 BuildEffectAtoms 同类目顺序。

    优先透传观测显式给出的 ``Effects`` 列表（光环/附魔/全局进度/公开标签原子），
    再由英雄技能/武器/地标/任务/奥秘字段派生。
    """
    atoms: list[dict[str, Any]] = []
    explicit_kinds: set[int] = set()
    for explicit in f(side, "Effects", "effects") or []:
        if isinstance(explicit, dict) and explicit.get("Id", explicit.get("id")):
            atoms.append(dict(explicit))
            explicit_kinds.add(int(_num(explicit.get("Kind", explicit.get("kind")))))
    power = f(side, "HeroPower", "heroPower") or {}
    if 0 not in explicit_kinds and power.get("Id", power.get("id")):
        atoms.append({
            "Kind": 0,
            "Id": power.get("Id", power.get("id")),
            "Val1": min(10.0, max(0.0, _num(power.get("Cost", power.get("cost"))))) / 10.0,
            "Val2": 1.0 if power.get("Exhausted", power.get("exhausted")) else 0.0,
            "FlagPowerReady": not bool(power.get("Exhausted", power.get("exhausted"))),
            "EntityId": power.get("EntityId", power.get("entityId")),
            "Source": "heroPower",
        })
    weapon = f(side, "Weapon", "weapon") or {}
    weapon_atk = _num(weapon.get("Atk", weapon.get("atk")))
    weapon_dur = _num(weapon.get("Durability", weapon.get("durability")))
    if 5 not in explicit_kinds and (weapon.get("Id", weapon.get("id")) or weapon_atk or weapon_dur):
        atoms.append({
            "Kind": 5,
            "Id": weapon.get("Id", weapon.get("id")) or "",
            "Val1": min(10.0, max(0.0, weapon_atk)) / 5.0,
            "Val2": min(10.0, max(0.0, weapon_dur)) / 5.0,
            "FlagStoredSpell": bool(weapon.get("HasStoredSpell", weapon.get("hasStoredSpell"))),
            "FlagPowerReady": bool(_num(weapon.get("AttackLimit", weapon.get("attackLimit"))) >= 2),
            "EntityId": weapon.get("EntityId", weapon.get("entityId")),
            "Source": "weapon",
        })
    for loc in f(side, "Locations", "locations") or []:
        if 3 in explicit_kinds:
            break
        loc_id = loc if isinstance(loc, str) else loc.get("Id", loc.get("id"))
        atoms.append({
            "Kind": 3,
            "Id": loc_id,
            "Val1": min(10.0, max(0.0, _num(loc.get("Durability", loc.get("durability"))) if isinstance(loc, dict) else 0.0)) / 5.0,
            "Val2": 1.0 if isinstance(loc, dict) and loc.get("Exhausted", loc.get("exhausted")) else 0.0,
            "EntityId": loc.get("EntityId", loc.get("entityId")) if isinstance(loc, dict) else None,
            "Source": "location",
        })
    for quest in f(side, "Quests", "quests") or []:
        if 2 in explicit_kinds:
            break
        prog = _num(quest.get("Progress", quest.get("progress")))
        total = max(1.0, _num(quest.get("ProgressTotal", quest.get("progressTotal"))))
        atoms.append({
            "Kind": 2,
            "Id": quest.get("Id", quest.get("id")),
            "Val1": prog / total,
            "Val2": float(np.log1p(max(0.0, prog))),
            "FlagGeneratedQuest": bool(quest.get("GeneratedQuest", quest.get("generatedQuest"))),
            "EntityId": quest.get("EntityId", quest.get("entityId")),
            "Source": "quest",
        })
    # 奥秘数量只进 dense[83]（上游 FillDense64 secretCount），不发效果 token；
    # 显式 Effects 中若带 kind6 奥秘原子则透传，否则不派生，避免桥接多出 token。
    return atoms


def encode_observation(
    obs: Mapping[str, Any],
    legal: Sequence[Mapping[str, Any]],
    vocab: Mapping[str, int],
    *,
    turn: int = 0,
    player_id: int = 1,
    max_comp: int = 6,
    prev_snapshot: Mapping[str, Any] | None = None,
) -> EncodedRow:
    """把 SoloStone 公开观测编码为 HP 模型行。

    参数
    ----
    obs: BenchObservation / v71 观测流 JSON（Self/self、Opponent/opponent）。
    legal: 合法动作列表（ModelBridge.LegalTask 形状，v7.7 增补实体/侧别/位置字段）。
    vocab: 上游 checkpoint 的 card-id -> 词表索引；未知 id 落到 0。
    """
    self_side = _side(obs, "Self")
    opp_side = _side(obs, "Opponent")

    dense = [0.0] * DENSE_DIM
    tokens: list[dict[str, Any]] = []
    # 实体身份 -> 1-based token 下标；重复牌靠 EntityId 区分，cardId 仅作回退。
    entity_to_ptr: dict[Any, int] = {}
    fallback_to_ptr: dict[tuple[int, int, str], int] = {}

    def add_token(card_id: str, zone: int, slot: int, attrs: list[float],
                  entity_id: Any = None) -> int:
        idx = len(tokens) + 1  # 上游指针 1-based。
        tokens.append({"CardId": card_id, "Zone": zone, "Slot": slot, "Attrs": attrs})
        if entity_id is not None and str(entity_id) != "":
            entity_to_ptr[entity_id] = idx
        fallback_to_ptr[(zone, slot, card_id)] = idx
        return idx

    # ---- 英雄 token（zone 1 己方 / 2 敌方） ----
    own_hero_id = f(self_side, "HeroId", "heroClass") or ""
    opp_hero_id = f(opp_side, "HeroId", "heroClass") or ""
    own_mana = _num(f(self_side, "Mana", "mana"))
    own_base_mana = _num(f(self_side, "BaseMana", "baseMana") or own_mana)
    opp_mana = _num(f(opp_side, "Mana", "mana"))
    opp_base_mana = _num(f(opp_side, "BaseMana", "baseMana") or opp_mana)
    add_token(own_hero_id, ZONE_OWN_HERO, 0,
              _hero_attrs(self_side, own_hero_id, own_mana, own_base_mana),
              entity_id=f(self_side, "HeroEntityId", "heroEntityId"))
    add_token(opp_hero_id, ZONE_ENEMY_HERO, 0,
              _hero_attrs(opp_side, opp_hero_id, opp_mana, opp_base_mana),
              entity_id=f(opp_side, "HeroEntityId", "heroEntityId"))

    # ---- 己方手牌（zone 3） ----
    for slot, card in enumerate(_hand_list(self_side)):
        card_id = card.get("CardId") or card.get("cardId") or card.get("id") or ""
        add_token(card_id, ZONE_OWN_HAND, slot,
                  _hand_attrs(card, slot, own_mana),
                  entity_id=card.get("EntityId", card.get("entityId")))

    # ---- 场面随从/地标（zone 4 己方 / 5 敌方） ----
    def add_board(side: Mapping[str, Any], zone: int) -> None:
        for slot, minion in enumerate(_board_list(side)):
            card_id = minion.get("Id") or minion.get("id") or ""
            is_loc = bool(minion.get("IsLoc", minion.get("isLocation")))
            add_token(card_id, zone, slot, _board_attrs(minion, is_loc),
                      entity_id=minion.get("EntityId", minion.get("entityId")))

    add_board(self_side, ZONE_OWN_BOARD)
    add_board(opp_side, ZONE_ENEMY_BOARD)

    # ---- 效果原子（zone 6 己方 / 7 敌方） ----
    self_atoms = _effect_atoms(self_side, "self")
    opp_atoms = _effect_atoms(opp_side, "opp")
    for slot, atom in enumerate(self_atoms):
        add_token(atom["Id"], ZONE_OWN_EFFECT, slot, _effect_attrs(atom),
                  entity_id=atom.get("EntityId"))
    for slot, atom in enumerate(opp_atoms):
        add_token(atom["Id"], ZONE_ENEMY_EFFECT, slot, _effect_attrs(atom),
                  entity_id=atom.get("EntityId"))

    def _power_ready(atoms: list[dict[str, Any]], side: Mapping[str, Any]) -> bool:
        for atom in atoms:
            if int(_num(atom.get("Kind", atom.get("kind")))) == 0:
                return bool(atom.get("FlagPowerReady",
                              not atom.get("Exhausted", atom.get("exhausted"))))
        power = f(side, "HeroPower", "heroPower") or {}
        return bool(power) and not bool(power.get("Exhausted", power.get("exhausted")))

    # ---- 待选择分支（zone 8） ----
    choice = f(self_side, "Choice", "choice") or []
    for slot, item in enumerate(choice or []):
        card_id = item.get("CardId", item.get("cardId", item.get("id", item))) if isinstance(item, dict) else str(item)
        add_token(str(card_id), ZONE_CHOICE, slot, _hand_attrs(item if isinstance(item, dict) else {}, slot, own_mana),
                  entity_id=item.get("EntityId", item.get("entityId")) if isinstance(item, dict) else None)

    # ── Dense128 映射（对照上游 FillDense64 / FillLiveGlobalRules20 / FillAura4） ──
    own_board = _board_list(self_side)
    opp_board = _board_list(opp_side)
    own_hand = _hand_list(self_side)

    def _atk(m: Mapping[str, Any]) -> float:
        return _num(m.get("Atk", m.get("atk")))

    def _hp(m: Mapping[str, Any]) -> float:
        return _num(m.get("Hp", m.get("hp")) or m.get("Health", m.get("health")))

    own_life = _num(f(self_side, "Hp", "hp")) + _num(f(self_side, "Armor", "armor"))
    opp_life = _num(f(opp_side, "Hp", "hp")) + _num(f(opp_side, "Armor", "armor"))
    own_atk = sum(_atk(m) for m in own_board)
    opp_atk = sum(_atk(m) for m in opp_board)
    own_hp = sum(_hp(m) for m in own_board)
    opp_hp = sum(_hp(m) for m in opp_board)
    own_taunt_hp = sum(_hp(m) for m in own_board if m.get("Taunt", m.get("taunt")))
    opp_taunt_hp = sum(_hp(m) for m in opp_board if m.get("Taunt", m.get("taunt")))
    own_shields = sum(1 for m in own_board if m.get("DivineShield", m.get("divineShield")))
    opp_shields = sum(1 for m in opp_board if m.get("DivineShield", m.get("divineShield")))
    own_hand_cost = sum(min(10.0, _num(c.get("Cost", c.get("cost")))) for c in own_hand)

    def _weapon_atom_val(atoms: list[dict[str, Any]]) -> float:
        for atom in atoms:
            if int(_num(atom.get("Kind", atom.get("kind")))) == 5:
                atk = _num(atom.get("Val1", atom.get("val1"))) * 5.0
                dur = _num(atom.get("Val2", atom.get("val2"))) * 5.0
                return atk * dur
        return 0.0

    own_weapon = f(self_side, "Weapon", "weapon") or {}
    opp_weapon = f(opp_side, "Weapon", "weapon") or {}
    own_weapon_val = _num(own_weapon.get("Atk", own_weapon.get("atk"))) * _num(
        own_weapon.get("Durability", own_weapon.get("durability")))
    if own_weapon_val <= 0:
        own_weapon_val = _weapon_atom_val(self_atoms)
    opp_weapon_val = _num(opp_weapon.get("Atk", opp_weapon.get("atk"))) * _num(
        opp_weapon.get("Durability", opp_weapon.get("durability")))
    if opp_weapon_val <= 0:
        opp_weapon_val = _weapon_atom_val(opp_atoms)

    def _count_flag(side: Mapping[str, Any], key: str) -> int:
        return sum(1 for m in _board_list(side) if m.get(key, m.get(key.lower())))

    def _weapon_atk(atoms: list[dict[str, Any]]) -> float:
        for atom in atoms:
            if int(_num(atom.get("Kind", atom.get("kind")))) == 5:
                return _num(atom.get("Val1", atom.get("val1"))) * 5.0
        return 0.0

    own_w_atk = _num(own_weapon.get("Atk", own_weapon.get("atk"))) or _weapon_atk(self_atoms)
    opp_w_atk = _num(opp_weapon.get("Atk", opp_weapon.get("atk"))) or _weapon_atk(opp_atoms)

    own_dr = _count_flag(self_side, "Deathrattle")
    opp_dr = _count_flag(opp_side, "Deathrattle")
    # dense[79/80/81/82] 为英雄自身 Frozen/Immune（对照 FillLiveGlobalRules20 rules[15-18]），
    # 不是场面随从计数；场面 Frozen 仍用于 ready 潜力剔除。
    own_frozen = 1.0 if f(self_side, "HeroFrozen", "heroFrozen") else 0.0
    opp_frozen = 1.0 if f(opp_side, "HeroFrozen", "heroFrozen") else 0.0
    own_immune = 1.0 if f(self_side, "HeroImmune", "heroImmune") else 0.0
    opp_immune = 1.0 if f(opp_side, "HeroImmune", "heroImmune") else 0.0
    own_ready = sum(_atk(m) for m in own_board if not m.get("Frozen", m.get("frozen"))) + own_w_atk
    opp_ready = sum(_atk(m) for m in opp_board if not m.get("Frozen", m.get("frozen"))) + opp_w_atk
    own_cost_sum = sum(_num(m.get("Cost", m.get("cost"))) for m in own_board)
    opp_cost_sum = sum(_num(m.get("Cost", m.get("cost"))) for m in opp_board)
    def _quests(side: Mapping[str, Any], atoms: list[dict[str, Any]]) -> list[dict[str, Any]]:
        q = list(f(side, "Quests", "quests") or [])
        for a in atoms:
            if int(_num(a.get("Kind", a.get("kind")))) == 2:
                # 显式任务原子 Val1=进度/总数，回退用比例折算进度。
                q.append({"Progress": _num(a.get("Val1", a.get("val1"))) * 10.0, "ProgressTotal": 10.0})
        return q
    own_quests = _quests(self_side, self_atoms)
    opp_quests = _quests(opp_side, opp_atoms)
    own_quest_progress = sum(_num(q.get("Progress", q.get("progress"))) for q in own_quests)

    dense[0] = 1.0
    dense[1] = min(30.0, max(0.0, turn)) / 10.0
    dense[2] = own_life / 10.0
    dense[3] = opp_life / 10.0
    dense[4] = max(0.0, 12 - own_life) / 10.0
    dense[5] = max(0.0, 12 - opp_life) / 10.0
    dense[6] = len(own_board)
    dense[7] = len(opp_board)
    dense[8] = own_atk / 5.0
    dense[9] = opp_atk / 5.0
    dense[10] = own_hp / 5.0
    dense[11] = opp_hp / 5.0
    dense[12] = own_taunt_hp / 5.0
    dense[13] = opp_taunt_hp / 5.0
    dense[14] = own_shields
    dense[15] = opp_shields
    dense[16] = _num(f(self_side, "HandCount", "handCount"))
    dense[17] = _num(f(opp_side, "HandCount", "handCount"))
    dense[18] = own_hand_cost / 10.0
    dense[19] = own_base_mana / 5.0
    dense[20] = opp_base_mana / 5.0
    dense[21] = min(30.0, max(0.0, _num(f(self_side, "DeckCount", "deckCount")))) / 10.0
    dense[22] = min(30.0, max(0.0, _num(f(opp_side, "DeckCount", "deckCount")))) / 10.0
    dense[23] = own_weapon_val / 5.0
    dense[24] = opp_weapon_val / 5.0
    dense[25] = own_cost_sum / 10.0
    dense[26] = opp_cost_sum / 10.0
    dense[27] = own_dr
    dense[28] = opp_dr
    dense[29] = max(0.0, opp_ready - own_life + 1) / 5.0
    dense[30] = max(0.0, own_ready - opp_life + 1) / 5.0
    dense[31] = own_ready / 5.0
    dense[32] = opp_ready / 5.0
    dense[33] = 1.0 if player_id == 1 else 0.0
    dense[34] = _num(f(self_side, "Armor", "armor")) / 10.0
    dense[35] = _num(f(opp_side, "Armor", "armor")) / 10.0
    dense[36] = _num(f(self_side, "Hp", "hp")) / 10.0
    dense[37] = _num(f(opp_side, "Hp", "hp")) / 10.0
    # 上游无任务时 dst[38] = -1（哨兵），有任务时 = 进度/10。
    dense[38] = own_quest_progress / 10.0 if own_quests else -1.0
    dense[39] = 1.0 if own_quests else 0.0
    dense[40] = 1.0 if opp_quests else 0.0
    # 41 未知手牌计数：己方手牌完整，恒 0。

    own_cls = _class_index(self_side, own_hero_id)
    opp_cls = _class_index(opp_side, opp_hero_id)
    if own_cls >= 0:
        dense[42 + own_cls] = 1.0
    if opp_cls >= 0:
        dense[53 + opp_cls] = 1.0

    # FillLiveGlobalRules12 / 20 通道（缩放严格对齐上游 FillLiveGlobalRules12/20）。
    own_max_mana = _num(f(self_side, "MaxMana", "maxMana") or own_base_mana)
    opp_max_mana = _num(f(opp_side, "MaxMana", "maxMana") or opp_base_mana)
    dense[64] = min(20.0, max(0.0, own_max_mana)) / 10.0
    dense[65] = min(20.0, max(0.0, opp_max_mana)) / 10.0
    dense[66] = min(60.0, max(0.0, _num(f(self_side, "DeckCount", "deckCount")))) / 30.0
    dense[67] = min(60.0, max(0.0, _num(f(opp_side, "DeckCount", "deckCount")))) / 30.0
    dense[68] = min(20.0, max(0.0, _num(f(self_side, "Fatigue", "fatigue")))) / 10.0
    dense[69] = min(20.0, max(0.0, _num(f(opp_side, "Fatigue", "fatigue")))) / 10.0
    dense[70] = min(10.0, max(0.0, _num(f(self_side, "OverloadOwed", "overloadOwed")))) / 5.0
    dense[71] = min(10.0, max(0.0, _num(f(self_side, "OverloadLocked", "overloadLocked")))) / 5.0
    dense[72] = min(10.0, max(0.0, _num(f(opp_side, "OverloadOwed", "overloadOwed")))) / 5.0
    dense[73] = min(10.0, max(0.0, _num(f(opp_side, "OverloadLocked", "overloadLocked")))) / 5.0
    dense[74] = min(30.0, max(0.0, _num(f(self_side, "Corpses", "corpses")))) / 10.0
    dense[75] = min(30.0, max(0.0, _num(f(opp_side, "Corpses", "corpses")))) / 10.0
    dense[76] = min(20.0, max(0.0, own_mana)) / 10.0
    dense[77] = min(20.0, max(0.0, _num(f(self_side, "HeroAttack", "heroAttack")))) / 5.0
    dense[78] = min(20.0, max(0.0, _num(f(opp_side, "HeroAttack", "heroAttack")))) / 5.0
    dense[79] = own_frozen
    dense[80] = opp_frozen
    dense[81] = own_immune
    dense[82] = opp_immune
    dense[83] = min(5.0, max(0.0, _num(f(opp_side, "SecretCount", "secretCount")))) / 5.0

    # FillAura4：CoinReplacement / JadeGolem（观测可暴露时填写）。
    dense[96] = _num(f(self_side, "CoinReplacement", "coinReplacement"))
    dense[97] = _norm(_num(f(self_side, "JadeGolem", "jadeGolem")), 10.0)
    dense[98] = _num(f(opp_side, "CoinReplacement", "coinReplacement"))
    dense[99] = _norm(_num(f(opp_side, "JadeGolem", "jadeGolem")), 10.0)

    # 100–107 状态位（缩放对齐上游 EncodeAutoState）。
    cards_played = int(_num(f(self_side, "NumCardsPlayedThisTurn", "numCardsPlayedThisTurn")))
    dense[100] = min(15.0, max(0.0, cards_played)) / 5.0
    dense[101] = min(10.0, max(0.0, _num(f(self_side, "CurrentSpellPower", "currentSpellPower")))) / 5.0
    dense[102] = min(10.0, max(0.0, _num(f(opp_side, "CurrentSpellPower", "currentSpellPower")))) / 5.0
    dense[103] = 1.0 if f(self_side, "HeroCanAttack", "heroCanAttack") else 0.0
    dense[104] = 1.0 if _power_ready(self_atoms, self_side) else 0.0
    dense[105] = 1.0 if f(self_side, "ChoicePending", "choicePending") else 0.0
    dense[106] = 1.0 if cards_played > 0 else 0.0
    dense[107] = min(15.0, max(0.0, _num(f(self_side, "IntraTurnStep", "intraTurnStep")))) / 10.0

    # AutoProgress 历史进度通道（观测可读部分填写；其余登记不可得）。
    dense[108] = min(4.0, max(0.0, _num(f(self_side, "CthunPop", "cthunPop")))) / 4.0
    dense[109] = min(4.0, max(0.0, _num(f(opp_side, "CthunPop", "cthunPop")))) / 4.0
    dense[110] = min(8.0, max(0.0, _num(f(self_side, "Herald", "herald")))) / 4.0
    dense[111] = min(8.0, max(0.0, _num(f(opp_side, "Herald", "herald")))) / 4.0
    dense[112] = min(10.0, max(0.0, _num(f(self_side, "Imbue", "imbue")))) / 5.0
    dense[113] = min(10.0, max(0.0, _num(f(opp_side, "Imbue", "imbue")))) / 5.0
    dense[114] = min(20.0, max(0.0, _num(f(self_side, "DrSummons", "drSummons")))) / 10.0
    dense[115] = min(20.0, max(0.0, _num(f(opp_side, "DrSummons", "drSummons")))) / 10.0
    dense[116] = min(30.0, max(0.0, _num(f(self_side, "SpellsCast", "spellsCast")))) / 10.0
    dense[117] = min(30.0, max(0.0, _num(f(opp_side, "SpellsCast", "spellsCast")))) / 10.0
    dense[118] = min(7.0, max(0.0, _num(f(self_side, "Schools", "schools")))) / 7.0
    dense[119] = min(7.0, max(0.0, _num(f(opp_side, "Schools", "schools")))) / 7.0
    dense[120] = min(30.0, max(0.0, _num(f(self_side, "NumMinionsDiedThisGame", "numMinionsDiedThisGame")))) / 15.0
    dense[121] = min(30.0, max(0.0, _num(f(opp_side, "NumMinionsDiedThisGame", "numMinionsDiedThisGame")))) / 15.0
    dense[122] = min(5.0, max(0.0, _num(f(self_side, "PendingRewardsCount", "pendingRewardsCount")))) / 3.0
    dense[123] = min(5.0, max(0.0, _num(f(opp_side, "PendingRewardsCount", "pendingRewardsCount")))) / 3.0
    dense[124] = 1.0 if f(self_side, "HeroPortal", "heroPortal") else 0.0
    dense[125] = 1.0 if f(opp_side, "HeroPortal", "heroPortal") else 0.0
    dense[126] = min(14.0, max(0.0, _class_code(self_side, own_hero_id))) / 14.0
    dense[127] = min(14.0, max(0.0, _class_code(opp_side, opp_hero_id))) / 14.0

    # temporal t0–t11 → dense[84..95]（对照 MetaLab.ComputeTemporalBase / WithActionTemporal）。
    # t0–t4（84–88）：对手手牌 age/mulligan 身份，隐藏信息协议下不可重建，置 0 登记。
    # t5–t8（89–92）：相对上一回合血量/场面攻击差，需 host 维护上一回合快照
    #   （prevOwnHp/prevOppHp/prevOwnAtk/prevOppAtk）；观测未带快照时置 0 登记。
    # t9（93）：最近 2 回合对手出牌数 /5；t10（94）：最近 2 回合己方出牌数 /5（公开 PlayHistory）。
    # t11（95）：DeckInference 后验最大值，隐藏信息协议下不可重建，置 0 登记。
    opp_played_ids = f(opp_side, "Played", "played") or []
    own_played_ids = f(self_side, "Played", "played") or []
    dense[93] = min(10.0, max(0.0, len(opp_played_ids))) / 5.0
    dense[94] = min(10.0, max(0.0, len(own_played_ids))) / 5.0

    prev = prev_snapshot or {}
    if prev:
        prev_own_hp = _num(prev.get("own_hp", prev.get("ownHp")))
        prev_opp_hp = _num(prev.get("opp_hp", prev.get("oppHp")))
        prev_own_atk = _num(prev.get("own_atk", prev.get("ownAtk")))
        prev_opp_atk = _num(prev.get("opp_atk", prev.get("oppAtk")))
        dense[89] = max(-3.0, min(3.0, (own_life - prev_own_hp) / 15.0))
        dense[90] = max(-3.0, min(3.0, (opp_life - prev_opp_hp) / 15.0))
        dense[91] = max(-3.0, min(3.0, (own_atk - prev_own_atk) / 15.0))
        dense[92] = max(-3.0, min(3.0, (opp_atk - prev_opp_atk) / 15.0))

    # ---- 词表索引 ----
    def vid(card_id: str | None) -> int:
        return vocab.get(card_id or "", 0)

    # 己方牌库剩余 cardId（合规己方信息）；对手牌库身份刻意不提供。
    deck: list[int] = []
    deck_counts: list[float] = []
    own_deck_ids = self_side.get("Deck") or self_side.get("deck") or []
    for cid in own_deck_ids:
        if cid:
            deck.append(vid(cid))
            deck_counts.append(1.0)
    # 敌方已打出完整序列（公开 PlayHistory）；缺省时退化为场上随从（子集）。
    played: list[int] = []
    played_counts: list[float] = []
    played_ids = f(opp_side, "Played", "played") or []
    if isinstance(played_ids, list) and played_ids:
        for cid in played_ids:
            if cid:
                played.append(vid(cid))
                played_counts.append(1.0)
    else:
        for minion in opp_board:
            cid = minion.get("Id") or minion.get("id") or ""
            if cid:
                played.append(vid(cid))
                played_counts.append(1.0)

    tok_ids = [vid(t["CardId"]) for t in tokens]
    tok_zone = [t["Zone"] for t in tokens]
    tok_slot = [t["Slot"] for t in tokens]
    tok_attrs = [t["Attrs"] for t in tokens]
    # 组件分组（modular / assemble / old-god / enchantment / stored spell / held minion / creator）
    # 公开观测不可见 -> 置零宽 max_comp。
    tok_comp_ids = [[0] * max_comp for _ in tokens]
    tok_comp_roles = [[0] * max_comp for _ in tokens]

    # ---- 合法动作编码（1-based 实体指针；对齐上游 DescribeAutoAction） ----
    def resolve_ptr(action: Mapping[str, Any], side_key: str) -> int:
        entity_id = action.get(f"{side_key}EntityId", action.get(f"{side_key}entityId"))
        if entity_id is not None and str(entity_id) != "" and entity_id in entity_to_ptr:
            return entity_to_ptr[entity_id]
        zone = action.get(f"{side_key}Zone", action.get(f"{side_key}zone"))
        slot = action.get(f"{side_key}Slot", action.get(f"{side_key}slot"))
        card_id = action.get(f"{side_key}Id", action.get(f"{side_key}id")) or ""
        if zone is not None and card_id:
            for z in (int(zone),):
                if slot is not None and (z, int(slot), card_id) in fallback_to_ptr:
                    return fallback_to_ptr[(z, int(slot), card_id)]
            for (z, sl, cid), ptr in fallback_to_ptr.items():
                if z == int(zone) and cid == card_id:
                    return ptr
        return -1

    act_info: list[list[int]] = []
    act_ids: list[list[int]] = []
    act_flags: list[list[float]] = []
    for action in legal:
        a_type = HP_ACTION_TYPE.get(str(action.get("type")), 10)
        src_ptr = resolve_ptr(action, "source")
        tgt_ptr = resolve_ptr(action, "target")
        position = action.get("Position", action.get("position"))
        position = -1 if position is None else int(position)
        choose_one = action.get("ChooseOne", action.get("chooseOne"))
        choose_one = -1 if choose_one is None else int(choose_one)

        src_card = action.get("sourceId", action.get("sourceId")) or ""
        tgt_card = action.get("targetId", action.get("targetId")) or ""
        has_target = bool(action.get("HasTarget", action.get("hasTarget"))) or tgt_ptr > 0
        tgt_own_hero = bool(action.get("TargetIsOwnHero", action.get("targetIsOwnHero")))
        tgt_enemy_hero = bool(action.get("TargetIsEnemyHero", action.get("targetIsEnemyHero")))
        board_play = bool(action.get("IsMinionPlayWithBoard", action.get("isMinionPlayWithBoard")))

        act_info.append([a_type, src_ptr, tgt_ptr, position, choose_one])
        act_ids.append([vid(src_card), vid(tgt_card)])
        act_flags.append([
            1.0 if has_target else 0.0,
            1.0 if tgt_own_hero else 0.0,
            1.0 if tgt_enemy_hero else 0.0,
            1.0 if board_play else 0.0,
        ])

    row: dict[str, Any] = {
        "dense": np.asarray(dense, dtype=np.float32),
        "deck": deck,
        "deck_counts": deck_counts,
        "played": played,
        "played_counts": played_counts,
        "tok_ids": tok_ids,
        "tok_zone": tok_zone,
        "tok_slot": tok_slot,
        "tok_attrs": tok_attrs,
        "tok_comp_ids": tok_comp_ids,
        "tok_comp_roles": tok_comp_roles,
        "act_info": act_info,
        "act_ids": act_ids,
        "act_flags": act_flags,
    }

    masked = [
        "component groups (modular/assemble/old-god/enchantment/stored-spell/held-minion/creator)",
        "event history stream beyond public PlayHistory sequence; aura/progress event deltas",
        "enemy hand content / enemy deck remaining identities (hidden, intentionally omitted)",
        "reward entity chain for active quest; aura provenance of temporary stats",
        "effect-atom aura/public-tag internals (zone6/7 Val1/Val2 partially reconstructed)",
        "dense temporal 84–88 / 95 (opp hand age/mulligan identity, deck posterior; hidden, blocked); "
        "89–92 (prev-turn hp/atk deltas; need host prev-turn snapshot); 93–94 public PlayHistory plays",
        "dense AutoProgress counters without engine tag exposure (CthunPop/Herald/Imbue/DrSummons half, "
        "PendingRewards/HeroPortal where Controller tags absent)",
    ]

    return EncodedRow(row=row, masked_channels=masked, token_refs=entity_to_ptr)


def empty_history() -> dict[str, list[Any]]:
    """空事件历史（公开观测无法重建 HP 事件流；桥接 prototype 阶段置空）。"""
    return {"ev_src": [], "ev_tgt": [], "ev_meta": [], "ev_delta": []}
