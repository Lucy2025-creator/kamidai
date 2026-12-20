#!/usr/bin/env python3
"""KAMIDAI v7.5 · 网络验收测试脚本。

校验项：
  1. 权重可加载，模型前向输出形状正确（策略 logits / 价值 / 卡组后验 / 牌袋）；
  2. 可训练参数量 ≥ 1,000,000；
  3. metrics.json / ablation.json 存在且关键字段齐全；
  4. PPO 智能体 act 与 Gumbel/PUCT 选择器可运行（骨架冒烟）。

用法（CUDA torch 环境）：
  .tmp/torch-cuda-venv/Scripts/python.exe scripts/v75-net-test.py
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import torch  # noqa: E402

from training.v75.net import data as D  # noqa: E402
from training.v75.net.model import V75Net, count_parameters  # noqa: E402
from training.v75.net.ppo import GumbelSelector, PUCTSearch, PPOAgent  # noqa: E402

WEIGHT = ROOT / "training" / "v75" / "net" / "weights" / "v75.pt"
METRICS = ROOT / "training" / "v75" / "net" / "metrics.json"
ABLATION = ROOT / "training" / "v75" / "net" / "ablation.json"
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"


def make_batch() -> dict:
    """优先取一条真实示例；缺失时构造合成批次。"""
    ex_path = ROOT / "training" / "v75" / "data" / "examples.jsonl"
    if ex_path.exists():
        line = ex_path.read_text(encoding="utf-8").splitlines()[0]
        raw = json.loads(line)
        vocab = json.loads((ROOT / "training" / "v75" / "net" / "vocab.json").read_text("utf-8"))
        decks = json.loads(METRICS.read_text("utf-8"))["dataset"]["decks"]
        ds = D.V75Dataset([raw], vocab, decks)
        return D.collate([ds[0]])
    raise SystemExit("examples.jsonl 不存在，无法构造真实批次（请先运行 build_data）")


def main() -> int:
    failures = []

    # 1. 加载权重并前向
    ckpt = torch.load(WEIGHT, map_location=DEVICE, weights_only=False)
    net = V75Net(ckpt["vocab"], n_decks=len(ckpt["decks"])).to(DEVICE)
    net.load_state_dict(ckpt["state_dict"])
    net.eval()

    batch = {k: (v.to(DEVICE) if torch.is_tensor(v) else v) for k, v in make_batch().items()}
    with torch.no_grad():
        out = net(batch)

    B, A = batch["actions"].shape[0], batch["actions"].shape[1]
    expected = {
        "policyLogits": (B, A), "value": (B,),
        "deckLogits": (B, len(ckpt["decks"])), "bagLogits": (B, ckpt["vocab"]["V"]),
    }
    for key, shape in expected.items():
        if tuple(out[key].shape) != shape:
            failures.append(f"{key} 形状 {tuple(out[key].shape)} != 期望 {shape}")

    # 2. 参数量
    n_params = count_parameters(net)
    print(f"[test] 参数量 = {n_params:,}  (要求 ≥1,000,000)")
    if n_params < 1_000_000:
        failures.append(f"参数量 {n_params} < 1,000,000")

    # 3. 指标/消融文件
    for p in (METRICS, ABLATION):
        if not p.exists():
            failures.append(f"缺失产物 {p.name}")
    if METRICS.exists():
        m = json.loads(METRICS.read_text("utf-8"))
        for key in ("comparison", "throughput", "gpu", "parameters", "curve"):
            if key not in m:
                failures.append(f"metrics.json 缺字段 {key}")
        comp = m["comparison"]
        for key in ("v75_action", "v75_type", "baseline20_type"):
            if key not in comp:
                failures.append(f"comparison 缺 {key}")

    # 4. PPO / 搜索骨架冒烟
    agent = PPOAgent(net, torch.device(DEVICE))
    idx, logp, value = agent.act(batch, sample=False)
    if idx.shape != (B,) or value.shape != (B,):
        failures.append("PPOAgent.act 输出形状异常")
    gumbel = GumbelSelector(k=1)
    g = gumbel.select(out["policyLogits"], batch["actMask"])
    if g.shape != (B, 1):
        failures.append("GumbelSelector 输出形状异常")
    search = PUCTSearch(agent, budget=4)
    root = search.run(batch)
    if not root.children:
        failures.append("PUCTSearch 未生成子节点")

    # 价值落在 [0,1]
    if not torch.all((out["value"] >= 0) & (out["value"] <= 1)):
        failures.append("价值头输出超出 [0,1]")

    if failures:
        print("[test] 失败：")
        for f in failures:
            print("  -", f)
        return 1
    print("[test] 全部通过：前向形状 / 参数量 / 指标产物 / PPO 与搜索骨架正常。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
