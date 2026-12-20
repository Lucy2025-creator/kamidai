#!/usr/bin/env python3
"""KAMIDAI v74 · 策略/价值网络 GPU 训练骨架（torch）。

与 v73 模型同维度：观测 20 维 → 隐藏 128 → 策略 16 + 价值 1。
设备选择：`--device auto` 时优先 CUDA（torch.cuda.is_available()），否则 CPU；
AMP / Tensor Core 仅在 CUDA 下启用（float16），DirectML EP 不参与训练反向传播。

训练闭环（骨架，供接入 on-policy 产线 / reanalysis）：
  1. 采样：SoloStone 对局产出 (公开观测, 搜索 visit 分布, 局面胜负, 合法动作掩码)。
  2. 回放：攒批后一次前向；策略头对齐 AZ 软标签（visit 分布），价值头对齐局面 z；
     梯度按全局范数裁剪；策略带熵正则；价值/策略分开学习率；L2 防过拟合。
  3. 导出：训练后 `--export-onnx` 导出 ONNX，供 training/v74/gpu/policy_server.py 批量前向。

本机现状（见 training/v74/env/gpu.json）：torch 2.15.0+cpu，CUDA wheel 因带宽未装上；
本脚本在 CUDA torch 环境就绪后可直接运行，本轮未产出训练 checkpoint，不伪造战绩/胜率。

用法：
  python training/v74/gpu/train_value_policy.py --device auto --epochs 5 --batch-size 256 \
      --out .tmp/v74-ckpt.pt --export-onnx .tmp/onnx/v74-mlp.onnx

数据格式（回放记录）：
  {"features": [20 floats], "policyTarget": [16 floats], "valueTarget": float, "legalMask": [16 0/1]}
"""
from __future__ import annotations

import argparse
import json
import os
from dataclasses import dataclass, field

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

STATE_DIM = 20
ACTION_DIM = 16
HIDDEN = 128


