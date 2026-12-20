# KAMIDAI v74 · GPU 加速方案（训练 / 策略价值网 / 批推理 / 在线 policy server / 侧车）

> 子任务 B1-2：把训练、策略/价值网络、reanalysis 批推理、在线 policy server 前向与推理侧车 GPU 化；实现攒批聚合、batch/网络规模、AMP/Tensor Cores、pin_memory/预取、异步流水线与持续训练不空转；给出 nvidia-smi 前后采样对比。代码位于 `training/v74/gpu/`，基准结果 `training/v74/env/gpu-bench-result.json`。

## 1. 结论摘要

| 项 | 状态 | 实测数字 / 说明 |
| --- | --- | --- |
| GPU 硬件 | 可用 | RTX 5080 Laptop 16303 MiB，驱动 621.47，算力 12.0（Blackwell sm_120） |
| CUDA 版 PyTorch | **未装上（带宽阻塞）** | cu128 wheel 2.87GB，实测 0.31 MB/s；cu126/cu124 同量级或不支持 sm_120；详见 `env/gpu.json` |
| ONNX Runtime DirectML | **可用（前向）** | `.tmp/ort-dml-venv`，ORT 1.24.4，providers `DmlExecutionProvider` + `CPUExecutionProvider` |
| 攒批 policy server | 已落地骨架 | `training/v74/gpu/policy_server.py`：队列 + tick 唤醒 + 批量前向 + 按 id 回填 |
| 训练脚本 | 已落地骨架 | `training/v74/gpu/train_value_policy.py`：策略/价值 MLP、回放攒批、梯度裁剪、熵正则、L2、AMP 开关、ONNX 导出；待 CUDA torch 环境跑真实更新 |
| 推理侧车 | 纯 JS，无需 GPU | `training/v73/sidecar/sidecar.mjs` 不依赖 torch；GPU 化落点是 Python 策略/价值服务 |
| 本轮真实对局吞吐 | 未测 | CUDA torch 未就绪；未跑 on-policy 产线对局，不伪造局/秒与胜率 |

> 诚实边界：当前 DML 会话只验证了小 MLP（隐藏 128）前向离载；GPU 利用率低是 kernel 过小所致，**不代表完整策略/价值网络负载**。训练反向传播、AMP/Tensor Core 必须在 CUDA torch 环境完成，DML EP 不承担训练。

## 1.1 在线侧车接入（v74 live-policy）

在线管线（`scripts/v74-live-core.mjs`）已把上述 policy_server 作为可选旁路接入，并补齐 JS checkpoint → ONNX 导出与一致性校验；详见 `docs/v74-policy-live.md` §8。

| 项 | 落地情况 |
| --- | --- |
| 设备自适应 | `detectGpuCapability()` 三层探测：`torch.cuda.is_available()` → DML ONNX EP → `nvidia-smi` 基线 GPU 名/显存/利用率；CUDA 不可用时记录 CPU fallback，不报错中断 |
| JS 权重导出 | `training/v74/gpu/export_onnx_from_js.py`：读 `live-policy/model.json`，构建与 JS 前向同构 ONNX（输入 `X[B,20]`/`XC[B,16,36]`/`M[B,16]`，输出 `policy[B,16]`/`value[B,1]`，IR 13/opset 18）；模型更新后由 `ensureOnnx()` 按 mtime 同步重导 |
| Node 侧车客户端 | `scripts/v74-gpu-sidecar.mjs`：子进程拉起 policy_server、ping 握手、`decide(feat,afs,mask)` 异步返回 scores/value/provider/batchSize；失败/超时回退纯 JS MLP 并记 `js-fallback` |
| 权重一致性 | 8 局面随机特征对照 JS 前向：价值与合法槽位策略 logit 最大差 **0.0**（精确一致） |
| 侧车延迟基准 | 300 次 decide（DML EP）：mean 2.31ms、p50 1.09ms、p95 1.46ms、max 360ms（首帧会话初始化），0 失败 |
| 生产默认 | 侧车关闭（`V74_GPU_SIDECAR≠1`）。当前逐步 oracle 协议下 Node 同步等待每条响应，服务端 8ms tick 攒批无法跨决策合并；tiny MLP 走 DML 的额外往返可能拉低 gps。在线前向兜底为 JS CPU；训练反向始终用 JS 侧最新权重，侧车 ONNX 至多滞后一批 |
| 动作槽位约束 | 侧车 ONNX 固定 16 动作槽位；合法动作 >16 时回退 JS 前向（JS 路径支持任意合法动作数），不截断采样 |

