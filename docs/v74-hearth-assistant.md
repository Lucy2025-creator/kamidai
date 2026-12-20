# KAMIDAI v7.4 · 只读辅助面板（assistant/）

> 类炉石盒子的**本地只读辅助软件**，独立子项目 `assistant/`。只做屏幕捕获 + 视觉识别 + 公开信息推理，**不操作游戏**。

## 1. 合规声明（与面板 / 接口一致）

- 仅用于**本地练习 / 复盘分析**，**不用于排位**。
- **不点击、不注入、不改内存、不自动出牌**；不含任何鼠标 / 键盘 / 进程操作代码（测试含静态扫描，0 命中）。
- 视觉识别只解码画面像素；不读取进程内存、不挂钩、不模拟输入。
- 本文档与面板中的演示截图均为**合成模拟棋盘**（由 `assistant/gen_sample.py` 用 PIL 生成），**非真实《炉石传说》客户端画面**。

## 2. 目录结构

```
assistant/
├── server.mjs            # 零依赖 Node HTTP 服务（面板 + API）
├── test.mjs              # 自动化测试（接口 / 回退 / 热切换 / 合规扫描 / 泄漏断言）
├── shot.mjs              # CDP headless Edge 截图脚本（桌面 / 手机）
├── gen_sample.py         # 合成模拟对局截图生成器（PIL）
├── recognize.py           # 视觉识别器（OpenCV/PIL/numpy，颜色+连通域计数）
├── lib/
│   ├── weights.mjs       # 权重注册表（默认专家 / v72 候选 / v73 检查点），热切换
│   ├── recognize.mjs     # 识别封装（base64 / 路径 / 目录轮询 / 样例，失败回退）
│   └── action-space.mjs # 动作空间适配（动态接入 v74 统一动作模块，缺省回退本面板）
├── public/
│   ├── index.html         # 面板页面
│   ├── app.js             # 前端渲染与接口绑定（零依赖）
│   └── style.css          # 深色高密度样式（响应式：桌面 3 栏 / 手机单列）
└── samples/              # 内置合成样例截图 board-trade.png / board-aggro.png
```

结果 JSON：`training/v74/assistant/demo.json`。

## 3. 启动方式

前置：Node 22（内置 http/fs/path，无外部 npm 依赖）；Python 3.12 + Pillow / OpenCV / NumPy（视觉识别用）。

```powershell
# 端口默认 5195，可用环境变量或 --port 覆盖
$env:TEMP=$env:TMP='D:\DSH\Future\kamidai\.tmp'
node assistant/server.mjs --port 5195
# 等价: KAMIDAI_ASSISTANT_PORT=5195 node assistant/server.mjs
```

打开面板：<http://127.0.0.1:5195/>

复现截图：

```powershell
node assistant/shot.mjs --width 1440 --height 900 --out docs/shots/assistant-desktop.png
node assistant/shot.mjs --width 390  --height 844 --out docs/shots/assistant-mobile.png
```

跑测试（会自动起服务、调接口、写 `training/v74/assistant/demo.json`）：

```powershell
node assistant/test.mjs
```

## 4. API 文档

| 方法 | 路径 | 入参 | 返回 |
|---|---|---|---|
| GET | `/api/health` | — | `{ok, port, time, compliance}` |
| GET | `/api/state` | — | 当前识别状态 + 置信度 / 回退 / 手动修正标记 |
| POST | `/api/recognize` | `{imageBase64? \| filePath? \| dir? \| sample?}` | `{state, recognition}`；识别失败进入低置信回退 |
| POST | `/api/advice` | `{state?}`（缺省用当前状态） | 推理结果：胜率 / 后验 / 动作表 / 指标 / 权重信息 |
| GET | `/api/weights` | — | `{current, registry, samples}` 权重注册表与训练信息 |
| POST | `/api/weights/select` | `{id}` | 权重**热切换**（即时生效，无需重启） |
| POST | `/api/correct` | `{corrections}` | 手动修正 JSON，深合并到当前状态并标记 `manualCorrection` |
| GET | `/api/demo` | — | 内置样例端到端演示：识别 + 推理整包（测试 / 文档快照用） |

### 4.1 识别输入格式

- `imageBase64`：dataURL 或纯 base64 PNG（服务端落临时文件 → 识别 → 清理）。
- `filePath`：本地截图路径（绝对路径或相对仓库根）。
- `dir`：目录轮询，取最新一张 PNG/JPG。
- `sample`：内置样例名（`board-trade.png` / `board-aggro.png`）。

### 4.2 推理输出要点（`/api/advice`）

