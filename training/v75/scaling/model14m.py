"""KAMIDAI v7.5+ · ~14M 参数策略-价值网络（对齐 HearthPilot 14M 参数量级）。

结构：
  · 卡牌嵌入 352 维：ID 嵌入 + 文本袋(256→352) + 属性(类型/种族/稀有度/费用/职业)嵌入融合
  · 序列编码：己方场面(7)+敌方场面(7)+己方手牌(10)+已打出历史(8)+全局状态 token = 33 tokens
    → 4 层 Transformer Encoder（d=352, heads=8, FFN=1408, pre-LN, GELU）
  · 指针式动作头：动作类型嵌入 64 + 源/目标卡牌表示 → 动作表示；状态 query 与动作双线性点积 + MLP 打分
  · 价值头：352→512→1
  · 辅助头：对手卡组后验（n_decks 类）+ 关键牌出现概率（8405 维多标签）
"""
from __future__ import annotations
from typing import Dict
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from pathlib import Path

NET_DIR = Path(__file__).resolve().parents[1] / 'net'  # training/v75/net

class CardEncoder14(nn.Module):
    def __init__(self, vocab: Dict, dim: int = 352):
        super().__init__()
        self.dim = dim; self.V = vocab['V']
        self.id_emb = nn.Embedding(self.V, dim, padding_idx=0)
        data = np.load(NET_DIR / 'cards.npz')
        self.register_buffer('bag', torch.from_numpy(data['bag']))
        self.register_buffer('type_idx', torch.from_numpy(data['type_idx']))
        self.register_buffer('race_idx', torch.from_numpy(data['race_idx']))
        self.register_buffer('rarity_idx', torch.from_numpy(data['rarity_idx']))
        self.register_buffer('cost_idx', torch.from_numpy(data['cost_idx']))
        self.register_buffer('class_idx', torch.from_numpy(data['class_idx']))
        K = vocab['textSlots']
        self.text_proj = nn.Linear(K, dim)
        self.type_emb = nn.Embedding(len(vocab['types']) + 1, 16)
        self.race_emb = nn.Embedding(len(vocab['races']) + 1, 16)
        self.rarity_emb = nn.Embedding(len(vocab['rarities']) + 1, 16)
        self.cost_emb = nn.Embedding(11, 16)
        self.class_emb = nn.Embedding(len(vocab['classes']) + 1, 16)
        self.attr_proj = nn.Linear(5 * 16, dim)
        self.fuse = nn.Linear(3 * dim, dim)
        self.norm = nn.LayerNorm(dim)

    def forward(self, cid: torch.Tensor) -> torch.Tensor:
        x = cid.long().clamp(0, self.V - 1)
        idv = self.id_emb(x); txt = self.text_proj(self.bag[x])
        attr = torch.cat([self.type_emb(self.type_idx[x]), self.race_emb(self.race_idx[x]),
                          self.rarity_emb(self.rarity_idx[x]), self.cost_emb(self.cost_idx[x]),
                          self.class_emb(self.class_idx[x])], dim=-1)
        return self.norm(self.fuse(torch.cat([idv, txt, self.attr_proj(attr)], dim=-1)))


