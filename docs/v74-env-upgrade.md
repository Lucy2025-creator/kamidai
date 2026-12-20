# KAMIDAI v74 环境补齐报告（GPU / CUDA / WSL / Docker / 编译链）

> 子任务 B1：探测本机 GPU、CUDA、WSL、Docker、MSVC/MinGW/CMake/Java 等工具链；记录哪些具备、哪些缺少、如何补齐；CUDA PyTorch 安装尝试与结果如实落盘。结构化清单见 `training/v74/env/toolchains.json`、`training/v74/env/gpu.json`。

## 1. 结论摘要

| 类别 | 状态 | 关键事实（本机实测） |
| --- | --- | --- |
| NVIDIA GPU | 具备 | RTX 5080 Laptop GPU，16303 MiB，驱动 621.47，算力 12.0（Blackwell sm_120） |
| CUDA Toolkit (nvcc) | **缺失** | `nvcc not found`；`C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA` 不存在；仅有显卡驱动 |
| PyTorch CUDA 版 | **未装上（带宽阻塞）** | 基础 Py312 为 torch 2.15.0+cpu，`cudaAvailable=false`；cu128 wheel 2.87GB，实测 0.31 MB/s，时间盒内无法完成 |
| ONNX Runtime GPU 路径 | **部分具备** | 基础环境 ORT 1.32.0 仅 CPU/Azure provider；隔离 venv `.tmp/ort-dml-venv` 装 onnxruntime-directml 1.24.4，可用 DmlExecutionProvider（DX12 离载，不经 CUDA toolkit） |
| .NET | 具备 | SDK 10.0.402（`.tmp\dotnet-sdk`）；运行时仅 net10.0，无 netcoreapp2.0/2.1/3.1 |
| Rust/Cargo | 具备 | rustc 1.96.0 / cargo 1.96.0 |
| CMake | 具备 | 4.4.4（但缺编译器后端） |
| MSVC `cl` | **缺失** | PATH 无 cl；vswhere 无已装 Visual Studio；两个 VS 程序目录为空 |
| MinGW GCC/g++ | **缺失** | gcc/g++/clang 均 not recognized |
| JDK（java/javac） | **缺失** | 无 JAVA_HOME；Maven、Gradle 均缺 |
| Go | **缺失** | 未装工具链 |
| WSL | 部分 | 默认版本 2；`wsl -l -v` 显示**没有已安装的分发** |
| Docker | **缺失** | docker 命令 not recognized |
| Node | 具备 | v22.23.2 / npm 10.9.8 |
| 包管理器 | winget 1.30.320 具备；Chocolatey、Conda 缺失 |

> 本轮**没有**自动安装 VS Build Tools / JDK / Docker 等重型工具链（体积大、可能触发重启）；下列命令在网络通畅时段按需执行即可。所有 venv/第三方产物位于 `.tmp/` 与 `third_party/`，不进 git 历史与发布树。

## 2. GPU / CUDA 实测记录

### 2.1 nvidia-smi 探测

- 名称：`NVIDIA GeForce RTX 5080 Laptop GPU`
- 显存：16303 MiB；驱动：621.47；算力：12.0（sm_120，Blackwell 架构）
- 探测时刻基线：GPU 利用率 3%，显存 1865 MiB，温度 55.5℃，功耗 72.5 W（桌面/浏览器后台占用，非本项目负载）

### 2.2 现有 Python / torch

| 环境 | Python | torch | CUDA |
| --- | --- | --- | --- |
| 基础 Py312（`C:\Users\Admir\AppData\Local\Programs\Python\Python312`） | 3.12.10 | 2.15.0+cpu | `torch.cuda.is_available()=false` |
| 默认 PATH `python` | 3.13.16 | 未安装 torch | — |
| `.tmp/torch-cuda-venv` | 3.12.10 | 未装上（下载未完成） | 无 torch 残留 |

基础 Py312 另有：onnxruntime 1.32.0（providers: AzureExecutionProvider, CPUExecutionProvider）、numpy 2.5.4、fireplace 0.1.0a1（editable，指向 `D:\Codex\Work\HearthstoneAgent\engine`）；无 tensorflow / xgboost。

### 2.3 CUDA PyTorch 安装尝试（逐级索引核查）

**目标**：独立 venv `.tmp/torch-cuda-venv`，不破坏基础 Python。