- **胜率**：`winRate.self / opponent` + Wilson 95% 区间 `ci95`（`nEff=20` 为模型不确定性代理，非实测对局样本区间）。
- **卡组后验**：`belief.deckPosteriorTopK`（Top-10：卡组 / 原型 / 后验概率 / 已观察）；`belief.entropy` 熵；`belief.fullDeckPrediction.cards` 完整 30 张预测（费用 / 期望份数 / 状态）；`belief.handDeckDistribution` 对手手牌 / 牌库卡牌出现概率。
- **候选动作表**：`actions.scored`（类型 / 来源 / 目标 / 评分 / 理由 / 搜索深度 `searchDepth` / 耗时 `latencyMs`）。覆盖出牌、随从攻击、英雄技能、结束回合、认输。
- **全操作候选（统一动作空间）**：`actionCandidates` 对接 `src/v5/v74-action-space.js`（模块未就绪时回退本面板推导），保留标准化字段 `id/type/label/taskType/score/winrate/depth/latencyMs/legal/reason`，覆盖发现 / 抉择 / 锻造 / 交易 / 回溯 / 探底 / 上古之神 / 泰坦 / 换牌 / 认输等任务类型；不可触发类别 `legal:false` 并附原因，不臆造胜率。
- 发现 / 锻造 / 回溯 / 换牌等缺数据类别同时在 `advice.unsupported` 中标注 `status: null` 并说明原因。
- **局面指标**：`metrics.lethalLine`（斩杀线：场面攻 + 手牌场面伤害）、`metrics.opponentNextThreat`（下回合威胁：场面攻 / 法力 / 手牌牌库张数）、`metrics.tempo`（节奏：场面差 / 手牌差 / 法力）、`metrics.fatigue`（疲劳）。
- **权重信息**：`weights.id / label / sourceFile / meta`（版本、标签、训练时间、训练局数、样本量、特征维、备注）。

## 5. 视觉识别流程（真实可运行）

1. 解码截图（PIL → NumPy），按固定布局标定区采样；非 1280×720 时置信度降级并告警。
2. 颜色距离阈值建掩膜（血量红 / 护甲蓝 / 法力青 / 攻防橙绿 / 职业色 / 奥秘 / 历史刻度 / 发现框），OpenCV 连通域计数解析数值。
3. 字段级成功判定 → 整体置信度 `high / medium / low`；像素匹配不足进入**低置信回退**，提示手动修正。
4. 对手职业由英雄面板旁**职业色法球最近邻**分类；卡牌具体身份（卡名 / 卡牌 ID）在无 OCR 条件下留空，由面板手动修正或后续接入 OCR / 模板库补齐。

> 说明：本演示依赖色点 / 色块编码完成纯 CV 解析，未接入 OCR；真实客户端画面需要先做布局模板标定（职业英雄框、场面槽位、手牌区、奥秘区、历史栏、发现框），再复用同一颜色 / 连通域流水线。

## 6. 权重注册表与热切换

| ID | 来源 | 训练信息 |
|---|---|---|
| `expert-v65` | `src/v5/expert-weights.js`（默认） | v6.5 / v65-final，48150 局 / 874478 样本，20 维特征 |
| `v72-v6.4` … `v72-v7.1` | `training/v72/versions/*.json`（manifest 索引） | 各候选版本权重；价值头为 20 维 LR，MLP 残差未在本面板复算 |
| `v73-checkpoint` | `training/v73/train/checkpoint-iter-3.json` | v73 价值模型检查点（20 维状态特征） |

面板下拉框或 `POST /api/weights/select` 切换后，下一次推理即时使用新权重；`advice.weights` 回显当前版本与训练元数据。

## 7. 截图

### 桌面 1440×900

![assistant-desktop](shots/assistant-desktop.png)

### 手机 390×844

![assistant-mobile](shots/assistant-mobile.png)

## 8. 测试结果

`node assistant/test.mjs`：**27 / 27 通过**，覆盖：

- 服务启动与 `/api/health`；
- 样例截图端到端识别（状态字段 / 置信度 / 回退标记）；
- 推理建议：胜率 + 95%CI、后验 Top-K、完整 30 张预测、动作表（评分 / 深度 / 耗时）、斩杀线 / 威胁 / 节奏指标、缺数据类别 null 标注；
- 权重注册表 ≥2、热切换前后当前权重一致、新权重写入 `advice.weights`；
- 手动修正 JSON 深合并；坏图 / 缺失路径进入低置信回退；
- **隐藏信息泄漏断言**：`truth / opponentHand / opponentDeck / opponentHandIds / foeHand / foeDeck` 等字段 0 出现；
- **合规静态扫描**：禁操作类 API（鼠标 / 键盘 / 进程注入 / 读内存等）0 命中；
- 写入 `training/v74/assistant/demo.json`。

## 9. 局限与后续

- **无 OCR**：数字 / 卡名以色点色块编码解析；真实客户端需 OCR（如 tesseract / 端侧识别）或模板卡牌库补齐卡 ID 与名称。
- **动作搜索深度为 1**：当前候选为启发式广度评分，不做深度 rollout / MCTS；深度列固定为 1，耗时为侧车单次推理时间。
- **缺数据类别**：发现框选项、锻造、回溯、换牌、泰坦、磁力、掘穴等暂未提供候选，接口显式返回 null 与原因。
- **胜率校准**：Wilson 区间为模型不确定性代理；局级校准仍需训练集回测。
- **v72 候选权重**：仅复算 20 维 LR 价值头，MLP 残差 / 策略头未在面板内重放。
- 演示数据为合成模拟，后验概率与动作评分不代表真实对局强度。
