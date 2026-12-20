"""
v7.3 HearthPilot 跨引擎桥接：KAMIDAI/SoloStone 公开观测 -> HP 网络输入编码器（prototype）。

边界（合规）：
  * 本文件是 KAMIDAI 自研代码，不复制任何 AGPL 源码；运行时只按路径引用第三方
    train_autostone.py 做 vocab / pack 对齐。第三方源码与权重始终留在 .tmp/ 与
    third_party/（git 已忽略），不进入发布产物。
  * 编码器只消费 SoloStone 公开观测的规则可见信息：己方手牌 + 双方公开场面。
    对手手牌 / 牌库内容、对手奥秘 cardId 一律不输入；缺失的 HP 通道置 0 并在
    ``masked_channels`` 里登记，禁止把置零通道当成 HP 原生事实。

兼容两种 SoloStone 观测 schema：
  1. HsBench ModelBridge 的 BenchObservation（C# CamelCase：Self/Opponent、HeroId、Hp ...）；
  2. SoloStone v71 训练观测流（小写：self/opponent、heroClass、hp、played ...，字段更全）。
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


def _class_index(hero_id: str | None) -> int:
    if not hero_id:
        return -1
    return HP_CLASS_ORDER.index(hero_id.upper()) if hero_id.upper() in HP_CLASS_ORDER else -1


def _minion_attrs(card: Mapping[str, Any], atk: float, hp: float, cost: float,
                  mana: float) -> list[float]:
    """44 维随从/手牌属性；能从公开观测拿到的填，其余置 0 并在 meta 登记。"""
    attrs = [0.0] * TOK_ATTR_DIM
    attrs[0] = _norm(cost, 10.0)
    attrs[1] = 1.0 if cost <= mana else 0.0
    attrs[2] = _norm(atk, 10.0)
    attrs[3] = _norm(hp, 10.0)
    attrs[4] = 1.0 if f(card, "Taunt", "taunt") else 0.0
    attrs[5] = 1.0 if f(card, "DivineShield", "divineShield") else 0.0
    # 6 deathrattle：公开观测无该字段，掩码。
    attrs[7] = 1.0 if f(card, "Type", "type") == "SPELL" else 0.0
    attrs[8] = 1.0 if f(card, "Type", "type") == "MINION" else 0.0
    attrs[9] = 1.0 if f(card, "Type", "type") in ("WEAPON", "LOCATION") else 0.0
    attrs[10] = _norm(atk, 10.0)
    attrs[11] = _norm(hp, 10.0)
    attrs[12] = 1.0 if f(card, "Rush", "rush") else 0.0
    attrs[13] = 1.0 if f(card, "Charge", "charge") else 0.0
    attrs[14] = 1.0 if f(card, "Lifesteal", "lifesteal") else 0.0
    attrs[15] = 1.0 if f(card, "Poisonous", "poisonous") else 0.0
    attrs[16] = 1.0 if f(card, "Reborn", "reborn") else 0.0
    attrs[17] = 1.0 if f(card, "Windfury", "windfury") else 0.0
    # 18 battlecry / 19 spell school / 20 has parts：观测无，掩码。
    return attrs


@dataclass
class EncodedRow:
    row: dict[str, Any]
    masked_channels: list[str] = field(default_factory=list)
    token_refs: dict[int, dict[str, Any]] = field(default_factory=dict)


def encode_observation(
    obs: Mapping[str, Any],
    legal: Sequence[Mapping[str, Any]],
    vocab: Mapping[str, int],
    *,
    turn: int = 0,
    player_id: int = 1,
    max_comp: int = 6,
) -> EncodedRow:
    """把 SoloStone 公开观测编码为 HP 模型行。

    参数
    ----
    obs: BenchObservation / v71 观测流 JSON（Self/self、Opponent/opponent）。
    legal: 合法动作列表（ModelBridge.LegalTask 形状）。
    vocab: 上游 checkpoint 的 card-id -> 词表索引；未知 id 落到 0。
    """
    self_side = _side(obs, "Self")
    opp_side = _side(obs, "Opponent")

    dense = [0.0] * DENSE_DIM
    tokens: list[dict[str, Any]] = []
    token_by_id: dict[str, int] = {}

    # ---- 英雄 token（zone 1 己方 / 2 敌方） ----
    def add_hero(side: Mapping[str, Any], zone: int, ready: bool) -> None:
        mana = _num(f(side, "Mana", "mana"))
        deck_count = _num(f(side, "DeckCount", "deckCount"))
        hand_count = _num(f(side, "HandCount", "handCount"))
        attrs = [0.0] * TOK_ATTR_DIM
        attrs[0] = 3.0
        attrs[2] = 3.0
        attrs[9] = 0.2
        attrs[10] = 1.0
        attrs[11] = _norm(mana, 10.0)
        attrs[12] = _norm(mana, 10.0)
        attrs[13] = _norm(deck_count, 30.0)
        attrs[14] = _norm(hand_count, 10.0)
        cls = _class_index(f(side, "HeroId", "heroClass"))
        if cls >= 0:
            attrs[27] = cls
        hero_id = f(side, "HeroId", "heroClass") or ""
        idx = len(tokens)
        tokens.append({"CardId": hero_id, "Zone": zone, "Slot": 0, "Attrs": attrs})
        if hero_id:
            token_by_id[hero_id] = idx

    add_hero(self_side, 1, True)
    add_hero(opp_side, 2, False)

    # ---- 己方手牌（zone 3） ----
    for slot, card in enumerate(f(self_side, "Hand", "hand") or []):
        card_id = card.get("CardId") or card.get("cardId") or card.get("id") or ""
        attrs = _minion_attrs(card, _num(card.get("Atk", card.get("atk"))),
                              _num(card.get("Health", card.get("health"))),
                              _num(card.get("Cost", card.get("cost"))),
                              _num(f(self_side, "Mana", "mana")))
        idx = len(tokens)
        tokens.append({"CardId": card_id, "Zone": 3, "Slot": slot, "Attrs": attrs})
        if card_id:
            token_by_id[card_id] = idx

    # ---- 场面随从（zone 4 己方 / 5 敌方） ----
    def add_board(side: Mapping[str, Any], zone: int) -> None:
        for slot, minion in enumerate(f(side, "Board", "board") or []):
            card_id = minion.get("Id") or minion.get("id") or ""
            atk = _num(minion.get("Atk", minion.get("atk")))
            hp = _num(minion.get("Hp", minion.get("hp")))
            attrs = _minion_attrs(minion, atk, hp, 0.0, _num(f(side, "Mana", "mana")))
            idx = len(tokens)
            tokens.append({"CardId": card_id, "Zone": zone, "Slot": slot, "Attrs": attrs})
            if card_id:
                token_by_id[card_id] = idx

    add_board(self_side, 4)
    add_board(opp_side, 5)

    # ---- Dense128 映射（对照上游 FillDense64 / FillLiveGlobalRules20） ----
    own_life = _num(f(self_side, "Hp", "hp")) + _num(f(self_side, "Armor", "armor"))
    opp_life = _num(f(opp_side, "Hp", "hp")) + _num(f(opp_side, "Armor", "armor"))
    own_board = f(self_side, "Board", "board") or []
    opp_board = f(opp_side, "Board", "board") or []
    own_atk = sum(_num(m.get("Atk", m.get("atk"))) for m in own_board)
    opp_atk = sum(_num(m.get("Atk", m.get("atk"))) for m in opp_board)
    own_hp = sum(_num(m.get("Hp", m.get("hp"))) for m in own_board)
    opp_hp = sum(_num(m.get("Hp", m.get("hp"))) for m in opp_board)
    own_taunt_hp = sum(_num(m.get("Hp", m.get("hp"))) for m in own_board if m.get("Taunt", m.get("taunt")))
    opp_taunt_hp = sum(_num(m.get("Hp", m.get("hp"))) for m in opp_board if m.get("Taunt", m.get("taunt")))
    own_shields = sum(1 for m in own_board if m.get("DivineShield", m.get("divineShield")))
    opp_shields = sum(1 for m in opp_board if m.get("DivineShield", m.get("divineShield")))
    own_hand = f(self_side, "Hand", "hand") or []
    own_hand_cost = sum(min(10.0, _num(c.get("Cost", c.get("cost")))) for c in own_hand)

    own_weapon = f(self_side, "Weapon", "weapon") or {}
    opp_weapon = f(opp_side, "Weapon", "weapon") or {}
    own_weapon_val = _num(own_weapon.get("Atk", own_weapon.get("atk"))) * _num(
        own_weapon.get("Durability", own_weapon.get("durability")))
    opp_weapon_val = _num(opp_weapon.get("Atk", opp_weapon.get("atk"))) * _num(
        opp_weapon.get("Durability", opp_weapon.get("durability")))

    dense[0] = 1.0
    dense[1] = _norm(turn, 30.0)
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
    dense[19] = _norm(_num(f(self_side, "Mana", "mana")), 5.0)
    # 20 敌方 base mana：BenchObserver 未提供，掩码（v71 流有 baseMana 时可补）。
    dense[21] = _norm(_num(f(self_side, "DeckCount", "deckCount")), 30.0)
    dense[22] = _norm(_num(f(opp_side, "DeckCount", "deckCount")), 30.0)
    dense[23] = own_weapon_val / 5.0
    dense[24] = opp_weapon_val / 5.0
    # 25/26 场面随从费用和：观测无随从费用，掩码。
    # 27/28 双方死亡反击数量：观测无，掩码。
    # 29/30/31/32 就绪/压力：观测无冻结/就绪标记，用场面攻击近似，其余掩码。
    dense[31] = own_atk / 5.0
    dense[32] = opp_atk / 5.0
    dense[33] = 1.0 if player_id == 1 else 0.0
    dense[34] = _num(f(self_side, "Armor", "armor")) / 10.0
    dense[35] = _num(f(opp_side, "Armor", "armor")) / 10.0
    dense[36] = _num(f(self_side, "Hp", "hp")) / 10.0
    dense[37] = _num(f(opp_side, "Hp", "hp")) / 10.0
    # 38 任务进度：观测无进度，掩码。
    dense[39] = 1.0 if f(self_side, "Quests", "quests") else 0.0
    dense[40] = 1.0 if f(opp_side, "Quests", "quests") else 0.0
    # 41 未知手牌计数：己方手牌完整，恒 0。

    own_cls = _class_index(f(self_side, "HeroId", "heroClass"))
    opp_cls = _class_index(f(opp_side, "HeroId", "heroClass"))
    if own_cls >= 0:
        dense[42 + own_cls] = 1.0
    if opp_cls >= 0:
        dense[53 + opp_cls] = 1.0

    # rules20 可用部分：64 己方 max mana / 66 己方牌库 / 67 敌方牌库 / 76 己方剩余 mana / 83 敌方奥秘数。
    dense[64] = _norm(_num(f(self_side, "BaseMana", "baseMana") or f(self_side, "Mana", "mana")), 20.0)
    dense[66] = _norm(_num(f(self_side, "DeckCount", "deckCount")), 60.0)
    dense[67] = _norm(_num(f(opp_side, "DeckCount", "deckCount")), 60.0)
    dense[76] = _norm(_num(f(self_side, "Mana", "mana")), 20.0)
    dense[83] = _norm(_num(f(opp_side, "SecretCount", "secretCount")), 5.0)
    # 其余 dense 通道（疲劳/过载/尸体/冻结/免疫/时序历史/aura/进度/职业进度等）观测无，掩码。

    # ---- 词表索引 ----
    def vid(card_id: str | None) -> int:
        return vocab.get(card_id or "", 0)

    # 己方牌库剩余：公开观测只给张数，不给 cardId -> OwnDeck 留空（掩码）。
    deck: list[int] = []
    deck_counts: list[float] = []
    # 敌方已打出：v71 观测流带 played 列表；BenchObserver 只有场上随从（子集）。
    played: list[int] = []
    played_counts: list[float] = []
    played_ids = f(opp_side, "Played", "played") or []
    if isinstance(played_ids, list):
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

    # ---- 合法动作编码 ----
    act_info: list[list[int]] = []
    act_ids: list[list[int]] = []
    act_flags: list[list[float]] = []
    for action in legal:
        a_type = HP_ACTION_TYPE.get(str(action.get("type")), 10)
        src_id = action.get("sourceId") or ""
        tgt_id = action.get("targetId") or ""
        src_idx = token_by_id.get(src_id, -1)
        tgt_idx = token_by_id.get(tgt_id, -1)
        choose_one = action.get("chooseOne")
        choose_one = -1 if choose_one is None else int(choose_one)
        act_info.append([a_type, src_idx, tgt_idx, -1, choose_one])
        act_ids.append([vid(src_id), vid(tgt_id)])
        has_target = bool(action.get("targetId"))
        act_flags.append([
            1.0 if has_target else 0.0,
            0.0,
            0.0,
            0.0,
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
        "own_deck_remaining_ids (only DeckCount available)",
        "deathrattle / battlecry / spell_school / has_parts on tokens",
        "fatigue / overload / corpses / frozen / immune / temporal history / aura / progress dense slots",
        "enemy base mana (BenchObserver), board minion cost sum, ready-attack flags",
        "component groups (modular/assemble/old-god/enchantment/stored-spell/held-minion/creator)",
    ]

    return EncodedRow(row=row, masked_channels=masked, token_refs=token_by_id)


def empty_history() -> dict[str, list[Any]]:
    """空事件历史（公开观测无法重建 HP 事件流；桥接 prototype 阶段置空）。"""
    return {"ev_src": [], "ev_tgt": [], "ev_meta": [], "ev_delta": []}