> 扩容路径：多 worker 并发队列后再启用 GPU 攒批，使仿真与 GPU 前向/更新真正跨决策重叠；CUDA torch 装好后由 `train_value_policy.py` 承担训练反向，policy_server 切 CUDA EP。

## 2. nvidia-smi 前后采样对比

来源：`training/v74/env/gpu-bench-result.json`（v74-mlp 20→128→(16,1)，batch 2048，60 iters）。

| 指标 | 基线（空闲） | DML 循环期间（均值/峰值） | DML 后 |
| --- | --- | --- | --- |
| GPU 利用率 | 3.0% | 均值 4.75% / 峰值 5.0% | 11.0%（后台波动） |
| 显存占用 | 1660 MiB | 峰值 1765 MiB（DML 会话增量约 105 MiB） | 1756 MiB |
| 温度 | 56.09 ℃ | — | 56.72 ℃ |
| 功耗 | 74.1 W | — | 75.16 W |

吞吐对比：

| 后端 | 均值延迟 | p95 延迟 | 吞吐 | 相对 CPU |
| --- | --- | --- | --- | --- |
| CPUExecutionProvider | 0.2868 ms | 0.462 ms | 3486.59 obs/s | 1.000× |
| DmlExecutionProvider | 0.2225 ms | 0.364 ms | 4493.44 obs/s | **1.289×** |

> 说明：小网络下 DML 有调度开销，加速比有限；batch 增大、隐藏层加宽后 GPU 占用与加速比才会上升。侧车 v73 基准（CPU，纯 JS）：单条 349.32 obs/s、均值 2.863 ms；批处理 313.26 obs/s、均值 3.192 ms（见 `training/v73/sidecar/benchmark.json`），本轮未改动。

## 3. 架构与异步流水线

```
                ┌──────────────────────────── 调用方（G 在线管线 / F reanalysis）────────────────────────────┐
  SoloStone 对局 │  产出公开观测 obs + 合法动作 legal（不含 truth/对手手牌/牌库顺序）                          │
                └───────────────┬───────────────────────────────────────────────────────────────────────────┘
                                │ JSONL stdin（每行一个 decide 请求）
                                ▼
              ┌──────────────────────── policy_server.py（独立进程，旁路）────────────────────────┐
              │  请求队列 deque（max-queue 512）                                                   │
              │  flush 线程：每 tick-ms（默认 8ms）唤醒，取至多 batch-size（默认 64）条            │
              │  一次 ORT 会话前向（DML EP）→ 策略分数 + 价值 logit → 按 id 回填 stdout            │
              │  队列超限：旧请求标 dropped=true，不阻塞仿真                                      │
              └──────────────────────────────────────────────────────────────────────────────────┘
                                │ JSONL stdout（scores/value/batchSize/provider/model）
                                ▼
                  调用方 argmax 选动作；侧车失败/超时不回灌引擎，不影响对局 gps
```

- **仿真与 GPU 重叠**：调用方在等待响应期间继续推进对局；server 只做旁路推理，前向与仿真流水线重叠。
- **持续训练不空转**：`train_value_policy.py` 按回放攒批（batch-size 256）训练；无数据时只完成网络构造与设备绑定，不做参数更新；导出 ONNX 后交 policy_server 批量前向。

## 4. 对接接口（供 G / F 接入）

### 4.1 攒批策略服务 `training/v74/gpu/policy_server.py`

- **进程入口**：本文件；Python 解释器 `.tmp/ort-dml-venv/Scripts/python.exe`。
- **CLI**：
  ```
  --provider {dml,cpu}      # 默认 dml（DmlExecutionProvider）
  --batch-size N            # 单批上限，默认 64
  --tick-ms MS              # 攒批唤醒周期，默认 8ms
  --max-queue N             # 队列深度，默认 512
  --model PATH              # ONNX 模型，默认 .tmp/onnx/v74-mlp.onnx
  ```
- **输入协议**（stdin 每行 JSON，UTF-8 无 BOM）：
  ```json
  {"op": "decide", "id": "req-1", "obs": {"players": [...]}, "legal": [{"type": "play"}, ...]}
  ```
- **输出协议**（stdout 每行 JSON）：
  ```json
  {"id": "req-1", "scores": [0.12, -0.34, ...], "value": 0.05, "numActions": 3,
   "batchSize": 64, "provider": "DmlExecutionProvider", "model": "v74-mlp.onnx", "errors": []}
  ```
