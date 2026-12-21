"""KAMIDAI v7.7 · v2 状态/动作表征网络（V77Net）。

相对 v75 V75PlusNet 的升级：
  · 卡牌 ID embedding 覆盖手牌 / 双方场面 / 己方与对手公开已打出 / 动作源卡 / 动作目标卡；
  · 动作侧别嵌入（源：手牌/场面/英雄/无；目标：己方场面/对手场面/英雄/无）；
  · 集合编码采用 注意力池化 + 均值池化 + 最大池化 三路 DeepSets，再接 Transformer 编码；
  · 全局状态含双方职业嵌入、回合、英雄血量/护甲/法力/疲劳/手牌数/牌库数/奥秘数；
  · 保留策略头（指针双线性 + MLP）、价值头（带 dropout）、对手职业后验头、公开卡牌 bag 多标签头。

本文件只读取 v75/net 下的词表与卡牌属性快照（只读），不修改 v75 scaling 任何产物。
"""
from __future__ import annotations

from pathlib import Path
from typing import Dict

import numpy as np
import torch
import torch.nn as nn

from training.v77.encoding import G

V75_NET = Path(__file__).resolve().parents[1] / "v75" / "net"


class CardEncoderV2(nn.Module):
    """卡牌 ID 嵌入 + 文本袋投影 + 属性嵌入融合 → 卡牌表示。"""

    def __init__(self, vocab: Dict, dim: int):
        super().__init__()
        self.dim = dim
        self.V = vocab["V"]
        self.id_emb = nn.Embedding(self.V, dim, padding_idx=0)
        data = np.load(V75_NET / "cards.npz")
        self.register_buffer("bag", torch.from_numpy(data["bag"]))
        self.register_buffer("type_idx", torch.from_numpy(data["type_idx"]))
        self.register_buffer("race_idx", torch.from_numpy(data["race_idx"]))
        self.register_buffer("rarity_idx", torch.from_numpy(data["rarity_idx"]))
        self.register_buffer("cost_idx", torch.from_numpy(data["cost_idx"]))
        self.register_buffer("class_idx", torch.from_numpy(data["class_idx"]))

        K = vocab["textSlots"]
        self.text_proj = nn.Linear(K, dim)
        self.type_emb = nn.Embedding(len(vocab["types"]) + 1, 16)
        self.race_emb = nn.Embedding(len(vocab["races"]) + 1, 16)
        self.rarity_emb = nn.Embedding(len(vocab["rarities"]) + 1, 16)
        self.cost_emb = nn.Embedding(11, 16)
        self.class_emb = nn.Embedding(len(vocab["classes"]) + 1, 16)
        self.attr_proj = nn.Linear(5 * 16, dim)
        self.fuse = nn.Linear(3 * dim, dim)
        self.norm = nn.LayerNorm(dim)

    def forward(self, cid: torch.Tensor) -> torch.Tensor:
        x = cid.long().clamp(0, self.V - 1)
        idv = self.id_emb(x)
        txt = self.text_proj(self.bag[x])
        attr = torch.cat([
            self.type_emb(self.type_idx[x]), self.race_emb(self.race_idx[x]),
            self.rarity_emb(self.rarity_idx[x]), self.cost_emb(self.cost_idx[x]),
            self.class_emb(self.class_idx[x]),
        ], dim=-1)
        return self.norm(self.fuse(torch.cat([idv, txt, self.attr_proj(attr)], dim=-1)))


