"""
v7.7 HP 桥接保真审计：真正同局面 apples-to-apples 重放对账。

口径说明（避免沿用旧的 checkpoint 自身确定性数字）：
  * 旧的 74.58%@118 / 66.33%@300 是 HP checkpoint argmax 对记录采样 ChosenIdx 的
    自身确定性，**不是**桥接编码器保真，本脚本不引用它。
  * 本审计在参考 selfplay 记录的同一个引擎局面上：
      - oracle 行：直接用上游 train_autostone.encode_state 打包（全事实/oracle）；
      - bridge 行：从同一份 oracle State 重建 SoloStone 公开观测，经本仓库
        v73-hearthpilot-encoder.py 编码；
      - 逐字段 diff：Dense128 槽位、token 区序/属性、act_info 指针、act_flags、
        Position/ChooseOne；前向一致性：top1 动作一致率、分数 MAE、排序相关、价值偏差。
  * 观测不可得的通道在 encoder.masked_channels 与本报告 gap_register 中逐条登记，
    不静默置零、不偷换口径。

合规：运行时只按路径引用 third_party 上游 train_autostone.py；编码器为自研代码。
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import sys
from pathlib import Path
from typing import Any, Mapping

import numpy as np

ROOT = Path(__file__).resolve().parents[3]

# 协议 blocked 槽：t0–t4（84–88）对手手牌 age/mulligan 身份，t11（95）DeckInference 后验。
# 这些槽在隐藏信息协议下不可重建，不计入"协议合规可达通道"缺口。
BLOCKED_TEMPORAL_SLOTS = {84, 85, 86, 87, 88, 95}
# 公开动作历史中"打出一张牌"的动作类型（用于 t10 己方出牌计数的最佳努力重建）。
PLAY_CARD_ACTION_TYPES = {0, 6, 7, 8}
EXP = ROOT / "third_party" / "external-ai" / "amazingambundance-HearthPilot" / "exp"
if str(EXP) not in sys.path:
    sys.path.insert(0, str(EXP))

import train_autostone as ta  # noqa: E402

_enc_spec = importlib.util.spec_from_file_location(
    "v73_hearthpilot_encoder", ROOT / "scripts" / "v73-hearthpilot-encoder.py")
enc = importlib.util.module_from_spec(_enc_spec)
sys.modules["v73_hearthpilot_encoder"] = enc
_enc_spec.loader.exec_module(enc)

REV_TYPE = {v: k for k, v in enc.HP_ACTION_TYPE.items()}

# 参考 State.Tokens 区码。
ZONE_OWN_HERO = 1
ZONE_ENEMY_HERO = 2
ZONE_OWN_HAND = 3
ZONE_OWN_BOARD = 4
ZONE_ENEMY_BOARD = 5
ZONE_OWN_EFFECT = 6
ZONE_ENEMY_EFFECT = 7
ZONE_CHOICE = 8


def _a(tok: Mapping[str, Any], i: int) -> float:
    attrs = tok.get("Attrs") or []
    return float(attrs[i]) if i < len(attrs) else 0.0


def hand_card(tok: Mapping[str, Any], pointer: int) -> dict[str, Any]:
    """从 oracle 手牌 token 属性反推公开观测卡字段（逆布局）。

    EntityId 直接沿用 oracle token 的 1-based 指针，供编码器实体身份映射对齐；
    审计重建的桥接 token 与 oracle token 同序，指针对得上即代表真实对齐。
    """
    if _a(tok, 13) > 0.5:
        card_type = "MINION"
    elif _a(tok, 14) > 0.5:
        card_type = "SPELL"
    elif _a(tok, 15) > 0.5:
        card_type = "WEAPON"
    elif _a(tok, 16) > 0.5:
        card_type = "LOCATION"
    elif _a(tok, 17) > 0.5:
        card_type = "HERO"
    else:
        card_type = ""
    return {
        "CardId": tok["CardId"],
        "Cost": _a(tok, 0) * 10,
        "Atk": _a(tok, 10) * 10,
        "Health": _a(tok, 11) * 10,
        "Durability": _a(tok, 12) * 5,
        "Type": card_type,
        "Taunt": bool(round(_a(tok, 18))),
        "DivineShield": bool(round(_a(tok, 19))),
        "Rush": bool(round(_a(tok, 20))),
        "Charge": bool(round(_a(tok, 21))),
        "Lifesteal": bool(round(_a(tok, 22))),
        "Poisonous": bool(round(_a(tok, 23))),
        "Reborn": bool(round(_a(tok, 24))),
        "Windfury": bool(round(_a(tok, 25))),
        "Deathrattle": bool(round(_a(tok, 26))),
        "BattleCry": bool(round(_a(tok, 27))),
        "Tradeable": bool(round(_a(tok, 28))),
        "SpellPower": _a(tok, 29) * 5,
        "OldGod": bool(round(_a(tok, 30))),
        "HasParts": bool(round(_a(tok, 31))),
        "SpellSchool": _a(tok, 33),
        "Race": _a(tok, 34),
        "PoweredUp": bool(round(_a(tok, 35))),
        "EntityId": pointer,
    }


def board_card(tok: Mapping[str, Any], pointer: int) -> dict[str, Any]:
    """从 oracle 场面 token 属性反推公开观测卡字段（逆布局）。"""
    return {
        "Id": tok["CardId"],
        "Atk": _a(tok, 0) * 10,
        "Hp": _a(tok, 1) * 10,
        "Taunt": bool(round(_a(tok, 2))),
        "DivineShield": bool(round(_a(tok, 3))),
        "Frozen": bool(round(_a(tok, 4))),
        "Deathrattle": bool(round(_a(tok, 5))),
        "IsLoc": bool(round(_a(tok, 6))),
        "Lifesteal": bool(round(_a(tok, 7))),
        "Poisonous": bool(round(_a(tok, 8))),
        "Reborn": bool(round(_a(tok, 9))),
        "Windfury": bool(round(_a(tok, 10))),
        "Stealth": bool(round(_a(tok, 11))),
        "DeathVal": _a(tok, 12),
        "EffectThreat": _a(tok, 13),
        "MaxHp": _a(tok, 15) * 10,
        "CanAttack": bool(round(_a(tok, 16))),
        "Dormant": bool(round(_a(tok, 17))),
        "Silenced": bool(round(_a(tok, 18))),
        "Immune": bool(round(_a(tok, 19))),
        "Cost": _a(tok, 20) * 10,
        "CantAttack": bool(round(_a(tok, 21))),
        "CantAttackHeroes": bool(round(_a(tok, 22))),
        "RushOnly": bool(round(_a(tok, 23))),
        "Attacks": _a(tok, 24) * 4,
        "Untouchable": bool(round(_a(tok, 25))),
        "Doomed": bool(round(_a(tok, 26))),
        "SpellPower": _a(tok, 27) * 5,
        "AntiSpellTarget": bool(round(_a(tok, 29))),
        "Charge": bool(round(_a(tok, 30))),
        "Rush": bool(round(_a(tok, 31))),
        "OldGod": bool(round(_a(tok, 32))),
        "Remaining": _a(tok, 33) * 4,
        "CanActivate": bool(round(_a(tok, 34))),
        "BlocksAttack": bool(round(_a(tok, 35))),
        "Bodies": _a(tok, 36) * 4,
        "AtkHp": _a(tok, 37) * 20,
        "Cards": _a(tok, 38) * 4,
        "Other": _a(tok, 39) * 5,
        "HasAttachedEffects": bool(round(_a(tok, 40))),
        "ScriptData1": _a(tok, 41),
        "ScriptData2": _a(tok, 42),
        "Race": _a(tok, 43),
        "EntityId": pointer,
    }


_EFFECT_KIND_SLOTS = (0, 1, 2, 3, 5, 6, 7)


def _effect_atoms(tokens: list[dict[str, Any]], zone: int) -> list[dict[str, Any]]:
    # 上游 Emit：Val1=attrs[8]，Val2=attrs[9]，Val3=attrs[10]，Kind 标志落 attrs[Kind]；
    # attrs[11]=光环，attrs[12]=衍生任务，attrs[13]=存储法术，attrs[14]=技能可用/双攻武器。
    out = []
    for i, tok in enumerate(tokens, 1):
        if tok["Zone"] != zone:
            continue
        kind = next((s for s in _EFFECT_KIND_SLOTS if _a(tok, s) > 1e-6), -1)
        out.append({
            "Id": tok["CardId"], "Kind": kind,
            "Val1": _a(tok, 8), "Val2": _a(tok, 9), "Val3": _a(tok, 10),
            "FlagAura": _a(tok, 11) > 0.5,
            "FlagGeneratedQuest": _a(tok, 12) > 0.5,
            "FlagStoredSpell": _a(tok, 13) > 0.5,
            "FlagPowerReady": _a(tok, 14) > 0.5,
            "EntityId": i,
            "Pointer": i,
        })
    return out


def reconstruct_obs(step: Mapping[str, Any], own_played: list[str] | None = None) -> dict[str, Any]:
    """从 oracle State 重建桥接观测（Self/Opponent 两种 schema 归一化到 CamelCase）。"""
    state = step["State"]
    tokens = state.get("Tokens") or []
    dense = state.get("Dense128") or [0.0] * 128

    def hero(zone: int) -> tuple[dict[str, Any], int]:
        for i, tok in enumerate(tokens, 1):
            if tok["Zone"] == zone:
                return tok, i
        return {"CardId": "", "Attrs": [0.0] * 44}, -1

    own_hero, own_hero_ptr = hero(ZONE_OWN_HERO)
    opp_hero, opp_hero_ptr = hero(ZONE_ENEMY_HERO)

    def facts(h: Mapping[str, Any], dense_own: bool, hero_ptr: int) -> dict[str, Any]:  # noqa: ARG001
        effect_zone = ZONE_OWN_EFFECT if dense_own else ZONE_ENEMY_EFFECT
        atoms = _effect_atoms(tokens, effect_zone)
        if dense_own:
            hp, armor = dense[36] * 10, dense[34] * 10
            base_mana, deck, hand, fatigue, corpses, secret = dense[19] * 5, dense[21] * 10, dense[16], dense[68] * 10, dense[74] * 10, dense[83] * 5
            owe, lock, mana, hero_atk, frozen, immune = dense[70] * 5, dense[71] * 5, dense[76] * 10, dense[77] * 5, dense[79], dense[81]
            spell_pw, cards_played, spells_cast, schools, dr_summons, died, rewards, portal = (
                dense[101] * 5, dense[100] * 5, dense[116] * 10, dense[118] * 7,
                dense[114] * 10, dense[120] * 15, dense[122] * 3, bool(dense[124]))
            cthun, herald, imbue = dense[108] * 4, dense[110] * 4, dense[112] * 5
            coin, jade = dense[96], dense[97]
            max_mana = dense[64] * 10
        else:
            hp, armor = dense[37] * 10, dense[35] * 10
            base_mana, deck, hand, fatigue, corpses, secret = dense[20] * 5, dense[22] * 10, dense[17], dense[69] * 10, dense[75] * 10, dense[83] * 5
            owe, lock, mana, hero_atk, frozen, immune = dense[72] * 5, dense[73] * 5, 0.0, dense[78] * 5, dense[80], dense[82]
            spell_pw, cards_played, spells_cast, schools, dr_summons, died, rewards, portal = (
                dense[102] * 5, 0.0, dense[117] * 10, dense[119] * 7,
                dense[115] * 10, dense[121] * 15, dense[123] * 3, bool(dense[125]))
            cthun, herald, imbue = dense[109] * 4, dense[111] * 4, dense[113] * 5
            coin, jade = dense[98], dense[99]
            max_mana = dense[65] * 10
        return {
            "HeroId": h.get("CardId", ""),
            "HeroEntityId": hero_ptr,
            "HeroClassCode": round(_a(h, 27) * 14),
            "Hp": hp, "Armor": armor,
            "HeroBaseHealth": _a(h, 2) * 10,
            "HeroAttack": _a(h, 3) * 10,
            "HeroFrozen": bool(round(frozen)), "HeroImmune": bool(round(immune)),
            "HeroCanAttack": bool(round(_a(h, 6))),
            # 效果原子全部经显式 Effects 透传，避免与派生英雄技能/武器原子重复。
            "Weapon": None,
            "HeroPower": None,
            "Mana": mana, "BaseMana": base_mana, "MaxMana": max_mana,
            "DeckCount": deck, "HandCount": hand,
            "Fatigue": fatigue, "Corpses": corpses, "SecretCount": secret,
            "OverloadOwed": owe, "OverloadLocked": lock,
            "CurrentSpellPower": spell_pw, "NumCardsPlayedThisTurn": cards_played,
            "SpellsCast": spells_cast, "Schools": schools, "DrSummons": dr_summons,
            "NumMinionsDiedThisGame": died, "PendingRewardsCount": rewards, "HeroPortal": portal,
            "CthunPop": cthun, "Herald": herald, "Imbue": imbue,
            "CoinReplacement": coin, "JadeGolem": jade,
            "Effects": atoms,
            "Hand": [hand_card(t, i) for i, t in enumerate(tokens, 1) if t["Zone"] == ZONE_OWN_HAND] if dense_own else [],
            "Board": [board_card(t, i) for i, t in enumerate(tokens, 1) if t["Zone"] == (ZONE_OWN_BOARD if dense_own else ZONE_ENEMY_BOARD)],
            "Choice": [hand_card(t, i) for i, t in enumerate(tokens, 1) if t["Zone"] == ZONE_CHOICE] if dense_own else [],
            # pending 标志与上游 controller.Choice!=null 对齐：合法动作里存在 CHOOSE(type 4) 即待选择；
            # 选择选项实体若为未知身份则不发 zone-8 token，但 pending 位本身属公开观测。
            "ChoicePending": bool(any(a.get("ActionType") == 4 for a in step.get("Actions", []))) if dense_own else False,
            "Locations": [],
            "Quests": [],
            "Deck": [d.get("Id") for d in state.get("OwnDeck", [])] if dense_own else [],
            # 对手已打出序列来自引擎记录 OppPlayed；己方出牌序列按公开动作历史最佳努力累积，
            # 记录未持久化 OwnPlayed 时 t10 为已知重建限制。
            "Played": list(own_played or []) if dense_own else [d.get("Id") for d in state.get("OppPlayed", [])],
        }

    own = facts(own_hero, True, own_hero_ptr)
    opp = facts(opp_hero, False, opp_hero_ptr)
    return {"Self": own, "Opponent": opp}


def _prev_snapshot(step: Mapping[str, Any], obs: Mapping[str, Any]) -> dict[str, float]:
    """抽取 t5–t8 所需的血量/场面攻击快照（不含对手手牌身份）。

    血量优先取 step 顶层 OwnHp/OppHp（引擎直出，含护甲）；场面攻击由公开观测 Board 求和。
    """
    own = obs["Self"]
    opp = obs["Opponent"]

    def _atk(side: Mapping[str, Any]) -> float:
        return sum(float(m.get("Atk", m.get("atk")) or 0) for m in (side.get("Board") or []))

    own_hp = float(step.get("OwnHp", own.get("Hp", 0) or 0) or 0)
    opp_hp = float(step.get("OppHp", opp.get("Hp", 0) or 0) or 0)
    return {
        "own_hp": own_hp,
        "opp_hp": opp_hp,
        "own_atk": _atk(own),
        "opp_atk": _atk(opp),
    }


def reconstruct_legal(step: Mapping[str, Any]) -> list[dict[str, Any]]:
    tokens = (step["State"].get("Tokens") or [])
    legal: list[dict[str, Any]] = []
    for a in step.get("Actions", []):
        src, tgt = int(a.get("SourceTokenIdx", -1)), int(a.get("TargetTokenIdx", -1))
        src_zone = tokens[src - 1]["Zone"] if src > 0 else None
        tgt_zone = tokens[tgt - 1]["Zone"] if tgt > 0 else None
        legal.append({
            "type": REV_TYPE.get(int(a["ActionType"]), "END_TURN"),
            "sourceId": a.get("SourceCardId") or "",
            "sourceEntityId": src,
            "sourceZone": src_zone,
            "sourceSlot": tokens[src - 1]["Slot"] if src > 0 else None,
            "targetId": a.get("TargetCardId") or "",
            "targetEntityId": tgt,
            "targetZone": tgt_zone,
            "targetSlot": tokens[tgt - 1]["Slot"] if tgt > 0 else None,
            "HasTarget": bool(a.get("HasTarget")),
            "TargetIsOwnHero": bool(a.get("TargetIsOwnHero")),
            "TargetIsEnemyHero": bool(a.get("TargetIsEnemyHero")),
            "IsMinionPlayWithBoard": bool(a.get("IsMinionPlayWithBoard")),
            "Position": a.get("Position", -1),
            "ChooseOne": a.get("ChooseOne", -1),
        })
    return legal


def _rank_corr(x: np.ndarray, y: np.ndarray) -> float:
    if len(x) < 2 or np.std(x) == 0 or np.std(y) == 0:
        return float("nan")
    rx = np.argsort(np.argsort(x))
    ry = np.argsort(np.argsort(y))
    return float(np.corrcoef(rx, ry)[0, 1])


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--fixture", default=str(ROOT / ".tmp" / "hp-out" / "selfplay-smoke.jsonl"))
    ap.add_argument("--checkpoint", default=str(ROOT / ".tmp" / "hp-checkpoints" / "hearthpilot-r12-eotv3-18k.pt"))
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--out", default=str(ROOT / "training" / "v74" / "hp" / "fidelity_audit_v77.json"))
    args = ap.parse_args()

    import torch
    torch.set_num_threads(4)
    model, vocab = ta.load_checkpoint(args.checkpoint, "cpu")
    model.eval()
    cfg = model.config
    global_ids, eot_ids = ta.eot_mask_tag_ids(vocab, cfg)

    steps = 0
    steps_with_actions = 0
    top1_agree = 0
    score_mae_sum = 0.0
    rank_corr_sum = 0.0
    rank_corr_n = 0
    value_bias_sum = 0.0

    dense_mae_sum = 0.0
    dense_slot_diff = np.zeros(128)
    dense_bridge_zero_slot = np.zeros(128)
    dense_oracle_zero_slot = np.zeros(128)
    dense_nz_mismatch_bridge_zero = 0
    dense_nz_mismatch_oracle_zero = 0
    dense_sentinel_cells = 0
    dense_sentinel_slots = np.zeros(128)
    dense_gap_region = {"0-63 FillDense64": 0, "64-83 LiveGlobalRules20": 0,
                         "84-95 temporal history": 0, "96-127 aura/progress/class": 0}
    token_count_match = 0
    token_attr_mae_sum = 0.0
    token_pairs = 0
    unmatched_oracle_tokens = 0
    unmatched_bridge_tokens = 0

    act_type_agree = 0
    act_src_agree = 0
    act_tgt_agree = 0
    act_src_ent_agree = 0
    act_tgt_ent_agree = 0
    act_flag_agree = [0, 0, 0, 0]
    act_pos_agree = 0
    act_choose_agree = 0
    act_total = 0
    tgt_mismatch_detail: list[dict[str, Any]] = []
    # t5–t8 快照按"己方回合边界"维护：prev = 上一己方回合结束时的血量/场面攻击，
    # 不是相邻 intra-turn 步的快照；首轮无 prev 置 0。
    snap_last_turn: dict[int, int] = {}
    snap_prev: dict[int, dict[str, float]] = {}
    snap_cur: dict[int, dict[str, float]] = {}
    # 己方出牌公开动作历史（按 seat 累积），供 t10 最佳努力重建。
    own_played_by_seat: dict[int, list[str]] = {}
    # 协议合规可达通道天花板统计。
    ceil_steps = 0
    ceil_reachable_clean = 0
    ceil_agree_clean = 0

    with open(args.fixture, encoding="utf-8") as fh:
        for line in fh:
            if not line.strip():
                continue
            rec = json.loads(line)
            for step in rec.get("Steps", []):
                state = step.get("State")
                if not state or not state.get("Tokens"):
                    continue
                steps += 1
                if args.limit and steps > args.limit:
                    break

                # Oracle 行（全事实打包 + EOT 掩码，与训练/桥接口径一致）。
                oracle = ta.encode_state(step, vocab, actions=True, config=cfg)
                oracle = ta.strip_global_dead_tags_row(oracle, global_ids, version=cfg.eot_mask_version)
                if cfg.mask_eot_dead_features:
                    oracle = ta.mask_eot_dead_features_row(oracle, version=cfg.eot_mask_version,
                                                            strip_ids=eot_ids, global_strip_ids=global_ids)

                # 累积当前 seat 的公开出牌动作历史（t10 最佳努力重建）。
                seat = int(step.get("Seat", state.get("Seat", 1)))
                own_list = own_played_by_seat.setdefault(seat, [])
                for act in step.get("Actions", []):
                    if act.get("ActionType") in PLAY_CARD_ACTION_TYPES and act.get("SourceCardId"):
                        own_list.append(act["SourceCardId"])
                # Bridge 行（从同一 oracle State 重建公开观测后编码）。
                # 与 oracle 行走完全相同的 strip / EOT 掩码，保证 apples-to-apples。
                obs = reconstruct_obs(step, own_played=own_list)
                legal = reconstruct_legal(step)
                turn = int(state.get("Turn", 0))
                if turn > snap_last_turn.get(seat, 0):
                    # 进入己方新回合：上一回合结束快照成为 prev。
                    snap_prev[seat] = snap_cur.get(seat)
                    snap_last_turn[seat] = turn
                prev_snap = snap_prev.get(seat)
                encoded = enc.encode_observation(obs, legal, vocab,
                                                 turn=turn,
                                                 player_id=seat,
                                                 prev_snapshot=prev_snap)
                bridge = encoded.row
                snap_cur[seat] = _prev_snapshot(step, obs)
                bridge = ta.strip_global_dead_tags_row(bridge, global_ids, version=cfg.eot_mask_version)
                if cfg.mask_eot_dead_features:
                    bridge = ta.mask_eot_dead_features_row(bridge, version=cfg.eot_mask_version,
                                                            strip_ids=eot_ids, global_strip_ids=global_ids)

                n_act = len(oracle["act_info"])
                if n_act:
                    steps_with_actions += 1

                # ── Dense 逐槽位 diff ──
                # 参考侧偶发 sentinel/未定义打包值（|v|>100，正常缩放值 ≤~30）按缺失通道
                # 处理：不计入 MAE 与缺口统计，单独登记，避免污染保真数字。
                od = np.asarray(oracle["dense"], dtype=np.float64)
                bd = np.asarray(bridge["dense"], dtype=np.float64)
                step_reachable_zero = False
                step_blocked_zero = False
                sentinel = np.abs(od) > 100.0
                dense_sentinel_cells += int(sentinel.sum())
                dense_sentinel_slots += sentinel.astype(float)
                valid = ~sentinel
                if valid.any():
                    dense_mae_sum += float(np.mean(np.abs((od - bd)[valid])))
                dense_slot_diff += np.where(valid, np.abs(od - bd), 0.0)
                for i in range(128):
                    if sentinel[i]:
                        continue
                    if abs(od[i]) > 1e-6 and abs(bd[i]) <= 1e-6:
                        dense_bridge_zero_slot[i] += 1
                        dense_nz_mismatch_bridge_zero += 1
                        if i in BLOCKED_TEMPORAL_SLOTS:
                            step_blocked_zero = True
                        else:
                            step_reachable_zero = True
                        if i <= 63:
                            dense_gap_region["0-63 FillDense64"] += 1
                        elif i <= 83:
                            dense_gap_region["64-83 LiveGlobalRules20"] += 1
                        elif i <= 95:
                            dense_gap_region["84-95 temporal history"] += 1
                        else:
                            dense_gap_region["96-127 aura/progress/class"] += 1
                    elif abs(od[i]) <= 1e-6 and abs(bd[i]) > 1e-6:
                        dense_oracle_zero_slot[i] += 1
                        dense_nz_mismatch_oracle_zero += 1

                # ── Token 逐区逐属性 diff（按区内槽位顺序对齐，不依赖记录里的 slot 字段） ──
                def _by_zone(tokens_):
                    groups: dict[int, list[tuple[int, int, list[float]]]] = {}
                    for z, s, c, a in tokens_:
                        groups.setdefault(int(z), []).append((int(s), int(c), list(a)))
                    for v in groups.values():
                        v.sort(key=lambda x: x[0])
                    return groups

                o_toks = list(zip(oracle["tok_zone"], oracle["tok_slot"], oracle["tok_ids"], oracle["tok_attrs"]))
                b_toks = list(zip(bridge["tok_zone"], bridge["tok_slot"], bridge["tok_ids"], bridge["tok_attrs"]))
                if len(o_toks) == len(b_toks):
                    token_count_match += 1
                ob, bm = _by_zone(o_toks), _by_zone(b_toks)
                for zone in sorted(set(ob) | set(bm)):
                    o_list, b_list = ob.get(zone, []), bm.get(zone, [])
                    for (os_, oc, oa), (bs_, bc, ba) in zip(o_list, b_list):
                        token_pairs += 1
                        token_attr_mae_sum += float(np.mean(np.abs(np.asarray(oa, dtype=np.float64) -
                                                                   np.asarray(ba, dtype=np.float64))))
                    unmatched_oracle_tokens += max(0, len(o_list) - len(b_list))
                    unmatched_bridge_tokens += max(0, len(b_list) - len(o_list))

                # ── 动作字段 diff ──
                # 桥接 token 序列可能因 zone6/7 原子覆盖缺口而短于 oracle，1-based 指针
                # 下标会平移；因此同时记录「原始指针对齐」与「实体身份对齐」两种口径。
                rev = {ptr: ent for ent, ptr in encoded.token_refs.items()}
                pre = encoded.row["act_info"]
                for i in range(n_act):
                    o_info = oracle["act_info"][i]
                    b_info = bridge["act_info"][i] if i < len(bridge["act_info"]) else [-1, -1, -1, -1, -1]
                    b_pre = pre[i] if i < len(pre) else [-1, -1, -1, -1, -1]
                    act_total += 1
                    if o_info[0] == b_info[0]:
                        act_type_agree += 1
                    if o_info[1] == b_info[1]:
                        act_src_agree += 1
                    if o_info[2] == b_info[2]:
                        act_tgt_agree += 1
                    o_src_ent = legal[i].get("sourceEntityId")
                    o_tgt_ent = legal[i].get("targetEntityId")
                    if o_src_ent in (None, -1):
                        o_src_ent = None
                    if o_tgt_ent in (None, -1):
                        o_tgt_ent = None
                    b_src_ent = rev.get(b_pre[1])
                    b_tgt_ent = rev.get(b_pre[2])
                    if o_src_ent is None or o_src_ent == b_src_ent:
                        act_src_ent_agree += 1
                    if o_tgt_ent is None or o_tgt_ent == b_tgt_ent:
                        act_tgt_ent_agree += 1
                    elif o_tgt_ent != b_tgt_ent:
                        tgt_mismatch_detail.append({
                            "type": legal[i]["type"],
                            "oracleTargetPtr": o_tgt_ent,
                            "bridgeTargetPtr": b_pre[2],
                            "bridgeResolvedEntity": b_tgt_ent,
                            "targetZone": legal[i].get("targetZone"),
                            "targetCard": legal[i].get("targetId"),
                        })
                    for f_i in range(4):
                        if round(float(oracle["act_flags"][i][f_i])) == round(float(bridge["act_flags"][i][f_i])):
                            act_flag_agree[f_i] += 1
                    if o_info[3] == b_info[3]:
                        act_pos_agree += 1
                    if o_info[4] == b_info[4]:
                        act_choose_agree += 1

                # ── 前向一致性 ──
                def _forward(row: dict[str, Any]) -> tuple[np.ndarray, float]:
                    batch = ta.pack_states([row], "cpu", config=cfg)
                    batch.update(ta.pack_history([enc.empty_history()], "cpu"))
                    with torch.no_grad():
                        out = model(batch)
                    scores = out["policy_logits"].reshape(-1, out["policy_logits"].shape[-1])[0]
                    return scores[:n_act].cpu().numpy(), float(out["value_logit"].reshape(-1)[0])

                if n_act:
                    o_scores, o_value = _forward(oracle)
                    b_scores, b_value = _forward(bridge)
                    score_mae_sum += float(np.mean(np.abs(o_scores - b_scores)))
                    rc = _rank_corr(o_scores, b_scores)
                    if not np.isnan(rc):
                        rank_corr_sum += rc
                        rank_corr_n += 1
                    value_bias_sum += float(b_value - o_value)
                    agree = int(np.argmax(o_scores)) == int(np.argmax(b_scores))
                    if agree:
                        top1_agree += 1

                    # 协议合规可达通道：排除 blocked 槽后，其余 dense 通道 + 已 100% 对齐的
                    # token/动作通道。可达通道无未解释 bridge-zero 的决策步记为 reachable_clean。
                    ceil_steps += 1
                    if not step_reachable_zero:
                        ceil_reachable_clean += 1
                        if agree:
                            ceil_agree_clean += 1

    def pct(n: int, d: int) -> float:
        return round(100.0 * n / d, 2) if d else float("nan")

    dense_slot_top = sorted(((float(dense_slot_diff[i]), i) for i in range(128)), reverse=True)[:15]
    gap_slot_top = sorted(
        ((int(dense_bridge_zero_slot[i]), float(dense_slot_diff[i]), i) for i in range(128)
         if dense_bridge_zero_slot[i] > 0), reverse=True)[:25]

    report = {
        "fixture": str(args.fixture),
        "checkpoint": str(args.checkpoint),
        "steps": steps,
        "steps_with_actions": steps_with_actions,
        "metrics": {
            "replay_top1_agreement_pct": pct(top1_agree, steps_with_actions),
            "score_mae": round(score_mae_sum / max(1, steps_with_actions), 5),
            "rank_correlation_mean": round(rank_corr_sum / max(1, rank_corr_n), 5),
            "value_bias_mean": round(value_bias_sum / max(1, steps_with_actions), 5),
            "dense_mae": round(dense_mae_sum / max(1, steps), 5),
            "dense_slot_diff_top": [{"slot": i, "meanAbsDiff": round(d, 5)} for d, i in dense_slot_top],
            "dense_nz_mismatch_bridge_zero": dense_nz_mismatch_bridge_zero,
            "dense_nz_mismatch_oracle_zero": dense_nz_mismatch_oracle_zero,
            "dense_gap_slot_top": [{"slot": i, "bridge_zero": n, "meanAbsDiff": round(d, 5)}
                                   for n, d, i in gap_slot_top],
            "dense_sentinel_cells": dense_sentinel_cells,
            "dense_gap_by_region": dense_gap_region,
            "token_count_match_pct": pct(token_count_match, steps),
            "token_attr_mae": round(token_attr_mae_sum / max(1, token_pairs), 5),
            "unmatched_oracle_tokens": unmatched_oracle_tokens,
            "unmatched_bridge_tokens": unmatched_bridge_tokens,
        },
        "action_space": {
            "actions_total": act_total,
            "type_agreement_pct": pct(act_type_agree, act_total),
            "source_ptr_agreement_pct": pct(act_src_agree, act_total),
            "target_ptr_agreement_pct": pct(act_tgt_agree, act_total),
            "source_entity_agreement_pct": pct(act_src_ent_agree, act_total),
            "target_entity_agreement_pct": pct(act_tgt_ent_agree, act_total),
            "flag_agreement_pct": {
                "HasTarget": pct(act_flag_agree[0], act_total),
                "TargetIsOwnHero": pct(act_flag_agree[1], act_total),
                "TargetIsEnemyHero": pct(act_flag_agree[2], act_total),
                "IsMinionPlayWithBoard": pct(act_flag_agree[3], act_total),
            },
            "position_agreement_pct": pct(act_pos_agree, act_total),
            "choose_one_agreement_pct": pct(act_choose_agree, act_total),
            "target_mismatch_detail": tgt_mismatch_detail,
        },
        "masked_channels": encoded.masked_channels,
        "ceiling": {
            "blocked_slots": sorted(BLOCKED_TEMPORAL_SLOTS),
            "blocked_reason": "t0–t4 对手手牌 age/mulligan 身份、t11 DeckInference 后验，隐藏信息协议下不可重建。",
            "steps": ceil_steps,
            "reachable_clean_steps": ceil_reachable_clean,
            "reachable_dirty_steps": ceil_steps - ceil_reachable_clean,
            "agree_on_reachable_clean": ceil_agree_clean,
            # 可达通道口径天花板：可达通道已对齐的决策步中 top1 一致数 / 全部决策步。
            "reachable_ceiling_pct": pct(ceil_agree_clean, ceil_steps),
            # 条件一致率：仅在可达通道已对齐的步里，top1 一致占比。
            "clean_conditional_agree_pct": pct(ceil_agree_clean, ceil_reachable_clean),
        },
    }

    # 保真分级（对照 docs/v74-hp-fidelity-sa.md）。
    # 动作对齐以实体身份为准（原始 1-based 指针会因 token 覆盖缺口平移，单列上报）。
    replay = report["metrics"]["replay_top1_agreement_pct"]
    act = report["action_space"]
    gap = report["metrics"]["dense_gap_by_region"]
    action_aligned = (act["type_agreement_pct"] >= 100.0 and act["source_entity_agreement_pct"] >= 100.0
                      and act["target_entity_agreement_pct"] >= 100.0)
    # 事实层是否存在未登记的静默置零：FillDense64 / LiveGlobalRules / 96–127 通道不得有缺口；
    # 84–95 为回合内事件历史，公开快照不可重建，已在 masked_channels 登记。
    unexplained_zero = (gap["0-63 FillDense64"] + gap["64-83 LiveGlobalRules20"]
                        + gap["96-127 aura/progress/class"])
    token_reconciled = (report["metrics"]["unmatched_oracle_tokens"] == 0
                        and report["metrics"]["unmatched_bridge_tokens"] == 0)
    if replay >= 95.0 and action_aligned and unexplained_zero == 0 and token_reconciled:
        grade = "S"
    elif replay >= 90.0 and action_aligned and unexplained_zero == 0:
        grade = "A"
    else:
        grade = "B"
    report["fidelity_grade"] = grade
    report["grading_notes"] = {
        "action_aligned": action_aligned,
        "unexplained_dense_zero": unexplained_zero,
        "token_set_reconciled": token_reconciled,
        "registered_temporal_gap_84_95": gap["84-95 temporal history"],
    }

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