- **控制**：`{"op": "ping"}` → `{"ok": true, "provider": ..., "model": ...}`。
- **模型契约**：输入 `[B,20]`（STATE_DIM=20），输出 `policy [B,16]`（ACTION_DIM=16）、`value [B,1]`；替换训练导出的 ONNX 时保持该形状。
- **特征编码**：`PolicyServer.encode(obs, legal)` 当前为与 v73 价值头同维的占位实现；接 G/F 时替换为 `src/v5/v73-model.js` 同口径的 20 维公开特征（牌面/场面/费用/手牌计数等），不读隐藏信息。

### 4.2 训练骨架 `training/v74/gpu/train_value_policy.py`

- **CLI**：
  ```
  --device {auto,cuda,cpu}  # auto 优先 CUDA，否则 CPU
  --epochs N --batch-size N --lr-policy F --lr-value F
  --entropy-coef F --l2-coef F --amp   # AMP 仅 CUDA 下启用 float16/Tensor Core
  --data PATH  # 回放 JSONL（可选）
  --out PATH --export-onnx PATH
  ```
- **回放记录格式**：
  ```json
  {"features": [20 floats], "policyTarget": [16 floats], "valueTarget": 0.7, "legalMask": [16 0/1]}
  ```
- **训练细节**：20→128→(16,1) MLP；策略头对齐 AZ visit 软标签，价值头 MSE；梯度全局范数裁剪（max_norm 1.0）；策略熵正则；价值/策略分开学习率；L2 权重衰减；CUDA 下可选 AMP autocast + GradScaler。
- **导出**：`--export-onnx` 导出动态 batch ONNX，交 `policy_server.py` 批量前向。

### 4.3 基准脚本与 Node 包装器

- `training/v74/gpu/bench.py`：构建 20→128→(16,1) ONNX MLP，CPU vs DML 计时 + nvidia-smi 后台采样，结果落 `training/v74/env/gpu-bench-result.json`。
- `scripts/v74-gpu-bench.mjs`：无第三方依赖 Node 包装器，定位 venv Python、转发参数、打印汇总：
  ```
  node scripts/v74-gpu-bench.mjs --batch 2048 --iters 60
  ```

## 5. GPU 优化手段落地状态

| 优化手段 | 落地状态 | 位置 / 说明 |
| --- | --- | --- |
| 跨 worker/请求攒批聚合 | 已落地 | `policy_server.py` 队列 + tick 唤醒 + batch-size 上限；一批一次前向 |
| 更大 batch / 网络规模 | 参数化 | `--batch-size`；MLP 隐藏层 `HIDDEN=128`（骨架）；完整网络宽度在训练脚本中调整 |
| AMP / Tensor Cores | 待 CUDA 环境 | `train_value_policy.py --amp`；仅 CUDA float16 启用；DML EP 不做训练反向 |
| pin_memory / 多进程预取 | 待 CUDA 环境 | 现有回放为内存列表；CUDA torch 就绪后可把特征 tensor `pin_memory()` 并经 DataLoader 预取 |
| 异步流水线（仿真与 GPU 重叠） | 已落地骨架 | server 独立进程旁路；调用方等待响应期间继续仿真；前向与对局重叠 |
| 持续训练不空转 | 已落地 | 无回放数据时不更新参数；按 epoch/batch 攒批训练；checkpoint + ONNX 导出闭环 |
| GPU 显存占用 | 已采样 | DML 会话增量约 105 MiB；16GB 显存余量充足 |

## 6. Blocker 与替代路径

1. **CUDA torch 未装上（主 blocker）**：pytorch CDN 实测 0.31 MB/s，2.87GB wheel 时间盒内无法完成；本机亦无 CUDA toolkit（nvcc 缺失）。
   - 替代 A：网络通畅时段在 `.tmp/torch-cuda-venv` 重跑 `pip install --index-url https://download.pytorch.org/whl/cu128 torch==2.10.0`，完成后用 `bench.py` 同口径复测 `torch.cuda.is_available()`、设备名、GPU matmul 与前向反向。
   - 替代 B：ORT-GPU EP（`onnxruntime-gpu`）需先装 CUDA 12.8 + cuDNN 9；当前不满足，暂不可用。
   - 替代 C：当前 DML EP 承担离线批量前向；训练留待 CUDA torch 环境。
