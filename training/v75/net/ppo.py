"""KAMIDAI v7.5 · 在线 RL/PPO 微调骨架 + Gumbel/PUCT 搜索目标接口。

状态（诚实标注）：
  · 本模块是可运行的骨架与接口定义，**未进行 on-policy 强化训练**；
    权重来自 training/v75/net/weights/v75.pt 的行为克隆 + 价值监督结果。
  · 环境回调用 `EnvHook` 抽象：`step(action) -> obs, reward, done`，
    接入 HsSim/SoloStone 对局后即可按 `PPOAgent.update(rollout)` 完成策略梯度闭环。
  · 搜索接口提供 PUCT（AlphaZero 式先验-访问量平衡）与 Gumbel Top-k 两种选择器，
    先验/价值由 v75 网络给出。

用法（骨架演示）：
  from training.v75.net.ppo import PPOAgent, PUCTSearch, GumbelSelector
  agent = PPOAgent.load("training/v75/net/weights/v75.pt", device="cuda")
"""
from __future__ import annotations

import json
import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Protocol, Tuple

import torch
import torch.nn.functional as F

from .model import V75Net, load_vocab

NET_DIR = Path(__file__).resolve().parent
WEIGHT_DIR = NET_DIR / "weights"


class EnvHook(Protocol):
    """对局环境接口（接入 HsSim/SoloStone 时实现）。"""

    def reset(self) -> Dict: ...
    def step(self, action_idx: int) -> Tuple[Dict, float, bool]: ...


@dataclass
class Rollout:
    """一局/一批交互轨迹的存根（on-policy 采集后填入）。"""

    obs: List[Dict] = field(default_factory=list)
    actions: List[int] = field(default_factory=list)
    logprobs: List[float] = field(default_factory=list)
    values: List[float] = field(default_factory=list)
    rewards: List[float] = field(default_factory=list)
    dones: List[bool] = field(default_factory=list)


class PPOAgent:
    """PPO 策略-价值智能体：网络前向 +  clipped objective 更新。"""

    def __init__(self, net: V75Net, device: torch.device,
                 clip_ratio: float = 0.2, value_coef: float = 0.5,
                 entropy_coef: float = 0.01, lr: float = 5e-5):
        self.net = net.to(device)
        self.device = device
        self.clip_ratio = clip_ratio
        self.value_coef = value_coef
        self.entropy_coef = entropy_coef
        self.opt = torch.optim.AdamW(net.parameters(), lr=lr, weight_decay=1e-4)

    @classmethod
    def load(cls, weight_path: Path | str, device: str = "cuda") -> "PPOAgent":
        ckpt = torch.load(weight_path, map_location=device, weights_only=False)
        vocab = ckpt["vocab"]
        net = V75Net(vocab, n_decks=len(ckpt["decks"]))
        net.load_state_dict(ckpt["state_dict"])
        return cls(net, torch.device(device))

    @torch.no_grad()
    def act(self, batch: Dict[str, torch.Tensor], sample: bool = True
            ) -> Tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        """返回动作索引、对数概率、价值；batch 为 collate 后的张量化观测。"""
        self.net.eval()
        out = self.net(batch)
        probs = torch.softmax(out["policyLogits"], dim=-1)
        if sample:
            idx = torch.multinomial(probs, 1).squeeze(1)
        else:
            idx = probs.argmax(1)
        logp = torch.log(probs.gather(1, idx.unsqueeze(1)).squeeze(1) + 1e-10)
        return idx, logp, out["value"]

    def evaluate_actions(self, batch: Dict[str, torch.Tensor], actions: torch.Tensor
                         ) -> Dict[str, torch.Tensor]:
        """供 PPO 回填：给定观测与动作，重算 logprob/价值/熵。"""
        out = self.net(batch)
        logp = F.log_softmax(out["policyLogits"], dim=-1)
        new_logp = logp.gather(1, actions.unsqueeze(1)).squeeze(1)
        entropy = -(torch.exp(logp) * logp).sum(-1).mean()
        return {"logprob": new_logp, "value": out["value"], "entropy": entropy}

    def update(self, rollout: Rollout, old_logprobs: torch.Tensor,
               returns: torch.Tensor, batch: Dict[str, torch.Tensor]) -> Dict[str, float]:
        """PPO clipped objective 一步更新（骨架；rollout 由 on-policy 采集）。"""
        self.net.train()
        ev = self.evaluate_actions(batch, torch.tensor(rollout.actions, device=self.device))
        ratio = torch.exp(ev["logprob"] - old_logprobs.to(self.device))
        advantage = returns.to(self.device) - ev["value"].detach()
        surr1 = ratio * advantage
        surr2 = torch.clamp(ratio, 1 - self.clip_ratio, 1 + self.clip_ratio) * advantage
        policy_loss = -torch.min(surr1, surr2).mean()
        value_loss = F.mse_loss(ev["value"], returns.to(self.device))
        loss = policy_loss + self.value_coef * value_loss - self.entropy_coef * ev["entropy"]

        self.opt.zero_grad()
        loss.backward()
        torch.nn.utils.clip_grad_norm_(self.net.parameters(), 1.0)
        self.opt.step()
        return {"policyLoss": float(policy_loss), "valueLoss": float(value_loss),
                "entropy": float(ev["entropy"]), "ratioMean": float(ratio.mean())}