class SetPool(nn.Module):
    """三路池化：注意力 + 均值 + 最大，投影到 dim。"""

    def __init__(self, dim: int):
        super().__init__()
        self.q = nn.Parameter(torch.randn(dim) / dim ** 0.5)
        self.proj = nn.Linear(3 * dim, dim)

    def forward(self, ent: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
        # ent [B,S,D], mask [B,S]
        scores = (ent * self.q).sum(-1) / ent.shape[-1] ** 0.5
        scores = scores.masked_fill(mask == 0, -1e9)
        attn = torch.softmax(scores, dim=-1).unsqueeze(-1)
        attn_pool = (attn * ent).sum(1)
        count = mask.sum(1, keepdim=True).clamp(min=1e-6)
        mean_pool = (ent * mask.unsqueeze(-1)).sum(1) / count
        max_pool = ent.masked_fill(mask.unsqueeze(-1) == 0, -1e9).max(1).values
        # 空集合（全部 padding）置零，避免 -1e9 经线性层放大
        empty = (mask.sum(1, keepdim=True) <= 0)
        max_pool = torch.where(empty, torch.zeros_like(max_pool), max_pool)
        max_pool = torch.where(torch.isfinite(max_pool), max_pool, torch.zeros_like(max_pool))
        return self.proj(torch.cat([attn_pool, mean_pool, max_pool], dim=-1))


class V77Net(nn.Module):
    # token 类型：0 state,1 selfBoard,2 foeBoard,3 selfHand,4 selfPlayed,5 foePlayed
    T_STATE, T_SB, T_FB, T_H, T_SP, T_FP = 0, 1, 2, 3, 4, 5

    def __init__(self, vocab: Dict, n_decks: int, dim: int = 288, layers: int = 3,
                 heads: int = 8, ff: int = 1152, act_dim: int = 64, dropout: float = 0.1):
        super().__init__()
        self.dim = dim
        self.V = vocab["V"]
        self.vocab = vocab
        n_classes = len(vocab["classes"])
        # 保证 embed_dim 可被注意力头数整除
        while heads > 1 and dim % heads != 0:
            heads //= 2

        self.card = CardEncoderV2(vocab, dim)
        # 实体属性 MLP（场面 10 维 / 手牌 4 维）
        self.ent_board = nn.Sequential(nn.Linear(dim + 10, dim), nn.GELU(), nn.Linear(dim, dim))
        self.ent_hand = nn.Sequential(nn.Linear(dim + 4, dim), nn.GELU(), nn.Linear(dim, dim))

        self.token_type = nn.Embedding(6, dim)
        self.pos = nn.Parameter(torch.randn(40, dim) * 0.02)

        # 职业嵌入 + 全局标量
        self.self_cls_emb = nn.Embedding(n_classes + 1, 32)
        self.foe_cls_emb = nn.Embedding(n_classes + 1, 32)
        self.state_cls = nn.Linear(G + 2 * 32, dim)

        enc = nn.TransformerEncoderLayer(
            d_model=dim, nhead=heads, dim_feedforward=ff, dropout=dropout,
            activation="gelu", batch_first=True, norm_first=True)
        self.encoder = nn.TransformerEncoder(enc, num_layers=layers, enable_nested_tensor=False)
        self.final_norm = nn.LayerNorm(dim)

        # 三路集合池化
        self.pool_sb = SetPool(dim)
        self.pool_fb = SetPool(dim)
        self.pool_h = SetPool(dim)
        self.pool_sp = SetPool(dim)
        self.pool_fp = SetPool(dim)
        self.state_fuse = nn.Sequential(nn.Linear(dim + 5 * dim, dim), nn.GELU(), nn.Linear(dim, dim))

        # 动作头
        self.type_emb = nn.Embedding(len(vocab["actionTypes"]) + 2, act_dim)
        self.src_side_emb = nn.Embedding(4, act_dim)
        self.tgt_side_emb = nn.Embedding(4, act_dim)
        self.act = nn.Sequential(
            nn.Linear(2 * dim + act_dim + 2 * act_dim, dim), nn.GELU(), nn.Linear(dim, dim))
        self.state_q = nn.Linear(dim, dim)
        self.score_mlp = nn.Sequential(nn.Linear(3 * dim, dim), nn.GELU(), nn.Linear(dim, 1))
        self.act_norm = nn.LayerNorm(dim)

        # 价值 / 辅助头
        self.value_head = nn.Sequential(nn.Linear(dim, 256), nn.GELU(), nn.Linear(256, 1))
        self.value_drop = nn.Dropout(0.2)
        self.deck_head = nn.Linear(dim, n_decks)
        self.bag_head = nn.Linear(dim, self.V)

    def _entity(self, cid: torch.Tensor, feat: torch.Tensor, mask: torch.Tensor,
                ttype: int, mlp: nn.Module) -> torch.Tensor:
        rep = self.card(cid)
        x = mlp(torch.cat([rep, feat], dim=-1))
        x = x + self.token_type.weight[ttype] + self.pos[:cid.shape[1]].unsqueeze(0)
        return x * mask.unsqueeze(-1)

    def forward(self, b: Dict[str, torch.Tensor]) -> Dict[str, torch.Tensor]:
        D = self.dim
        # 实体序列
        sbt = self._entity(b["sb_cid"], b["sb_feat"], b["sb_mask"], self.T_SB, self.ent_board)
        fbt = self._entity(b["fb_cid"], b["fb_feat"], b["fb_mask"], self.T_FB, self.ent_board)
        ht = self._entity(b["h_cid"], b["h_feat"], b["h_mask"], self.T_H, self.ent_hand)
        sp_rep = self.card(b["sp_cid"]) + self.token_type.weight[self.T_SP] + self.pos[:b["sp_cid"].shape[1]].unsqueeze(0)
        fp_rep = self.card(b["fp_cid"]) + self.token_type.weight[self.T_FP] + self.pos[:b["fp_cid"].shape[1]].unsqueeze(0)

        # 全局状态 token
        cls_in = torch.cat([
            b["global"], self.self_cls_emb(b["self_class"].clamp(0, self.self_cls_emb.num_embeddings - 1)),
            self.foe_cls_emb(b["foe_class"].clamp(0, self.foe_cls_emb.num_embeddings - 1)),
        ], dim=-1)
        st = self.state_cls(cls_in).unsqueeze(1) + self.token_type.weight[self.T_STATE] + self.pos[0]

        seq = torch.cat([st, sbt, fbt, ht, sp_rep, fp_rep], dim=1)
        mask = torch.cat([
            torch.ones(b["global"].shape[0], 1, device=seq.device, dtype=torch.bool),
            b["sb_mask"].bool(), b["fb_mask"].bool(), b["h_mask"].bool(),
            b["sp_mask"].bool(), b["fp_mask"].bool(),
        ], dim=1)
        h = self.final_norm(self.encoder(seq, src_key_padding_mask=~mask))
        state = h[:, 0]

        # 集合池化融合
        pooled = torch.cat([
            self.pool_sb(sbt, b["sb_mask"]), self.pool_fb(fbt, b["fb_mask"]),
            self.pool_h(ht, b["h_mask"]), self.pool_sp(sp_rep, b["sp_mask"]),
            self.pool_fp(fp_rep, b["fp_mask"]),
        ], dim=-1)
        state = self.state_fuse(torch.cat([state, pooled], dim=-1))

        # 动作打分
        src = self.card(b["act_src"])
        tgt = self.card(b["act_tgt"])
        te = self.type_emb(b["act_type"].long().clamp(0, self.type_emb.num_embeddings - 1))
        se = self.src_side_emb(b["act_src_side"].long().clamp(0, 3))
        pe = self.tgt_side_emb(b["act_tgt_side"].long().clamp(0, 3))
        ar = self.act_norm(self.act(torch.cat([src, tgt, te, se, pe], dim=-1)))
        s = self.state_q(state).unsqueeze(1).expand(-1, ar.shape[1], -1)
        logits = (s * ar).sum(-1) / D ** 0.5 + self.score_mlp(torch.cat([s, ar, s * ar], dim=-1)).squeeze(-1)
        logits = logits.masked_fill(b["actMask"] == 0, -1e9)

        vl = self.value_head(self.value_drop(state)).squeeze(-1)
        return {
            "policyLogits": logits,
            "valueLogits": vl,
            "value": torch.sigmoid(vl),
            "deckLogits": self.deck_head(state),
            "bagLogits": self.bag_head(state),
            "state": state,
        }


def count_params(m: nn.Module) -> int:
    return sum(p.numel() for p in m.parameters() if p.requires_grad)


def load_compatible(model: nn.Module, state_dict: Dict) -> Dict[str, list]:
    """按形状兼容加载旧 checkpoint：形状一致的张量复制，加宽/增行的层跳过并保留随机初始化。

    返回 loaded / skipped（形状不符或新增键）/ missing（本模型未命中）清单，供训练日志核对。
    """
    own = model.state_dict()
    loaded, skipped, missing = [], [], []
    for k, v in state_dict.items():
        if k not in own:
            skipped.append(k)
            continue
        if own[k].shape != v.shape:
            skipped.append(k + "(shape)")
            continue
        own[k].copy_(v)
        loaded.append(k)
    for k in own:
        if k not in loaded:
            missing.append(k)
    return {"loaded": loaded, "skipped": skipped, "missing": missing}