- 命令：
  ```powershell
  python -m venv .tmp/torch-cuda-venv
  .tmp/torch-cuda-venv/Scripts/python.exe -m pip install `
    --index-url https://download.pytorch.org/whl/cu128 torch==2.10.0
  ```
- wheel：`torch-2.10.0+cu128-cp312-cp312-win_amd64.whl`，**2867.4 MB**。
- 网络实测：对 `download-r2.pytorch.org` 做 20MB Range GET，65.5 s 完成，**0.31 MB/s**；整包估算约 **154 分钟**，超出 v74 时间盒。
- 备选索引核查：
  - **cu126**：存在 torch 2.6.0–2.14.1 cp312 win_amd64 wheel，体积同属 2.5GB+ 量级，带宽下同样不可完成。
  - **cu124**：存在 torch 2.4.0–2.6.0 cp312 win wheel；cu124 官方不支持 Blackwell sm_120，即使装成也可能无法起 CUDA kernel，不推荐。
- **结果**：blocked-by-bandwidth。CUDA wheel 未安装成功；无需回滚（venv 内无 torch 残留）；基础环境 CPU torch 保持原样。
- 本机未装 CUDA toolkit（nvcc 缺失），因此 **ORT-GPU EP 同样不可用**：onnxruntime-gpu 需要系统 CUDA 12 + cuDNN 运行时，当前不满足。

### 2.4 可用的 GPU 离载路径：ONNX Runtime DirectML

- 隔离 venv：`.tmp/ort-dml-venv`（`--system-site-packages` 继承 numpy/protobuf/sympy/flatbuffers/packaging；onnx 1.24.0、ml_dtypes 0.7.0、onnxruntime-directml 1.24.4 离线装入）。
- 可用 provider：`DmlExecutionProvider`、`CPUExecutionProvider`。
- 原理：DirectML 经 DX12 在 RTX 5080 上离载，**不依赖 CUDA toolkit**；仅做前向推理，反向训练不在 DML 上执行。
- 基准结果（20→128→(16,1) MLP，batch 2048，60 iters）：
  - CPU：3486.59 obs/s，均值 0.2868 ms，p95 0.462 ms
  - DML：4493.44 obs/s，均值 0.2225 ms，p95 0.364 ms
  - DML/CPU 加速 **1.289×**；DML 循环 GPU 利用率均值 4.75% / 峰值 5%，显存峰值 1765 MiB（基线 1660）
  - 说明：MLP 隐藏层仅 128，kernel 很小，GPU 利用率低属预期；完整策略/价值网络负载见 `docs/v74-gpu-acceleration.md`。
- 结果文件：`training/v74/env/gpu-bench-result.json`；基准脚本：`training/v74/gpu/bench.py`；Node 包装器：`scripts/v74-gpu-bench.mjs`。

## 3. 编译链现状与补齐路径

### 3.1 可直接构建的工程

- **.NET（net10.0）**：SDK 10.0.402 可用；旧 `netcoreapp2.0/2.1/3.1` 工程离线仍无法直接构建（缺对应运行时/ref pack），需补运行时或将实验工程重定向到受支持 TFM（仅限 `.tmp` 离线实验）。
- **Rust**：rustc/cargo 1.96.0 就绪；注意 v73 记录的“沙箱内 cargo→rustc 子进程编译阶段停滞”问题，需在非沙箱 Windows 环境复核。

### 3.2 缺失后端与补齐命令（winget）

| 缺失组件 | 用途 | 补齐命令（网络通畅时段执行） |
| --- | --- | --- |
| MSVC Build Tools | C++ 编译后端（cl） | `winget install Microsoft.VisualStudio.2022.BuildTools --override "--add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"` |
| LLVM-MinGW | 备选 C/C++ 后端（clang/g++） | `winget install MartinStorsjo.LLVM-MinGW`（或 WinLibs UCRT 压缩包解压后加入 PATH） |
| JDK 21 | Java 编译运行 | `winget install EclipseAdoptium.Temurin.21.JDK` |
| Maven | Java 构建 | `winget install Apache.Maven` |
| Gradle | Java 构建 | `winget install Gradle.Gradle` |
| Go | Go 工程编译 | `winget install GoLang.Go` |
| CUDA Toolkit | ORT-GPU EP / CUDA torch 运行时 | `winget install Nvidia.CUDA`（12.8/13），另按 NVIDIA 文档装 cuDNN 9；Blackwell sm_120 需 CUDA 12.8+ |
| WSL 分发 | Linux 环境 / Docker 后端 | `wsl --install -d Ubuntu-24.04`（可能需启用可选组件并重启） |
| Docker Desktop | 容器 | `winget install Docker.DockerDesktop`（WSL2 后端；先装 WSL 分发） |

### 3.3 编译就绪度判定

- C++ 工程：**不可编译**（缺 cl/g++/clang，CMake 无法生成后端）。
- Java 工程：**不可编译**（缺 JDK/Maven/Gradle）。
- Go 工程：**不可编译**（缺工具链）。
- .NET 工程：net10.0 可构建；旧框架工程受 EOL TFM 阻碍。
- Rust 工程：工具链就绪，子进程阻塞问题待复核。

## 4. 本轮实际执行的探测与命令

- `nvidia-smi` / `nvidia-smi --query-gpu=...`：GPU 名称、显存、驱动、算力、基线利用率/显存/温度/功耗。
- Python：`python --version`；Py312 `pip list`；torch/onnxruntime/numpy/fireplace 版本与 provider 核查；ORT `get_available_providers()`。
- 工具链：`wsl --status`、`wsl -l -v`、`docker version`、`cl`、`gcc/g++ --version`、`cmake --version`、`java -version`、`vswhere`、`rustc/cargo --version`、`node/npm --version`、`winget --version`；`dotnet --list-runtimes`；探测 nvcc/CUDA 目录/VS 安装目录。
- 安装尝试：`.tmp/torch-cuda-venv` 创建（cu128 torch 下载受带宽阻塞）；`.tmp/ort-dml-venv` 创建并离线装入 onnxruntime-directml 1.24.4 / onnx 1.24.0 / ml_dtypes 0.7.0。
- 侧车 smoke：`node training/v73/sidecar/sidecar.mjs --input .tmp/v73-solo-test/orchestrator/obs-stream/obs-b0000000.jsonl --output .tmp/v74-sidecar-smoke.jsonl --limit 20`，产出 20 条记录（CPU 模式；侧车为纯 JS，不依赖 torch）。

## 5. 限制与后续建议

1. **CUDA torch 待网络窗口重装**：在直连/换镜像或带宽恢复后，于 `.tmp/torch-cuda-venv` 重跑 cu128 安装；完成后用 `training/v74/gpu/bench.py` 同口径复测 `torch.cuda.is_available()`、设备名、GPU matmul 与前向反向。
2. **训练反向传播**：DirectML EP 仅前向；策略/价值网络训练需 CUDA torch 环境，脚本骨架见 `training/v74/gpu/train_value_policy.py`。
3. **重型工具链按需安装**：C++/Java/Go/WSL/Docker 本轮未自动安装；接入对应第三方候选前先补齐后端（见 3.2）。
4. **隔离底线**：第三方克隆/编译产物仅在 `.tmp/`、`third_party/`；AGPL/GPL/无许可代码不并入 Web/APK 发布树；本轮未停止 SoloStone 后台进程，未改动共享源码。

## 6. 交付文件

| 文件 | 说明 |
| --- | --- |
| `training/v74/env/gpu.json` | GPU 探测、torch/CUDA/ORT 状态、安装尝试记录、GPU 验证结果 |
| `training/v74/env/toolchains.json` | 全工具链具备/缺失/版本/路径/补齐命令与编译就绪度 |
| `training/v74/env/gpu-bench-result.json` | CPU vs DML 基准实测数字与 nvidia-smi 采样 |
| `training/v74/gpu/bench.py` | ONNX MLP 基准脚本（CPU/DML 对比 + GPU 采样） |
| `training/v74/gpu/policy_server.py` | GPU 攒批策略服务（JSONL 协议） |
| `training/v74/gpu/train_value_policy.py` | 策略/价值网络训练骨架（CUDA torch 就绪后运行） |
| `scripts/v74-gpu-bench.mjs` | Node 包装器，调用上述 Python 基准并打印汇总 |
| `docs/v74-gpu-acceleration.md` | GPU 加速方案、对接接口与流水线说明 |
| `docs/v74-more-open-source-ai.md` | 本轮新增开源炉石 AI 候选评估 |