# --------------------------------------------------------------------------- #
# 搜索接口：PUCT / Gumbel Top-k
# --------------------------------------------------------------------------- #
@dataclass
class PUCTNode:
    prior: float
    action: int
    parent: Optional["PUCTNode"] = None
    children: Dict[int, "PUCTNode"] = field(default_factory=dict)
    visit: int = 0
    value_sum: float = 0.0

    @property
    def q(self) -> float:
        return self.value_sum / self.visit if self.visit else 0.0


def puct_select(node: PUCTNode, c: float = 1.25) -> int:
    """PUCT 选择：Q + c·P·sqrt(N_parent)/(1+N_child)。"""
    n_parent = node.visit
    best_a, best_score = -1, -math.inf
    for a, child in node.children.items():
        score = child.q + c * child.prior * math.sqrt(n_parent) / (1 + child.visit)
        if score > best_score:
            best_score, best_a = score, a
    return best_a


class PUCTSearch:
    """在网络先验驱动下做有限预算 PUCT 展开（骨架，rollout 评估接环境价值）。"""

    def __init__(self, agent: PPOAgent, c: float = 1.25, budget: int = 16):
        self.agent = agent
        self.c = c
        self.budget = budget

    def run(self, batch: Dict[str, torch.Tensor], root: Optional[PUCTNode] = None) -> PUCTNode:
        with torch.no_grad():
            out = self.agent.net(batch)
            prior = torch.softmax(out["policyLogits"], dim=-1).squeeze(0).detach().cpu().numpy()
        if root is None:
            root = PUCTNode(prior=1.0, action=-1)
        for a, p in enumerate(prior):
            root.children[a] = PUCTNode(prior=float(p), action=a, parent=root)
        for _ in range(self.budget):
            a = puct_select(root, self.c)
            # 展开/回传需环境钩子；骨架处仅累计访问量，等待接入 EnvHook
            root.children[a].visit += 1
        return root


class GumbelSelector:
    """Gumbel Top-k 选择：score = log π + Gumbel(0)，按分数取前 k。"""

    def __init__(self, k: int = 1, seed: Optional[int] = None):
        self.k = k
        self.g = torch.Generator().manual_seed(seed) if seed is not None else None

    def select(self, logits: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
        masked = logits.masked_fill(mask == 0, -1e9)
        gumbel = -torch.log(-torch.log(
            torch.rand(masked.shape, device=masked.device, generator=self.g) + 1e-10) + 1e-10)
        scores = masked + gumbel
        return scores.topk(min(self.k, scores.shape[-1]), dim=-1).indices
