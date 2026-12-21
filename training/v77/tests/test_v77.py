"""KAMIDAI v7.7 · 单测（无 pytest 依赖，直接 `python training/v77/tests/test_v77.py`）。

覆盖：
  · 编码形状 / 掩码一致性 / ID 边界 / OOV 与 HERO 映射 / 动作合法；
  · 0 泄漏审计：编码不读取 truth，对手隐藏牌不进入 bag/手牌；
  · 模型前向形状、反向梯度、集合掩码与动作掩码；
  · train/val 按 gameId 不相交。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import torch

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
from training.v77.encoding import (  # noqa: E402
    encode_row, audit_row, load_vocab, _lookup, _class_idx, G, SB, FB, SH, SP, FP, MAX_ACT, BAG_CAP,
)
from training.v77.dataset import synthetic_batch, split_by_gid  # noqa: E402
from training.v77.model_v77 import V77Net, count_params  # noqa: E402

PASS = 0


def check(cond: bool, msg: str):
    global PASS
    assert cond, f"FAIL: {msg}"
    PASS += 1
    print(f"  ok - {msg}")


def _load_real_row():
    src = ROOT / ".tmp" / "v75plus-data"
    games = {}
    for f in sorted(src.rglob("games-*.jsonl")):
        if f.name.endswith(".truth.jsonl"):
            continue
        for line in f.read_text(encoding="utf-8").splitlines():
            if line.strip():
                r = json.loads(line)
                games[r["gameId"]] = r
    for f in sorted(src.rglob("obs-*.jsonl")):
        for line in f.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            row = json.loads(line)
            ex = encode_row(row, games.get(row.get("gameId")), load_vocab())
            if ex is not None:
                return row, games.get(row.get("gameId")), ex
    return None, None, None


def test_encoding_shapes():
    print("[test] 编码形状与掩码")
    row, game, ex = _load_real_row()
    if ex is None:
        print("  skip - 无可用真实观测行（离线数据缺失）")
        return
    check(ex["global"].shape == (G,), f"global 形状 {ex['global'].shape}")
    check(ex["sb_cid"].shape == (SB,) and ex["sb_feat"].shape == (SB, 10), "己方场面形状")
    check(ex["fb_cid"].shape == (FB,) and ex["fb_feat"].shape == (FB, 10), "对手场面形状")
    check(ex["h_cid"].shape == (SH,) and ex["h_feat"].shape == (SH, 4), "手牌形状")
    check(ex["sp_cid"].shape == (SP,) and ex["fp_cid"].shape == (FP,), "已打出形状")
    for k in ("act_type", "act_src", "act_tgt", "act_src_side", "act_tgt_side", "act_mask"):
        check(ex[k].shape == (MAX_ACT,), f"{k} 形状")
    # 掩码与 cid 一致：mask=1 处 cid>0；mask=0 处 cid==0
    for cid, mask, name in (("sb_cid", "sb_mask", "sb"), ("fb_cid", "fb_mask", "fb"),
                            ("h_cid", "h_mask", "h"), ("sp_cid", "sp_mask", "sp"),
                            ("fp_cid", "fp_mask", "fp")):
        c, m = ex[cid], ex[mask]
        check(((c > 0) == (m > 0)).all(), f"{name} 掩码与 cid 一致")
    check(0 <= int(ex["act_idx"]) < MAX_ACT, "被选动作下标合法")
    check(ex["act_mask"].sum() > 0, "存在合法动作")
    check(0 <= int(ex["foe_deck"]) < len(load_vocab()["classes"]), "对手职业索引合法")
    check(ex["bag_idx"].shape == (BAG_CAP,), "bag_idx 形状")
    check(0 <= int(ex["bag_len"]) <= BAG_CAP, "bag_len 合法")
    check(ex["bag_idx"][:int(ex["bag_len"])].min() >= 1, "bag 有效 id 无 padding")
    check(set(np.unique(ex["sb_cid"])).issubset(set(range(load_vocab()["V"]))), "场面 cid 边界")


def test_no_leakage():
    print("[test] 0 泄漏审计")
    row, game, ex = _load_real_row()
    if ex is None:
        print("  skip - 无可用真实观测行")
        return
    ar = audit_row(row)
    check(ar["ok"], f"公开观测无对手手牌内容: {ar['issues']}")
    vocab = load_vocab()
    id_to_idx = vocab["idToIdx"]
    me = row["obs"]["self"]
    opp = row["obs"].get("opponent", {}) or {}
    check("hand" not in opp, "对手观测不含 hand 列表")

    # 编码手牌 cid 必须全部来自公开 obs.self.hand（未引入 truth 牌表）
    public_hand = {_lookup(h.get("id"), id_to_idx) for h in me.get("hand", [])}
    encoded_hand = set(ex["h_cid"][ex["h_mask"] > 0].tolist())
    check(encoded_hand.issubset(public_hand | {0}), "手牌编码仅来自公开己方手牌")

    # 对手场面 cid 必须全部来自公开 obs.opponent.board
    public_fb = {_lookup(b.get("id"), id_to_idx) for b in opp.get("board", [])}
    encoded_fb = set(ex["fb_cid"][ex["fb_mask"] > 0].tolist())
    check(encoded_fb.issubset(public_fb | {0}), "对手场面编码仅来自公开场面")

    # 已打出历史来自双方公开 played 列表，不读取 truth.opponentPlayed
    public_played = {_lookup(c, id_to_idx) for c in me.get("played", [])} | \
                    {_lookup(c, id_to_idx) for c in opp.get("played", [])}
    encoded_sp = set(ex["sp_cid"][ex["sp_mask"] > 0].tolist())
    encoded_fp = set(ex["fp_cid"][ex["fp_mask"] > 0].tolist())
    check(encoded_sp.issubset(public_played | {0}), "己方已打出编码来自公开 played")
    check(encoded_fp.issubset(public_played | {0}), "对手已打出编码来自公开 played")


def test_model_forward_backward():
    print("[test] 模型前向/反向")
    vocab = load_vocab()
    model = V77Net(vocab, len(vocab["classes"]), dim=128)
    npar = count_params(model)
    check(npar > 0, f"参数量 {npar:,}")
    b = synthetic_batch(vocab, 4, torch.device("cpu"), seed=2)
    o = model(b)
    B = 4
    check(list(o["policyLogits"].shape) == [B, MAX_ACT], "策略 logits 形状")
    check(list(o["valueLogits"].shape) == [B], "价值 logits 形状")
    check(list(o["deckLogits"].shape) == [B, len(vocab["classes"])], "职业头形状")
    check(list(o["bagLogits"].shape) == [B, vocab["V"]], "bag 头形状")
    # 非法动作被遮罩
    check((o["policyLogits"][b["actMask"] == 0] == -1e9).all(), "非法动作掩码生效")
    loss = o["policyLogits"].mean() + o["valueLogits"].mean()
    loss.backward()
    grad_ok = any(p.grad is not None and torch.isfinite(p.grad).all() for p in model.parameters())
    check(grad_ok, "反向传播产生有限梯度")


def test_class_and_token_norm():
    print("[test] 职业 / 令牌归一化")
    vocab = load_vocab()
    classes = vocab["classes"]
    id2 = vocab["idToIdx"]
    check(_class_idx("paladin-control", classes) == classes.index("PALADIN"), "archetype 后缀归一到职业")
    check(_class_idx("warrior", classes) == classes.index("WARRIOR"), "小写 heroId 归一到职业")
    check(_class_idx("MAGE", classes) == classes.index("MAGE"), "大写 heroClass 归一到职业")
    check(_class_idx(None, classes) == len(classes) - 1, "缺省职业 → OTHER")
    check(_lookup("coin", id2) == 3 and _lookup("COIN", id2) == 3, "COIN 令牌大小写一致")
    check(_lookup("HERO", id2) == 2 and _lookup("HERO_01", id2) == 2, "HERO 令牌一致")
    check(_lookup("CS2_101T", id2) == id2["CS2_101t"], "大小写不敏感衍生物命中词表")
    check(_lookup("TSC_937T3", id2) == id2["TSC_937"], "衍生物后缀回退基础卡")
    check(_lookup("DYN_MIRROR_IMAGE", id2) == 1, "未知动态名 → OOV")


def test_v78_width_and_location():
    print("[test] v7.8 武器宽度 / 地标动作类型")
    vocab = load_vocab()
    check("ACTIVATE_LOCATION" in vocab["actionTypes"], "ACTIVATE_LOCATION 已入动作词表")
    check(G == 20, f"global 宽度 = 20（含双方武器攻/耐），实际 {G}")
    row = {"gameId": "t", "turn": 3, "playerSide": "player", "actionIndex": 0,
           "obs": {"self": {"heroClass": "MAGE", "hp": 30, "board": [], "hand": [], "played": [],
                            "weapon": {"atk": 4, "durability": 2}},
                   "opponent": {"heroClass": "WARRIOR", "board": [], "played": [],
                                "weapon": {"atk": 1, "dur": 3}}},
           "legalActions": [{"type": "END_TURN", "sourceId": None, "targetId": None}]}
    ex = encode_row(row, {}, vocab)
    check(ex is not None, "武器观测可编码")
    g = ex["global"]
    check(abs(g[16] - 4 / 10) < 1e-6 and abs(g[17] - 2 / 5) < 1e-6, "己方武器攻/耐入 global")
    check(abs(g[18] - 1 / 10) < 1e-6 and abs(g[19] - 3 / 5) < 1e-6, "对手武器攻/耐入 global")


def test_gid_split():
    print("[test] gameId 划分不相交")
    gid = np.array(["g1", "g1", "g2", "g3", "g2", "g4"], dtype=object)
    tr, va = split_by_gid(gid)
    check(len(set(gid[tr]) & set(gid[va])) == 0, "train/val 对局不相交")
    check(len(tr) + len(va) == len(gid), "样本无丢失")


def main():
    test_encoding_shapes()
    test_no_leakage()
    test_model_forward_backward()
    test_class_and_token_norm()
    test_v78_width_and_location()
    test_gid_split()
    print(f"\n[test] 全部通过，{PASS} 项检查。")


if __name__ == "__main__":
    main()