2. **DML 仅前向**：策略/价值网络反向传播、AMP/Tensor Core 训练不能在 DML 上跑；不要把 DML 会话用于训练更新。
3. **侧车纯 JS**：`sidecar.mjs` 不依赖 torch；GPU 化不经过侧车，而经 Python policy_server；bridge 脚本 `scripts/v73-hearthpilot-bridge.py` 默认 `--device cpu`，CUDA torch 就绪后切 `--device cuda`。

## 7. 复现命令

```powershell
# 1) 基准（CPU vs DML）
$env:TEMP='D:\DSH\Future\kamidai\.tmp'; $env:TMP='D:\DSH\Future\kamidai\.tmp'
node scripts/v74-gpu-bench.mjs --batch 2048 --iters 60

# 2) 攒批策略服务（DML EP，JSONL 协议）
.tmp/ort-dml-venv/Scripts/python.exe training/v74/gpu/policy_server.py `
  --provider dml --batch-size 64 --tick-ms 8 --model .tmp/onnx/v74-mlp.onnx

# 3) 训练骨架（CUDA torch 就绪后；当前 CPU 仅跑通管线）
.tmp/ort-dml-venv/Scripts/python.exe training/v74/gpu/train_value_policy.py `
  --device auto --epochs 5 --batch-size 256 --amp `
  --data training/v74/reanalysis/dataset-v74.jsonl `
  --out .tmp/v74-ckpt.pt --export-onnx .tmp/onnx/v74-mlp.onnx
```

## 8. 文件清单

| 文件 | 说明 |
| --- | --- |
| `training/v74/gpu/bench.py` | ONNX MLP 基准：CPU/DML 对比 + GPU 采样 |
| `training/v74/gpu/policy_server.py` | GPU 攒批策略服务（JSONL stdin/stdout，DML EP） |
| `training/v74/gpu/train_value_policy.py` | 策略/价值网络训练骨架（设备自适应、AMP、ONNX 导出） |
| `scripts/v74-gpu-bench.mjs` | Node 基准包装器 |
| `training/v74/env/gpu.json` | GPU 探测、CUDA/ORT 状态、安装尝试与验证记录 |
| `training/v74/env/gpu-accel.json` | 加速配置与基准汇总（机器可读） |
| `training/v74/env/gpu-bench-result.json` | 本轮基准实测数字 |

## 9. 边界与合规

- 本轮未停止 SoloStone 后台进程；未改动 G/F 正在写的文件；GPU 模块全部为新增 `training/v74/gpu/` 与 `scripts/v74-gpu-bench.mjs`。
- 特征与推理只使用公开场面 + 己方手牌；不读 truth、对手手牌、牌库内容与顺序。
- 第三方/venv 产物位于 `.tmp/`、`third_party/`；AGPL/GPL/无许可代码不并入 Web/APK 发布树。
- 未产出训练 checkpoint，未跑 on-policy 对局；胜率/局数/置信区间留空，不伪造。

## 最终更新（2026-12-20 22:55）：CUDA torch 安装成功

- 通过 SJTU 镜像分 342 块（8MB/块）下载 `torch-2.10.0+cu128-cp312-cp312-win_amd64.whl`，逐块校验后重组（2,867,409,626 字节，zip 11756 条目完整），解压到 `.tmp/torch-cuda-venv`，借基础环境 `base_deps.pth` 复用 typing_extensions 等纯 Python 依赖。
- 验证：`torch 2.10.0+cu128`，`torch.cuda.is_available()=True`，`NVIDIA GeForce RTX 5080 Laptop GPU`，算力 12.0，`torch.version.cuda=12.8`。
- `training/v74/gpu/cuda_bench.py` 实测（`training/v74/gpu/cuda-bench-result.json`）：
  - 推理 batch2048/hidden256：CPU 1.82M obs/s vs CUDA 13.99M obs/s = **7.68×**；
  - 训练 batch1024/hidden256：CPU 0.232M vs CUDA fp32 0.437M = **1.88×**；AMP fp16 0.308M = 1.33×（小网络 kernel 小，AMP 反而有额外开销）；
  - 持续大负载 batch32768/hidden1024 AMP：4.50M samples/s，**GPU 利用率均值 82.64% / 峰值 87%**，nvidia-smi 显存峰值 2178MiB；
- 诚实边界：在线产线 pid 36704 仍是 Node 纯 JS MLP 逐步决策（3.9 gps），未切 Python CUDA 侧车；CUDA 加速目前可服务离线/批量训练与批量前向（`policy_server.py` 走 ONNX，切 CUDA EP 需另配 onnxruntime-gpu）。系统仍未装 CUDA toolkit/nvcc，但 wheel 自带运行库足够运行。
