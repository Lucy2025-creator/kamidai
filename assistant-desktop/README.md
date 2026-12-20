# KAMIDAI 神代牌战 · 桌面只读助手（assistant-desktop）

> 本目录由旧版网页服务 `assistant/` 升级而来，是一个可直接运行的 Windows 桌面应用。
> **合规边界（与面板一致）**：仅用于本地练习 / 复盘分析；不用于排位；不点击、不注入、不改内存、不自动出牌；
> 只做屏幕捕获 + 离线视觉识别 + 公开信息推理。静态扫描未发现输入注入、进程内存读写、远程线程调用。

## 1. 技术栈

| 层 | 选型 | 说明 |
| --- | --- | --- |
| 桌面界面 | WinForms · .NET 10 · win-x64 | 原生 Windows 窗体，自包含单文件发布，不依赖系统安装的 .NET 运行时 |
| 窗口捕获 | Win32 P/Invoke（user32/gdi32） | `EnumWindows`/`GetWindowThreadProcessId`/`GetWindowText`/`IsWindowVisible`/`GetWindowRect`/`GetClientRect`/`GetDC`/`PrintWindow`/`BitBlt`/GDI 兼容位图 |
| 推理桥接 | Node 22 ESM 持久子进程（stdin/stdout 行分隔 JSON-RPC） | 复用既有管线，不联网、不回写训练产物 |
| 视觉识别 | Python 3.12 · OpenCV 5 / PIL 13 / numpy 2.5（离线，无 OCR 依赖） | 色点(pip)/色块/连通域 + 职业法球最近邻均值分类 + 固定布局标定框探针 |
| 权重/推理 | 复用 `src/v5/expert-weights.js`、`training/v73/sidecar/sidecar.mjs`、`src/v5/v74-action-space.js` | 专家价值头 + 贝叶斯后验 + 统一动作空间枚举 |

## 2. 可执行文件（绝对路径）

```
D:\DSH\Future\kamidai\assistant-desktop\bin\Release\net10.0-windows\win-x64\publish\KamidaiAssistant.exe
```

- 自包含单文件，约 111 MB（内置 .NET 10 WindowsDesktop 运行时）。
- 运行时按目录向上探测仓库根（含 `package.json` 与 `src/v5`），自动拉起 Node 桥接与 Python 识别器。
- 环境变量（一般无需设置，缺省走本机路径）：
  - `KAMIDAI_ROOT`：仓库根目录
  - `KAMIDAI_NODE`：Node 可执行文件路径
  - `KAMIDAI_PYTHON`：Python 可执行文件路径

## 3. 目录与文件清单

```
assistant-desktop/
├─ KamidaiAssistant.csproj          # .NET 10 WinForms 工程（win-x64 自包含发布）
├─ Program.cs                      # 入口：默认面板 / --shot 离屏截图 / --capture 窗口捕获
├─ App/
│  ├─ Win32.cs                     # 只读 Win32 枚举/捕获 P/Invoke 封装
│  ├─ DesktopCapture.cs            # 进程/窗口检测 + PrintWindow/BitBlt 客户区截图
│  ├─ BridgeClient.cs               # Node 桥接 JSON-RPC 客户端（持久子进程）
│  └─ MainForm.cs                  # 主面板：窗口绑定/卡组解码/识别/胜率后验/动作表/指标
├─ bridge/
│  └─ main.mjs                     # 桥接服务：weights / weightsSelect / decodeDeck / encodeDeck / recognize / advice
├─ recognition/
│  ├─ recognize_desktop.py          # 离线识别器（状态解析 + 字段级真值评分 + --eval 批量评估）
│  └─ synth_frames.py               # 合成测试帧生成器（4 场景 + truth.json 字段级真值）
├─ tests/
│  ├─ run_tests.mjs                # 端到端测试：识别指标/卡组回环/推理/捕获/截图/合规扫描
│  ├─ results.json                 # 最近一次测试报告（指标、延迟、证据、覆盖、局限）
│  └─ frames/                      # 合成帧与真值（测试产物，可再生成）
└─ captures/                       # 真实窗口捕获落盘目录（含同名 JSON 元数据）
```

## 4. 构建命令

PowerShell 7（仓库内 .NET SDK 在 `.tmp\dotnet-sdk`）：

```powershell
. .\.tmp\ss-env.ps1
dotnet build assistant-desktop\KamidaiAssistant.csproj -c Release -p:NuGetAudit=false
dotnet publish assistant-desktop\KamidaiAssistant.csproj -c Release -r win-x64 --self-contained true -p:NuGetAudit=false
```

发布产物：`assistant-desktop\bin\Release\net10.0-windows\win-x64\publish\KamidaiAssistant.exe`。

## 5. 运行命令

```powershell
# 启动图形面板（自动载入合成演示帧 → 识别 → 推理；左侧本地卡池回环卡组解码）
& "D:\DSH\Future\kamidai\assistant-desktop\bin\Release\net10.0-windows\win-x64\publish\KamidaiAssistant.exe"

# 离屏渲染面板到 PNG（文档/证据截图，不进入消息循环）
& "...\KamidaiAssistant.exe" --shot docs\shots\assistant-desktop-app-ui.png

# 检测炉石窗口并捕获客户区落盘 PNG + 同名 JSON（pid/标题/句柄/尺寸/捕获方法）
& "...\KamidaiAssistant.exe" --capture assistant-desktop\captures\real-capture.png
```