class V75PlusNet(nn.Module):
    def __init__(self, vocab: Dict, n_decks: int, dim: int = 352, layers: int = 4, heads: int = 8,
                 ff: int = 1408, action_dim: int = 64, dropout: float = 0.1):
        super().__init__()
        self.dim = dim; self.V = vocab['V']; self.vocab = vocab
        self.card = CardEncoder14(vocab, dim)
        self.ent = nn.Sequential(nn.Linear(dim + 10, dim), nn.GELU(), nn.Linear(dim, dim))
        self.token_type = nn.Embedding(6, dim)  # 0 state,1 selfBoard,2 foeBoard,3 hand,4 played,5 unused
        self.pos = nn.Parameter(torch.randn(40, dim) * 0.02)
        self.state_cls = nn.Linear(19 + 8, dim)
        enc = nn.TransformerEncoderLayer(d_model=dim, nhead=heads, dim_feedforward=ff, dropout=dropout,
                                         activation='gelu', batch_first=True, norm_first=True)
        self.encoder = nn.TransformerEncoder(enc, num_layers=layers, enable_nested_tensor=False)
        self.final_norm = nn.LayerNorm(dim)
        # 指针动作头
        self.type_emb = nn.Embedding(len(vocab['actionTypes']) + 2, action_dim)
        self.act = nn.Sequential(nn.Linear(2 * dim + action_dim, dim), nn.GELU(), nn.Linear(dim, dim))
        self.state_q = nn.Linear(dim, dim)
        self.score_mlp = nn.Sequential(nn.Linear(3 * dim, dim), nn.GELU(), nn.Linear(dim, 1))
        # 价值与辅助头
        self.value_head = nn.Sequential(nn.Linear(dim, 512), nn.GELU(), nn.Linear(512, 1))
        self.value_drop = nn.Dropout(0.2)   # v7.6: 价值头正则，抑制全量训练后 vLL 过拟合
        self.deck_head = nn.Linear(dim, n_decks)
        self.bag_head = nn.Linear(dim, self.V)
        self.act_norm = nn.LayerNorm(dim)

    def _entity(self, cid, feats, ttype, pos0, B):
        rep = self.card(cid)                       # [B,S,D]
        x = self.ent(torch.cat([rep, feats], dim=-1))
        x = x + self.token_type.weight[ttype] + self.pos[pos0:pos0 + cid.shape[1]].unsqueeze(0)
        return x

    def forward(self, b: Dict[str, torch.Tensor]) -> Dict[str, torch.Tensor]:
        D = self.dim; B = b['hero'].shape[0]
        sb = b['selfBoard'][:, :7]; fb = b['foeBoard'][:, :7]; hand = b['hand'][:, :10]; played = b['played'][:, :8]
        def board_tok(t, tt, p0, mask):
            cid = t[..., 0]; feats = torch.cat([t[..., 1:3] / 10.0, t[..., 3:11]], dim=-1)
            return self._entity(cid, feats, tt, p0, B)
        sbt = board_tok(sb, 1, 1, b['selfBoardMask'][:, :7]); fbt = board_tok(fb, 2, 8, b['foeBoardMask'][:, :7])
        # 手牌：原 hand [B,10,5]: cid,cost,type,atk,hp
        hfeat = torch.zeros(B, 10, 10, device=hand.device, dtype=self.ent[0].weight.dtype)
        hfeat[..., 0:1] = hand[..., 1:2] / 10.0; hfeat[..., 1:2] = hand[..., 2:3] / 12.0
        hfeat[..., 2:3] = hand[..., 3:4] / 10.0; hfeat[..., 3:4] = hand[..., 4:5] / 10.0
        ht = self._entity(hand[..., 0], hfeat, 3, 15, B)
        pt = self.card(played) + self.token_type.weight[4] + self.pos[25:33].unsqueeze(0)
        # 全局状态 token：hero 19 + base20 前 8 维聚合（已标准化），避免直接泄漏额外手工特征
        st_in = torch.cat([b['hero'], b['base20'][:, :8] / 10.0], dim=-1)
        st = self.state_cls(st_in).unsqueeze(1) + self.token_type.weight[0] + self.pos[0]
        seq = torch.cat([st, sbt, fbt, ht, pt], dim=1)      # [B,33,D]
        mask = torch.cat([torch.ones(B, 1, device=seq.device, dtype=torch.bool),
                          b['selfBoardMask'][:, :7].bool(), b['foeBoardMask'][:, :7].bool(),
                          b['handMask'][:, :10].bool(), b['playedMask'][:, :8].bool()], dim=1)
        h = self.final_norm(self.encoder(seq, src_key_padding_mask=~mask))
        state = h[:, 0]
        # 动作打分
        acts = b['actions']; src = self.card(acts[..., 1]); tgt = self.card(acts[..., 2])
        te = self.type_emb(acts[..., 0].long().clamp(0, self.type_emb.num_embeddings - 1))
        ar = self.act_norm(self.act(torch.cat([src, tgt, te], dim=-1)))
        s = self.state_q(state).unsqueeze(1).expand(-1, ar.shape[1], -1)
        logits = (s * ar).sum(-1) / D ** 0.5 + self.score_mlp(torch.cat([s, ar, s * ar], dim=-1)).squeeze(-1)
        logits = logits.masked_fill(b['actMask'] == 0, -1e9)
        vl = self.value_head(self.value_drop(state)).squeeze(-1)
        return {'policyLogits': logits, 'valueLogits': vl, 'value': torch.sigmoid(vl),
                'deckLogits': self.deck_head(state), 'bagLogits': self.bag_head(state), 'state': state}


def count_params(m: nn.Module) -> int:
    return sum(p.numel() for p in m.parameters() if p.requires_grad)