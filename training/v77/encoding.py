"""KAMIDAI v7.7 · v2 状态/动作编码（0 泄漏）。

公开观测边界（模型输入只允许这些）：
  · obs.self ：己方英雄职业/血量/护甲/法力/疲劳/手牌数/牌库数/奥秘数/已打出，
                己方场面随从（id/攻/血/旗帜），己方手牌（id/费/类型/攻/血）。
  · obs.opponent：公开场面（id/攻/血/旗帜）、已打出历史 id、手牌数/牌库数/奥秘数、
                英雄血量/护甲/法力。**对手手牌内容不可见**，只给张数。

禁止进入模型输入（truth，仅离线监督标签，编码阶段一律不读取）：
  · truth.opponentDeck / opponentHand / opponentDeckRemaining / opponentPlayed
  · obs.opponent.hand（公开观测里本就不存在；若出现也不得编码）

编码产物形状（每行一个决策）：
  global        [G] float32  全局状态标量（见 GLOBAL_FEATS）
  self_class    [] int64      己方职业类别索引（CLASSES）
  foe_class     [] int64      对手公开职业类别索引
  sb_cid/feat/mask  [SB,1]/[SB,10]/[SB]   己方场面（cid, 攻, 血, 8 旗帜）
  fb_cid/feat/mask  [FB,1]/[FB,10]/[FB]   对手公开场面
  h_cid/feat/mask   [SH,1]/[SH,4]/[SH]    己方手牌（cid, 费, 类型, 攻, 血）
  sp_cid/mask       [SP,1]/[SP]            己方已打出
  fp_cid/mask       [FP,1]/[FP]            对手公开已打出
  act_type/src/tgt/src_side/tgt_side/mask [A,1]/[A,1]/[A,1]/[A,1]/[A,1]/[A]
  act_idx       [] int64      被选动作在合法动作列表中的下标
  value         [] float32    胜负标签（actor 视角）
  foe_deck      [] int64      对手职业后验监督目标（类别索引，不含完整牌表）
  bag_idx       [BAG_CAP] int64  公开可见卡牌稀疏索引（手牌+双方场面+已打出），padding 0
  bag_len       [] int64      bag_idx 有效条数
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
V75_NET = ROOT / "training" / "v75" / "net"

# ---- 序列容量上限（与 v75 口径对齐，留出余量） ----
SB, FB, SH, SP, FP, MAX_ACT = 14, 14, 12, 24, 24, 64
BAG_CAP = 64  # 公开可见卡牌多标签的稀疏索引上限（与 v75 bagIdx 口径一致）

# 己方 9 + 对手公开 5 + 回合/视角 2 + 双方武器攻/耐 4 = 20
GLOBAL_FEATS: List[str] = [
    "self_hp", "self_armor", "self_mana", "self_baseMana", "self_fatigue",
    "self_handCount", "self_deckCount", "self_secretCount", "self_secretsFired",
    "foe_hp", "foe_armor", "foe_handCount", "foe_deckCount", "foe_secretCount",
    "turn", "side",
    "self_wAtk", "self_wDur", "foe_wAtk", "foe_wDur",
]
G = len(GLOBAL_FEATS)

# v7.8 动作类型：在 v75 词表基础上补入「启动地标」ACTIVATE_LOCATION（引擎 location 动作）。
# v75/net/vocab.json 只读不改；此处本地扩充，load_vocab 覆盖 actionTypes。
_BASE_ACTION_TYPES = ["END_TURN", "HERO_POWER", "MINION_ATTACK", "HERO_ATTACK",
                      "PLAY_CARD", "CHOOSE", "TRADE_CARD", "ACTIVATE_OLD_GOD", "OTHER"]
ACTION_TYPES = _BASE_ACTION_TYPES + ["ACTIVATE_LOCATION"]

FLAG_KEYS = ["frozen", "taunt", "charge", "rush",
             "divineShield", "lifesteal", "windfury", "stealth"]

# 源侧别编码
SIDE_NONE, SIDE_HAND, SIDE_BOARD, SIDE_HERO = 0, 1, 2, 3
# 目标侧别编码
TGT_NONE, TGT_SELF, TGT_FOE, TGT_HERO = 0, 1, 2, 3

# truth 中禁止被编码读取的字段（审计用）
FORBIDDEN_TRUTH_FIELDS = [
    "opponentDeck", "opponentHand", "opponentDeckRemaining", "opponentPlayed",
]
FORBIDDEN_OPP_FIELDS = ["hand"]  # 对手手牌内容：公开观测不得出现


def load_vocab() -> Dict:
    """复用 v75 词表快照（只读，不修改 v75 任何产物）；本地扩充动作类型。"""
    v = json.loads((V75_NET / "vocab.json").read_text(encoding="utf-8"))
    at = list(v.get("actionTypes") or _BASE_ACTION_TYPES)
    for t in ACTION_TYPES:
        if t not in at:
            at.append(t)
    v["actionTypes"] = at
    return v


# 职业别名：archetype 后缀（mage-frost / paladin-control / priest-combo / warrior-control）
# 归一到 13 职业；部署 heroId 小写（mage / warrior / ...）同样在此归一。
_CLASS_ALIASES: Dict[str, str] = {
    "MAGE": "MAGE", "PALADIN": "PALADIN", "PRIEST": "PRIEST", "ROGUE": "ROGUE",
    "WARRIOR": "WARRIOR", "DRUID": "DRUID", "HUNTER": "HUNTER", "SHAMAN": "SHAMAN",
    "WARLOCK": "WARLOCK", "DEMONHUNTER": "DEMONHUNTER", "DEATHKNIGHT": "DEATHKNIGHT",
    "NEUTRAL": "NEUTRAL",
}
# 衍生物后缀：CS2_101T / TSC_937T3 / BE_013t5 等，去除尾部 t + 数字后回退到基础卡。
_DERIV_RE = re.compile(r"[Tt]\d*$")

_LOWER_MAP_CACHE: Dict[int, Dict[str, int]] = {}


def _lower_map(id_to_idx: Dict[str, int]) -> Dict[str, int]:
    key = id(id_to_idx)
    m = _LOWER_MAP_CACHE.get(key)
    if m is None:
        m = {k.lower(): v for k, v in id_to_idx.items()}
        _LOWER_MAP_CACHE[key] = m
    return m


def _lookup(cid: Optional[str], id_to_idx: Dict[str, int]) -> int:
    if cid is None or cid == "":
        return 0  # PAD
    if cid == "HERO" or cid.startswith("HERO_"):
        return 2  # HERO
    if str(cid).lower() == "coin":
        return 3  # COIN
    key = str(cid)
    if key in id_to_idx:
        return id_to_idx[key]
    lm = _lower_map(id_to_idx)
    low = key.lower()
    if low in lm:
        return lm[low]
    # 衍生物后缀回退：TSC_937T3 → TSC_937；CS2_101T → CS2_101t（大小写已在上面命中则先返回）
    base = _DERIV_RE.sub("", key)
    if base in id_to_idx:
        return id_to_idx[base]
    if base.lower() in lm:
        return lm[base.lower()]
    return 1  # OOV


_CLASS_MAP_CACHE: Dict[int, Dict[str, int]] = {}


def _class_idx(cls: Optional[str], classes: List[str]) -> int:
    if not cls:
        return len(classes) - 1  # OTHER
    raw = str(cls).strip().upper()
    key = id(classes)
    m = _CLASS_MAP_CACHE.get(key)
    if m is None:
        m = {c.upper(): i for i, c in enumerate(classes)}
        _CLASS_MAP_CACHE[key] = m
    if raw in _CLASS_ALIASES:
        canon = _CLASS_ALIASES[raw]
        if canon in m:
            return m[canon]
    # archetype 后缀（PALADIN-CONTROL → PALADIN）
    base = raw.split("-")[0]
    if base in _CLASS_ALIASES and _CLASS_ALIASES[base] in m:
        return m[_CLASS_ALIASES[base]]
    return m.get(raw, len(classes) - 1)


def _flags(b: dict) -> List[int]:
    return [int(bool(b.get(k, False))) for k in FLAG_KEYS]


def _norm(x: float, cap: float) -> float:
    v = (x or 0.0) / cap
    return min(3.0, max(-3.0, v))


def _weapon(side: dict) -> Tuple[float, float]:
    """取武器攻/耐；兼容 raw `weapon={atk,durability}` 与桥接 `wAtk/wDur` 标量。"""
    w = side.get("weapon") or {}
    atk = w.get("atk", side.get("wAtk", 0))
    dur = w.get("durability", w.get("dur", side.get("wDur", 0)))
    return float(atk or 0), float(dur or 0)


def _action_sides(a: dict, self_hand_ids: List[str], self_board_ids: List[str],
                  foe_board_ids: List[str]) -> Tuple[int, int]:
    src = a.get("sourceId")
    tgt = a.get("targetId")
    # 源侧别
    if not src:
        src_side = SIDE_NONE
    elif src.startswith("HERO_"):
        src_side = SIDE_HERO
    elif src in self_hand_ids:
        src_side = SIDE_HAND
    elif src in self_board_ids:
        src_side = SIDE_BOARD
    else:
        src_side = SIDE_NONE
    # 目标侧别
    if not tgt:
        tgt_side = TGT_NONE
    elif tgt.startswith("HERO_"):
        tgt_side = TGT_HERO
    elif tgt in foe_board_ids:
        tgt_side = TGT_FOE
    elif tgt in self_board_ids:
        tgt_side = TGT_SELF
    else:
        tgt_side = TGT_NONE
    return src_side, tgt_side


def encode_row(row: dict, game: Optional[dict], vocab: Dict) -> Optional[Dict]:
    """把一条公开观测编码为定长数组。game 缺失或动作非法时返回 None。

    注意：本函数刻意不访问 row['truth']，禁止字段不进入任何输出张量。
    """
    obs = row.get("obs")
    if not obs or "self" not in obs:
        return None
    me, foe = obs["self"], obs.get("opponent", {}) or {}

    actions = row.get("legalActions", []) or []
    act_idx = int(row.get("actionIndex", -1))
    if not actions or act_idx < 0 or act_idx >= len(actions):
        return None

    id_to_idx: Dict[str, int] = vocab["idToIdx"]
    classes: List[str] = vocab["classes"]

    # ---- 集合：己方场面 / 对手场面 / 己方手牌 / 双方已打出 ----
    self_board = me.get("board", []) or []
    foe_board = foe.get("board", []) or []
    self_hand = me.get("hand", []) or []
    self_played = list(me.get("played", []) or [])
    foe_played = list(foe.get("played", []) or [])

    self_board_ids = [b.get("id", "") for b in self_board]
    foe_board_ids = [b.get("id", "") for b in foe_board]
    self_hand_ids = [h.get("id", "") for h in self_hand]

    # ---- 合法动作截断到 MAX_ACT；被选动作必须保留 ----
    if len(actions) > MAX_ACT:
        chosen = actions[act_idx]
        keep = [a for i, a in enumerate(actions) if i != act_idx][:MAX_ACT - 1]
        actions = [chosen, *keep]
        act_idx = 0

    # ---- 全局标量 ----
    actor = row.get("playerSide", "player")
    side = 0 if actor == "player" else 1
    winner_side = (game or {}).get("winnerSide")
    value = 1.0 if winner_side == actor else 0.0
    our_cls = (game or {}).get("ourClass")
    opp_cls = (game or {}).get("oppClass")
    # actor 视角：己方职业优先取 obs.self.heroClass（真实职业），回退到 game.ourClass；
    # 训练 raw 的 ourClass/oppClass 常为 None 或 archetype（mage-frost），heroClass 才是干净职业。
    self_cls_raw = me.get("heroClass") or our_cls
    foe_cls_raw = foe.get("heroClass") or opp_cls

    me_w_atk, me_w_dur = _weapon(me)
    foe_w_atk, foe_w_dur = _weapon(foe)
    global_feat = np.array([
        _norm(me.get("hp", 30), 30), _norm(me.get("armor", 0), 15),
        _norm(me.get("mana", 0), 10), _norm(me.get("baseMana", 0), 10),
        _norm(me.get("fatigue", 0), 10), _norm(me.get("handCount", 0), 10),
        _norm(me.get("deckCount", 0), 30), _norm(me.get("secretCount", 0), 5),
        _norm(me.get("secretsFired", 0), 5),
        _norm(foe.get("hp", 30), 30), _norm(foe.get("armor", 0), 15),
        _norm(foe.get("handCount", 0), 10), _norm(foe.get("deckCount", 0), 30),
        _norm(foe.get("secretCount", 0), 5),
        _norm(row.get("turn", 0), 30), float(side),
        _norm(me_w_atk, 10), _norm(me_w_dur, 5),
        _norm(foe_w_atk, 10), _norm(foe_w_dur, 5),
    ], dtype=np.float32)

    # ---- 场面实体（cid + 攻/血/8 旗帜） ----
    def board_arr(board: List[dict], cap: int):
        cid = np.zeros(cap, dtype=np.int64)
        feat = np.zeros((cap, 10), dtype=np.float32)
        mask = np.zeros(cap, dtype=np.float32)
        for i, b in enumerate(board[:cap]):
            cid[i] = _lookup(b.get("id"), id_to_idx)
            feat[i, 0] = _norm(b.get("atk", 0), 10)
            feat[i, 1] = _norm(b.get("hp", 0), 10)
            feat[i, 2:10] = _flags(b)
            mask[i] = 1.0
        return cid, feat, mask

    sb_cid, sb_feat, sb_mask = board_arr(self_board, SB)
    fb_cid, fb_feat, fb_mask = board_arr(foe_board, FB)

    # ---- 手牌实体（cid + 费/类型/攻/血） ----
    h_cid = np.zeros(SH, dtype=np.int64)
    h_feat = np.zeros((SH, 4), dtype=np.float32)
    h_mask = np.zeros(SH, dtype=np.float32)
    for i, h in enumerate(self_hand[:SH]):
        h_cid[i] = _lookup(h.get("id"), id_to_idx)
        h_feat[i, 0] = _norm(h.get("cost", 0), 10)
        h_feat[i, 1] = float(h.get("type", "OTHER") == "MINION")  # 类型 one-hot 占位
        h_feat[i, 2] = _norm(h.get("atk", 0), 10)
        h_feat[i, 3] = _norm(h.get("health", 0), 10)
        h_mask[i] = 1.0

    # ---- 已打出历史（仅 cid 序列） ----
    def played_arr(played: List[str], cap: int):
        cid = np.zeros(cap, dtype=np.int64)
        mask = np.zeros(cap, dtype=np.float32)
        for i, c in enumerate(played[:cap]):
            cid[i] = _lookup(c, id_to_idx)
            mask[i] = 1.0
        return cid, mask

    sp_cid, sp_mask = played_arr(self_played, SP)
    fp_cid, fp_mask = played_arr(foe_played, FP)

    # ---- 动作序列 ----
    n_act = len(actions)
    act_type = np.zeros(MAX_ACT, dtype=np.int64)
    act_src = np.zeros(MAX_ACT, dtype=np.int64)
    act_tgt = np.zeros(MAX_ACT, dtype=np.int64)
    act_src_side = np.zeros(MAX_ACT, dtype=np.int64)
    act_tgt_side = np.zeros(MAX_ACT, dtype=np.int64)
    act_mask = np.zeros(MAX_ACT, dtype=np.float32)
    type_idx = {t: i for i, t in enumerate(vocab["actionTypes"])}
    for j, a in enumerate(actions):
        act_type[j] = type_idx.get(a.get("type"), type_idx["OTHER"])
        act_src[j] = _lookup(a.get("sourceId"), id_to_idx)
        act_tgt[j] = _lookup(a.get("targetId"), id_to_idx)
        act_src_side[j], act_tgt_side[j] = _action_sides(
            a, self_hand_ids, self_board_ids, foe_board_ids)
        act_mask[j] = 1.0

    # ---- 公开可见卡牌 bag（稀疏多标签，避免 dense [V] 占据 10M 行内存/磁盘） ----
    bag_ids: List[int] = []
    seen_bag = set()
    for cid_list in (self_board_ids, foe_board_ids, self_hand_ids, self_played, foe_played):
        for c in cid_list:
            idx = _lookup(c, id_to_idx)
            if idx > 0 and idx not in seen_bag:
                seen_bag.add(idx)
                bag_ids.append(idx)
    bag_ids = bag_ids[:BAG_CAP]
    bag_idx = np.zeros(BAG_CAP, dtype=np.int64)
    bag_idx[:len(bag_ids)] = bag_ids
    bag_len = np.int64(len(bag_ids))

    foe_deck = _class_idx(foe_cls_raw, classes)
    self_class = _class_idx(self_cls_raw, classes)
    foe_class = _class_idx(foe_cls_raw, classes)

    return {
        "global": global_feat,
        "self_class": np.int64(self_class),
        "foe_class": np.int64(foe_class),
        "sb_cid": sb_cid, "sb_feat": sb_feat, "sb_mask": sb_mask,
        "fb_cid": fb_cid, "fb_feat": fb_feat, "fb_mask": fb_mask,
        "h_cid": h_cid, "h_feat": h_feat, "h_mask": h_mask,
        "sp_cid": sp_cid, "sp_mask": sp_mask,
        "fp_cid": fp_cid, "fp_mask": fp_mask,
        "act_type": act_type, "act_src": act_src, "act_tgt": act_tgt,
        "act_src_side": act_src_side, "act_tgt_side": act_tgt_side,
        "act_mask": act_mask, "act_idx": np.int64(act_idx),
        "value": np.float32(value), "foe_deck": np.int64(foe_deck),
        "bag_idx": bag_idx, "bag_len": bag_len, "gid": str(row.get("gameId", "")),
    }


# ---- 0 泄漏审计 ----
def audit_row(row: dict) -> Dict[str, object]:
    """检查单条记录是否夹带禁止字段。

    源记录里带 truth 是正常现象（离线监督标签）；判定泄漏只看公开观测是否混入
    对手手牌内容。truth 字段在编码路径中一律不被读取，由 build manifest 记录审计结论。
    """
    issues: List[str] = []
    obs = row.get("obs", {}) or {}
    foe = obs.get("opponent", {}) or {}
    for f in FORBIDDEN_OPP_FIELDS:
        if f in foe:
            issues.append(f"opponent.{f} present")
    truth = row.get("truth")
    truth_present = isinstance(truth, dict)
    return {
        "ok": len(issues) == 0,
        "issues": issues,
        "truthPresent": truth_present,
        "forbiddenTruthFields": FORBIDDEN_TRUTH_FIELDS,
    }