面板功能：
- **窗口检测**：枚举 `Hearthstone` / `HearthstoneClient` 进程及其可见顶层窗口（标题、句柄、PID、矩形）；选中后一键捕获客户区。
- **卡组解码**：输入炉石卡组代码 → 职业 / 格式 / 30 张卡表 / 费用曲线 / 平均费 / 合法性校验 / 制胜点·缺陷·连招分析（复用 `src/v5/deck-code.js`）。
- **画面识别**：英雄职业法球、血量/护甲/法力、手牌区、场面随从（攻防+关键词）、奥秘、历史栏、发现框、地标/武器/泰坦探针、手牌/牌库数量。
- **推理面板**：双方胜率 + 95% CI（Wilson 代理，nEff=20）、对手卡组后验 TopK、手牌/牌库概率分布、完整 30 张预测卡组、候选动作胜率表、斩杀线、下回合威胁、节奏、疲劳。
- **动作覆盖**：结束回合 / 英雄技能 / 随从攻击 / 英雄攻击 / 出牌 / 交易 / 锻造 / 启动地标 / 上古之神 / 认输 / 抉择(泰坦) / 起手换牌 / 发现 / 回溯 / 探底；未触发类型登记为 `legal:false` 并给出原因。
- **权重热切换**：下拉切换权重版本，面板显示当前版本/标签/训练局数/样本量；切换后对当前状态重新推理。

## 6. 测试命令与最近指标

```powershell
$env:TEMP='D:\DSH\Future\kamidai\.tmp'; $env:TMP='D:\DSH\Future\kamidai\.tmp'
node assistant-desktop\tests\run_tests.mjs
```

最近一次结果（见 `tests/results.json`）：

| 指标 | 数值 |
| --- | --- |
| 测试帧 | 4（trade / aggro / control / midrange，合成模拟帧） |
| 总体识别准确率 | 1.0000 |
| 标量字段准确率（职业/血/甲/费/手牌/牌库/奥秘/历史/发现） | 1.0000 |
| 场面槽位准确率（攻防+关键词） | 1.0000 |
| 识别延迟 | 平均 ≈61 ms，最大 ≈125 ms（单帧，本机 Python+OpenCV；逐次运行有波动） |
| 推理延迟（demo 局面，桥接往返） | 见 `results.json` → `advice.latencyMs` |
| 候选动作 | 18 条，覆盖 15 类操作；合法/未触发状态逐条标注 |
| 卡组回环 | 本地卡池 30 张编码→解码成功，职业/曲线/平均费/合法性/分析齐全 |
| 合规静态扫描 | 通过（无输入注入 / 内存读写 / 远程线程 API） |

证据截图（`docs/shots/`）：

- `assistant-desktop-app-ui.png`：桌面面板离屏截图
- `assistant-desktop-app-frame-trade.png` / `-aggro.png` / `-control.png` / `-midrange.png`：识别输入合成帧

## 7. 识别方法与离线说明

- **无 OCR 依赖**：英雄/卡牌名称、数字文字未接 OCR；数值由色点(pip)/连通域/模板代理计数，识别结果中 `ocrAvailable=false` 并标注方法。
- **固定布局标定**：基准 1280×720，任意分辨率按比例缩放标定框；布局/像素匹配不足时整体降级 `low` 置信度，交面板手动修正。
- **职业分类**：英雄法球区域非背景像素取均值，按 RGB 欧氏距离最近邻匹配 11 职业法球色。
- **模板/卡面**：本工程未打包真实卡面模板库；场面识别到攻防与关键词，卡名/卡面需后续接入本地卡面资源做模板匹配。

## 8. 局限（如实标注）

1. 本机未检测到《炉石传说》客户端进程/窗口；真实画面捕获链路以代码 + 离线合成帧验证，未做真实对局识别准确率实测。
2. 未接 OCR：英雄/卡牌名称、数字为色点/连通域/模板代理识别；真实卡面模板库未在本工程内打包。
3. 后验卡组与胜率基于本地公开信息模型（v73 sidecar / 专家权重），非实测对局统计；CI 为 Wilson 代理区间（nEff=20），不是实测置信区间。
4. 发现/锻造/回溯/换牌/交易/泰坦/地标/奥秘/攻击目标等挂起状态需界面标定；未触发时候选置空并在动作表 `legal:false` + 原因标注。
5. 合成帧为自编码布局（色点/色块编码），用于链路演示与回归；真实客户端 UI 需按实际界面重新标定模板后再评估准确率。

## 9. 合规自检（静态扫描口径）

允许的 Win32 只读 API：`EnumWindows` / `GetWindowThreadProcessId` / `GetWindowText` / `IsWindowVisible` / `GetWindowRect` / `GetClientRect` / `GetDC` / `PrintWindow` / `BitBlt` / `SelectObject` / `CreateCompatibleDC` / `CreateCompatibleBitmap` / `DeleteObject` / `DeleteDC` / `ReleaseDC`。

扫描确认**未出现**：`SendInput`、`keybd_event`、`mouse_event`、`PostMessage`、`SendMessage`、`SetForegroundWindow`、`WriteProcessMemory`、`ReadProcessMemory`、`CreateRemoteThread`、`MapVirtualKey`、DLL 注入、自动出牌/自动点击等调用。测试脚本自身的禁用词表定义块已在扫描时排除，不计入匹配。
