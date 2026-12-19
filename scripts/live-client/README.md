# v69 live-client · 真炉石客户端视觉识别对接 PoC 骨架

> 配套设计文档：`docs/v69-live-client-vision.md`
> 合规底线：**仅用于本地单人 / 练习 / 好友模式；严禁用于排位、天梯、排名赛等在线匹配对战。**
> 自动化操作客户端存在违反暴雪用户协议、导致封号的风险，后果由使用者自行承担（详见设计文档第 7 节）。

## 1. 目录与职责

| 文件 | 层 | 职责 |
| --- | --- | --- |
| `capture.py` | L1 采集 | mss 优先、Pillow ImageGrab 兜底抓帧；窗口句柄定位预留 |
| `locate.py` | L2 定位 | 1920×1080 参考版面 ROI 表 + OpenCV 模板匹配骨架 + 槽位切分 |
| `carddb.py` | L3 识别 | 本地 2506 张 HD 卡面 dHash/aHash 索引与汉明距离检索 |
| `ocr.py` | L3 识别 | 数字 OCR 后端抽象（PaddleOCR / Tesseract 接入位；未安装时返回 `None`） |
| `rules.py` | L3 识别 | 关键词 / 状态位归一化骨架 |
| `state_model.py` | L4 映射 | 视觉结果 → 引擎同构纯 JSON 状态（隐藏信息按 expert 协议处理） |
| `adapter.mjs` | L5 决策 | Node 适配器：`createBattle` 骨架注水 + 视觉字段叠加 → `expertChooseAction` → 动作 JSON |
| `main.py` | 流水线 | 采集 → 定位 → 识别 → 状态 JSON；`--plan` 干跑决策 |
| `test_poc.py` | 自测 | 合成棋盘帧全链路自测（识别 / 映射 / 决策） |
| `requirements.txt` | 依赖 | 核心依赖 + 可选增强依赖（注释标注，不强制安装） |

## 2. 环境

- Python 3.12；已装：numpy 2.5.4、opencv-python-headless 5.0.0.93、pillow 13.0.0、scipy、torch(CPU)。
- Node v22（适配器复用 `src/v5/expert.js`、`src/v5/engine.js`，未改动任何现有源码）。
- 可选依赖（mss / pyautogui / pywin32 / pytesseract / paddleocr）见 `requirements.txt`，按 P1/P2 阶段安装。

## 3. 运行

### 3.1 自测（不连游戏客户端）

```powershell
python scripts/live-client/test_poc.py
```

### 3.2 离线帧识别

```powershell
python scripts/live-client/main.py --frame path/to/frame.png --out output --hand 1 --board 2 --plan
```

### 3.3 实时抓屏（桌面会话内）

```powershell
python scripts/live-client/main.py --out output --plan
```

输出：`output/state.json`（引擎同构状态）、`output/action.json`（决策动作）。

## 4. 自测结果（2026-12-19，本机）

`test_poc.py` 共 **11 / 11 通过**：

| 检查项 | 结果 | 明细 |
| --- | --- | --- |
| 图库目录与索引 | PASS | 卡面 ids = 2506 |
| 手牌卡面识别 | PASS | `hs_at_005t`，汉明距离 1 |
| 场面随从 1 识别 | PASS | `hs_at_036t`，距离 3 |
| 场面随从 2 识别 | PASS | `hs_at_037t`，距离 2 |
| 状态映射 · 手牌 | PASS | 1 张手牌，cardId 一致 |
| 状态映射 · 场面 | PASS | 2 个随从，攻 3/2、血 4/3 |
| 状态映射 · 英雄血量 | PASS | 己方 30 / 敌方 28 |
| 状态映射 · 牌库张数 | PASS | 23 / 26（内容不可见，占位条目） |
| Node 解析 | PASS | 适配器正常加载专家 AI |
| 决策动作类型 | PASS | `attack`：己方随从 1 → 敌方随从 1 |

样例产物：

- `output/self-test-state.json`：自测局面状态 JSON
- `output/self-test-action.json`：适配器决策动作
- `output/self-test-results.json`：逐项检查明细与统计
- `output/state.json` / `output/action.json`：`main.py` 流水线样例（纯黑帧保守输出 `end`）

> 说明：以上为**合成帧模块自测**结果，不是真实客户端对局准确率；真实版面校准、OCR 与状态位识别目标见设计文档第 4、6 节。

## 5. 已知限制（PoC 阶段）

1. ROI 坐标为参考占位值，需在真实客户端练习模式下采集校准；
2. 数字 OCR 后端未接入，血量 / 攻血 / 费用 / 水晶在骨架中返回 `None`，状态层保守处理；
3. 未实现鼠标执行层（`pyautogui` / `pywin32`）与回读校验层，仅预留接口；
4. 卡面识别为哈希检索，遮挡 / 近重复版本的精识别待 CNN embedding 阶段（P1–P2）；
5. Power.log 交叉校验默认关闭，合规复核前不接入（设计文档 2.5）。

## 6. 安全边界

- 只读屏幕像素 + 外部模拟输入；不注入 DLL、不读写游戏内存、不 Hook 网络协议；
- 不采用、不移植炉石兄弟 / Hearthbuddy 等 BOT 框架及其策略流；
- 截图与状态 JSON 仅本地保存，不外传他人对局信息。