class PolicyValueNet(nn.Module):
    """20→128→(16,1)；与 v73 价值头/策略头形状兼容。"""

    def __init__(self, hidden: int = HIDDEN):
        super().__init__()
        self.backbone = nn.Linear(STATE_DIM, hidden)
        self.policy_head = nn.Linear(hidden, ACTION_DIM)
        self.value_head = nn.Linear(hidden, 1)
        for m in (self.backbone, self.policy_head, self.value_head):
            nn.init.kaiming_normal_(m.weight, nonlinearity="relu")
            nn.init.zeros_(m.bias)

    def forward(self, x: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        h = torch.relu(self.backbone(x))
        policy = self.policy_head(h)
        value = self.value_head(h).squeeze(-1)
        return policy, value


@dataclass
class Replay:
    features: list[np.ndarray] = field(default_factory=list)
    policy: list[np.ndarray] = field(default_factory=list)
    value: list[float] = field(default_factory=list)
    mask: list[np.ndarray] = field(default_factory=list)

    def add(self, rec: dict) -> None:
        self.features.append(np.asarray(rec["features"], dtype=np.float32))
        self.policy.append(np.asarray(rec["policyTarget"], dtype=np.float32))
        self.value.append(float(rec["valueTarget"]))
        self.mask.append(np.asarray(rec["legalMask"], dtype=np.float32))

    def __len__(self) -> int:
        return len(self.features)


def choose_device(name: str) -> torch.device:
    if name == "cuda":
        return torch.device("cuda")
    if name == "cpu":
        return torch.device("cpu")
    return torch.device("cuda" if torch.cuda.is_available() else "cpu")


def train_epoch(
    net: PolicyValueNet,
    replay: Replay,
    device: torch.device,
    epochs: int,
    batch_size: int,
    lr_policy: float,
    lr_value: float,
    entropy_coef: float,
    l2_coef: float,
    use_amp: bool,
) -> dict:
    opt = torch.optim.Adam(
        [
            {"params": net.backbone.parameters(), "lr": lr_policy},
            {"params": net.policy_head.parameters(), "lr": lr_policy},
            {"params": net.value_head.parameters(), "lr": lr_value},
        ],
        weight_decay=l2_coef,
    )
    scaler = torch.amp.GradScaler("cuda", enabled=use_amp and device.type == "cuda")
    n = len(replay)
    stats = {"epochs": epochs, "samples": n, "policyLoss": 0.0, "valueLoss": 0.0, "entropy": 0.0}
    idx = np.arange(n)
    for _ in range(epochs):
        np.random.shuffle(idx)
        for start in range(0, n, batch_size):
            bi = idx[start : start + batch_size]
            x = torch.from_numpy(np.stack([replay.features[i] for i in bi])).to(device)
            pt = torch.from_numpy(np.stack([replay.policy[i] for i in bi])).to(device)
            yv = torch.tensor([replay.value[i] for i in bi], dtype=torch.float32, device=device)
            mask = torch.from_numpy(np.stack([replay.mask[i] for i in bi])).to(device)

            opt.zero_grad()
            with torch.amp.autocast("cuda", enabled=use_amp and device.type == "cuda"):
                policy, value = net(x)
                policy_masked = policy.masked_fill(mask == 0, -1e9)
                logp = F.log_softmax(policy_masked, dim=-1)
                policy_loss = -(pt * logp).sum(dim=-1).mean()
                value_loss = F.mse_loss(value, yv)
                entropy = -(torch.exp(logp) * logp).sum(dim=-1).mean()
                loss = policy_loss + value_loss - entropy_coef * entropy

            scaler.scale(loss).backward()
            scaler.unscale_(opt)
            nn.utils.clip_grad_norm_(net.parameters(), max_norm=1.0)
            scaler.step(opt)
            scaler.update()

            stats["policyLoss"] += float(policy_loss)
            stats["valueLoss"] += float(value_loss)
            stats["entropy"] += float(entropy)
    steps = max(1, (n + batch_size - 1) // batch_size * epochs)
    stats = {k: round(v / steps, 6) if isinstance(v, float) else v for k, v in stats.items()}
    return stats


def export_onnx(net: PolicyValueNet, device: torch.device, path: str) -> None:
    """导出与 policy_server.py 同构的 ONNX（输入 [B,20]，输出 policy [B,16]、value [B,1]）。"""
    net.eval()
    dummy = torch.zeros(1, STATE_DIM, device=device)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    torch.onnx.export(
        net,
        dummy,
        path,
        input_names=["X"],
        output_names=["policy", "value"],
        dynamic_axes={"X": {0: "batch"}, "policy": {0: "batch"}, "value": {0: "batch"}},
        opset_version=18,
        dynamo=False,
    )


def main() -> None:
    ap = argparse.ArgumentParser(description="v74 策略/价值网络训练骨架")
    ap.add_argument("--device", choices=["auto", "cuda", "cpu"], default="auto")
    ap.add_argument("--epochs", type=int, default=5)
    ap.add_argument("--batch-size", type=int, default=256)
    ap.add_argument("--lr-policy", type=float, default=3e-4)
    ap.add_argument("--lr-value", type=float, default=1e-3)
    ap.add_argument("--entropy-coef", type=float, default=1e-2)
    ap.add_argument("--l2-coef", type=float, default=1e-5)
    ap.add_argument("--amp", action="store_true", help="CUDA 下启用 float16 AMP（Tensor Core）")
    ap.add_argument("--data", help="回放 JSONL（可选；缺省用空回放跑通管线）")
    ap.add_argument("--out", default=".tmp/v74-ckpt.pt")
    ap.add_argument("--export-onnx", default="")
    args = ap.parse_args()

    device = choose_device(args.device)
    print(f"[v74-train] device={device} cuda_available={torch.cuda.is_available()}")

    replay = Replay()
    if args.data and os.path.exists(args.data):
        with open(args.data, encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if line:
                    replay.add(json.loads(line))
    print(f"[v74-train] replay samples={len(replay)}")

    net = PolicyValueNet().to(device)
    if len(replay):
        stats = train_epoch(
            net, replay, device, args.epochs, args.batch_size,
            args.lr_policy, args.lr_value, args.entropy_coef, args.l2_coef, args.amp,
        )
        print(f"[v74-train] stats={stats}")
    else:
        print("[v74-train] 无回放数据：仅完成网络构造与设备绑定，未做参数更新。")

    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    torch.save({"state_dict": net.state_dict(), "stateDim": STATE_DIM, "actionDim": ACTION_DIM}, args.out)
    if args.export_onnx:
        export_onnx(net, device, args.export_onnx)
        print(f"[v74-train] ONNX exported -> {args.export_onnx}")


if __name__ == "__main__":
    main()

