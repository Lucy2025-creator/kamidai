"""KAMIDAI v7.5 · 策略-价值网络（替换旧 20 维 LR/MLP 天花板）。

结构概览（详见 docs/v75-neural-network.md）：
  · 卡牌编码：ID 嵌入 + 文本/关键词哈希袋嵌入 + 属性（类型/种族/稀有度/费/职业）嵌入
  · 集合编码：DeepSets + 注意力池化（己方场面 / 敌方场面 / 己方手牌 / 已打出历史）
  · 策略头：指针式打分（动作源/目标卡牌表示 + 动作类型嵌入 → 与状态交互打分）
  · 价值头：局面胜率回归
  · 辅助头：对手卡组后验分类、关键牌出现概率（bag 多标签二分类）

同时提供旧基线 BaselineMLP（20 维手工特征 → 128 隐层 → 16 动作槽 + 价值 1），
用于同数据同划分的 holdout 对照。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Dict, List

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

NET_DIR = Path(__file__).resolve().parent


class CardEncoder(nn.Module):
    """卡牌 ID + 文本袋 + 属性 → 卡牌表示向量。"""

    def __init__(self, vocab: Dict, dim: int = 128):
        super().__init__()
        self.dim = dim
        self.V = vocab["V"]
        self.id_emb = nn.Embedding(self.V, dim, padding_idx=0)
        data = np.load(NET_DIR / "cards.npz")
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
        x = cid.clamp(0, self.V - 1)
        idv = self.id_emb(x)
        txt = self.text_proj(self.bag[x])
        attr = torch.cat([
            self.type_emb(self.type_idx[x]), self.race_emb(self.race_idx[x]),
            self.rarity_emb(self.rarity_idx[x]), self.cost_emb(self.cost_idx[x]),
            self.class_emb(self.class_idx[x]),
        ], dim=-1)
        attrv = self.attr_proj(attr)
        fused = self.fuse(torch.cat([idv, txt, attrv], dim=-1))
        return self.norm(fused)


class SetEncoder(nn.Module):
    """DeepSets + 注意力/均值双池化。"""

    def __init__(self, dim: int, pool: int = 256):
        super().__init__()
        self.q = nn.Parameter(torch.randn(dim) / dim ** 0.5)
        self.proj = nn.Linear(2 * dim, pool)

    def forward(self, ent: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
        # ent [B,S,D], mask [B,S]
        scores = (ent * self.q).sum(-1) / ent.shape[-1] ** 0.5
        scores = scores.masked_fill(mask == 0, -1e9)
        attn = torch.softmax(scores, dim=-1).unsqueeze(-1)
        attn_pool = (attn * ent).sum(1)
        count = mask.sum(1, keepdim=True).clamp(min=1e-6)
        mean_pool = (ent * mask.unsqueeze(-1)).sum(1) / count
        return self.proj(torch.cat([attn_pool, mean_pool], dim=-1))


class V75Net(nn.Module):
    def __init__(self, vocab: Dict, n_decks: int, dim: int = 128, pool: int = 256,
                 hidden: int = 512):
        super().__init__()
        self.vocab = vocab
        self.card = CardEncoder(vocab, dim)
        self.ent = nn.Sequential(nn.Linear(dim + 10, dim), nn.ReLU(), nn.Linear(dim, dim))
        self.sb = SetEncoder(dim, pool)
        self.fb = SetEncoder(dim, pool)
        self.hb = SetEncoder(dim, pool)
        self.pb = SetEncoder(dim, pool)

        hero_dim = 19
        self.state = nn.Sequential(
            nn.Linear(hero_dim + 4 * pool, hidden), nn.ReLU(), nn.Linear(hidden, hidden),
        )
        self.type_emb = nn.Embedding(len(vocab["actionTypes"]) + 1, 32)
        self.act = nn.Linear(2 * dim + 32, dim)
        self.state_q = nn.Linear(hidden, dim)
        self.score_mlp = nn.Sequential(
            nn.Linear(2 * dim + dim, dim), nn.ReLU(), nn.Linear(dim, 1),
        )
        self.value_head = nn.Sequential(
            nn.Linear(hidden, 256), nn.ReLU(), nn.Linear(256, 1),
        )
        self.deck_head = nn.Linear(hidden, n_decks)
        self.bag_head = nn.Linear(hidden, vocab["V"])
        self.dim = dim

    # ---- 子集编码 ---- #
    def _board(self, board: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
        cid = board[..., 0].long()
        atk = board[..., 1:2] / 10.0
        hp = board[..., 2:3] / 10.0
        flags = board[..., 3:11]
        rep = self.card(cid)
        ent = self.ent(torch.cat([rep, atk, hp, flags], dim=-1))
        return self.sb(ent, mask)

    def _hand(self, hand: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
        cid = hand[..., 0].long()
        cost = hand[..., 1:2] / 10.0
        typev = hand[..., 2:3] / 12.0
        atk = hand[..., 3:4] / 10.0
        hp = hand[..., 4:5] / 10.0
        rep = self.card(cid)
        zeros = torch.zeros_like(cost)
        numeric = torch.cat([cost, typev, atk, hp, zeros, zeros, zeros, zeros, zeros, zeros], dim=-1)
        ent = self.ent(torch.cat([rep, numeric], dim=-1))
        return self.hb(ent, mask)

    def forward(self, batch: Dict[str, torch.Tensor]) -> Dict[str, torch.Tensor]:
        sb = self._board(batch["selfBoard"], batch["selfBoardMask"])
        fb = self._board(batch["foeBoard"], batch["foeBoardMask"])
        hb = self._hand(batch["hand"], batch["handMask"])
        played_rep = self.card(batch["played"])
        pb = self.pb(played_rep, batch["playedMask"])

        state = self.state(torch.cat([batch["hero"], sb, fb, hb, pb], dim=-1))

        acts = batch["actions"]  # [B,A,3]: type, src, tgt
        src = self.card(acts[..., 1])
        tgt = self.card(acts[..., 2])
        te = self.type_emb(acts[..., 0])
        act_rep = self.act(torch.cat([src, tgt, te], dim=-1))

        s = self.state_q(state).unsqueeze(1).expand(-1, act_rep.shape[1], -1)
        dot = (s * act_rep).sum(-1) / self.dim ** 0.5
        mlp = self.score_mlp(torch.cat([s, act_rep, s * act_rep], dim=-1)).squeeze(-1)
        logits = dot + mlp
        logits = logits.masked_fill(batch["actMask"] == 0, -1e9)

        value_logits = self.value_head(state).squeeze(-1)
        return {
            "policyLogits": logits,
            "valueLogits": value_logits,
            "value": torch.sigmoid(value_logits),
            "deckLogits": self.deck_head(state),
            "bagLogits": self.bag_head(state),
            "state": state,
        }


class BaselineMLP(nn.Module):
    """旧基线：20 维手工特征 → 128 隐层 → 16 动作槽策略 + 价值 1。

    动作槽由动作类型映射（与 v74 policyModel 的 16 槽口径一致），不区分具体随从/手牌。
    """

    def __init__(self, state_dim: int = 20, n_slots: int = 16, hidden: int = 128):
        super().__init__()
        self.backbone = nn.Linear(state_dim, hidden)
        self.policy_head = nn.Linear(hidden, n_slots)
        self.value_head = nn.Linear(hidden, 1)

    def forward(self, batch: Dict[str, torch.Tensor]) -> Dict[str, torch.Tensor]:
        h = torch.relu(self.backbone(batch["base20"]))
        # 合法动作掩码按动作类型展开到槽位
        slot_of_type = batch["actions"][..., 0].long()
        B = slot_of_type.shape[0]
        slot_mask = torch.zeros(B, self.policy_head.out_features, device=h.device)
        slot_mask.scatter_(1, slot_of_type, 1.0)
        logits = self.policy_head(h)
        logits = logits.masked_fill(slot_mask == 0, -1e9)
        value_logits = self.value_head(h).squeeze(-1)
        return {"policyLogits": logits, "valueLogits": value_logits,
                "value": torch.sigmoid(value_logits)}


def count_parameters(model: nn.Module, only_trainable: bool = True) -> int:
    return sum(p.numel() for p in model.parameters() if p.requires_grad or not only_trainable)


def load_vocab() -> Dict:
    return json.loads((NET_DIR / "vocab.json").read_text(encoding="utf-8"))
