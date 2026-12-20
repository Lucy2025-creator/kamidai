# KAMIDAI v7.5 发布报告

> 时间：2026-12-20。版本：7.5.0。范围：v7.5 四个子模块 + 扩产与 14M scaling。

## 交付摘要

1. **神经网络**：`training/v75/net/` 6.87M `V75Net`（卡牌嵌入 + DeepSets/注意力 + 指针动作头 + 价值头 + 卡组/牌袋辅助头），RTX 5080 CUDA 真训练，10 epochs/25.95s（7,504 samples/s），val 类型 CE 0.1711 vs baseline20 0.3332（Δ−0.1621，Top-1 +3.86pp），价值 0.6019 vs 0.5627（弱）。测试 `scripts/v75-net-test.py` 全过。详见 `docs/v75-neural-network.md`。
2. **14M 扩产模型**：`training/v75/scaling/` `V75PlusNet` 13,744,042 参数；数据扩到 **103,500 局 / 6,029,594 决策 / 69 npz / 5.77GB**；1M 子集 1 epoch：精确动作 Top-1 **94.62%**、类型 Top-1 **98.01%**、vLL **0.4714**，同数据 baseline20 为 90.86% / 0.5511；GPU util 90.8%（bench）。**L0 过，L1–L3 未开展**。详见 `docs/v75plus-scaling.md`、看板 `docs/v75-training-dashboard.md`。
3. **评测与闭环**：`scripts/v75-eval.mjs`、`v75-auto-loop.mjs`、PPO 真训练元素（GAE/clip/KL/value MSE）；1104 局/对手主评测：vs greedy 50.68% [0.4769,0.5358]，vs score 39.09% [0.3612,0.4186]（锚点代差已归因：0-ply vs 1-ply，非 bug）；闭环 round1 仅 8 局冒烟、门禁 undecided 不回灌。详见 `docs/v75-eval-and-loop.md`。
4. **数据/GPU reanalysis**：2000 局/16,809 决策 0 泄漏；三轮 Top-1 0.550/0.512/0.574，价值 logloss 0.632→0.728→0.814 恶化；权重 schema 与 JS 不兼容。详见 `docs/v75-data-reanalysis.md`。
5. **只读桌面助手**：`assistant-desktop/` WinForms .NET 10 单文件 exe（116MB），进程/窗口捕获 + 卡组解码 + 离线 OpenCV 识别 + 推理面板；4 合成帧识别 1.0000、测试通过；**本机无炉石客户端，真实捕获未实机验证**。详见 `assistant-desktop/README.md`、`docs/shots/assistant-desktop-app-*.png`。
6. **fast pipeline**：修复 winrate/status/base 计数 bug；1,696,000 局/604.6 gps 完成；本机物理上限约 750–800 gps，9,444 gps 不可达，已如实记录（`docs/v75-fast-pipeline.md`）。

## 诚实局限

- 14M 仅 1M×1 epoch 离线行为克隆；未做 L1/L2/L3 对局验收；100M 只给预算评估未实机训练。
- 6.87M/14M 价值目标来自 greedy 终局回报，噪声大；reanalysis 价值自举漂移；PPO 仅骨架/小样本。
- 评测对 score 39.09% 是旧 v6.5 锚点而非新网络强度。
- 桌面助手在无炉石客户端环境下仅合成帧验收。
- 训练数据/权重大文件（npz/pt/原始 obs）不入库，已在 `.gitignore` 忽略；本地保留可复算。