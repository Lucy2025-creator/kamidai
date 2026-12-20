# v7.4-D · 炉石标准卡组代码（deckstring）识别 / 导出

## 1. 概述

本模块实现标准 Hearthstone deckstring 编解码，支持：

- 卡组代码解码为结构化牌组：英雄职业、卡表（卡 ID / 名称 / 费用 / 职业 / 类型 / 稀有度 / 数量）、备牌（Sideboard）、费用曲线、平均费用、合法性校验、轻量分析报告（制胜点 / 缺陷 / 连招建议）；
- 当前牌组编码为炉石卡组代码；
- 脏输入清洗：注释行（`//`、`#`、`--`）、中文卡组名、多行文本、Markdown 代码块、行内前后文字；
- 非法 / 未知卡牌单独列出，不混入牌组；
- JS 端与 Python CLI 同算法、同字段口径，可离线交叉验证。

### 关键路径

| 角色 | 路径 |
| --- | --- |
| JS 编解码模块 | `src/v5/deck-code.js`（导出 `decodeDeckCode` / `encodeDeckCode` / `cleanDeckInput` / `deckCurve`） |
| 底层 varint / base64 与 dbfId 映射 | `src/v5/deckcode.js`、`src/v5/hs-card-index.js` |
| Python 离线 CLI | `scripts/v74_deck_code.py`（JSON 输入输出） |
| 回归测试 | `scripts/v74-deckcode-test.mjs` |
| 样例解码结果 | `training/v74/deckcode/result.json` |
| UI 接入 | `src/v5/V5Modes.jsx` → 「牌组构筑 · AI 分析」面板 |

## 2. 卡组代码格式说明

标准 deckstring 为 **base64(varint 序列)**，varint 为无符号小端 7 位编码。字节序列结构：

```
0            reserved  = 0
varint       version   （协议版本，当前 1；上限 5）
varint       format    （1=狂野 wild / 2=标准 standard / 3=经典 classic / 4=混乱 twist）
varint       heroCount
heroCount × varint   heroDbfId        （英雄对应的 dbfId）
varint       singleCount
singleCount × varint  dbfId            （单张牌，count = 1）
varint       doubleCount
doubleCount × varint  dbfId            （双张牌，count = 2）
[可选 Sideboard 段]
  varint       0
  varint       hostCount （宿主类型，1–8）
  varint       sideboardCount
  sideboardCount × (varint cardDbfId, varint hostDbfId)
```

- **数量编码**：1 张进入 singles 段，2 张进入 doubles 段；卡组代码本身不携带数量字段。
- **Sideboard（备牌）**：对应乐队经理精英牛头人酋长（ETC）/ 下水道之王等特殊构筑，记录「备牌卡 dbfId + 宿主 dbfId」；缺失时按无备牌处理。
- **编码约束**：deckstring 只能表达 1 / 2 张；超过 2 张的复制（指挥官碧阿崔克丝特例）在导出时按 2 张截断。令牌 / 衍生物不参与编码。
- **base64 变体**：输入可含 `-` / `_`，解码前统一归一化为 `+` `/`；空白与换行忽略。

## 3. 字段与处理规则

### 3.1 解码结果（`decodeDeckCode`）

| 字段 | 说明 |
| --- | --- |
| `code` | 清洗后重新提取的卡组代码 |
| `version` / `format` / `formatName` | 协议版本、格式标识、中文格式名 |
| `heroId` / `heroDbf` | 识别出的项目职业 ID / 英雄 dbfId |
| `cards[]` | `{ cardId, name, cost, cls, type, rarity, count }` |
| `sideboard[]` | `{ cardId, name }`（可选备牌段） |
| `unknown[]` / `sideboardUnknown[]` | 本地卡表无法映射的 dbfId |
| `cardIds[]` | 展平后的卡 ID 列表（与 UI 牌组状态一致） |
| `totalCards` / `uniqueCards` / `avgCost` | 总张数 / 唯一卡数 / 平均费用 |
| `curve[]` | 长度 11 的费用曲线（0–10 费各几张） |
| `legality` | `{ ok, size, errors, warnings }`，复用项目 `validateDeck` 规则 |
| `report` | `{ verdict, winConditions, flaws, combos, suggestions }` 轻量分析报告 |

### 3.2 职业推断顺序

1. 调用方强制指定 `opts.heroId`；
2. 读取代码中的英雄 dbfId，经 `HERO_DBF_TO_CLASS` 映射为职业；
3. 卡牌职业投票（中立 / 令牌不计入），取票数最高职业；
4. 兜底为 `warrior`。

### 3.3 合法性校验

复用项目 `validateDeck`：套牌张数（30 / 40 等特殊规则）、传说限 1 张、其余限 2 张、巴库 / 吉恩奇偶限制、死亡骑士符文（红 / 蓝 / 绿各 ≤3 且合计 ≤3）、ETC / 下水道之王 3 张备牌、奇利亚斯 2 个模块等。无法映射的卡牌记入 `unknown` 并在 `warnings` 中提示。

### 3.4 编码（`encodeDeckCode`）

入参：`heroId`、卡牌列表（卡 ID 字符串或 `{ cardId, count }`）、可选 `{ format, sideboard }`。
返回：`{ code, unknown, exported, cards, sideboard }`。英雄 dbfId 由 `HERO_CLASS_DEFAULT[heroId]` 补入代码；无法映射的卡进入 `unknown`，不参与编码。

## 4. UI 入口

位置：主界面 →「牌组构筑 · AI」面板（`src/v5/V5Modes.jsx` 的 `BuilderPanel`）。

1. **导入卡组代码**：在卡组代码输入框粘贴游戏内复制的一整段文本（可含卡组名 / 注释 / 多行），点击「⬇ 导入卡组代码」。解码后自动填充职业、主牌、备牌、环境（标准 / 狂野），并在代码行下方展示解析报告：
   - 职业 · 总张数 / 唯一卡数 · 平均费用 · 环境；
   - 法力曲线迷你柱图；
   - 合法性结果（通过 / 错误列表 / 未知卡警告）；
   - 分析结论与制胜点 / 缺陷建议。
2. **导出卡组代码**：调整当前牌组后点击「⬆ 导出卡组代码」，生成标准 deckstring，自动复制到剪贴板；结果同时回显在代码行。
3. 其他页面与既有 AI 对局分析面板不受影响；切换职业 / 载入已存牌组会清空解析报告。

## 5. Python CLI（离线 / 助手调用）

脚本：`scripts/v74_deck_code.py`，JSON 输入输出，无第三方依赖。

### 5.1 stdin JSON

```bash
# 解码
echo '{"op":"decode","code":"AAE..."}' | python scripts/v74_deck_code.py

# 编码（cards 元素为 id 字符串或 {"cardId","count"}）
echo '{"op":"encode","heroId":"druid","cards":["hs_...", ...],"sideboard":["hs_..."],"format":"standard"}' \
  | python scripts/v74_deck_code.py
```

### 5.2 命令行参数

```bash
python scripts/v74_deck_code.py decode --code "AAE..." [--mapping map.json]
python scripts/v74_deck_code.py encode --hero-id druid --cards '[...]' --sideboard '[...]' \
  --format standard [--mapping map.json]
```

### 5.3 映射 JSON（可选）

`--mapping` 传入 dbfId ↔ 卡 ID / 英雄映射，解码时回卡 ID 与职业，编码时接受卡 ID；缺省时编解码直接以 dbfId 为单位，保证离线可用。测试运行时由 `scripts/v74-deckcode-test.mjs` 从 `src/v5/hs-card-index.js` 生成 `.tmp/v74-dbf-map.json`。

## 6. 测试结果

运行：

```bash
node scripts/v74-deckcode-test.mjs
```

本次结果：**221 passed, 0 failed**（5 套真实公开代码 + 1 套已知世锦赛基线）。

覆盖项：

- 真实代码解码：职业识别、张数（20–40）、唯一卡数、曲线长度与求和、平均费用、合法性结构、报告结构、每卡条目完整；
- JS round-trip：解码 → 编码 → 再解码，职业 / 格式 / 总张数 / 每一张 dbfId 与数量一致；
- Python 交叉验证：decode 版本 / 格式 / 英雄 dbf / 卡表 dbfId 与数量 / 未知卡一致；encode 生成代码与 JS 一致、导出张数一致；
- 脏输入清洗：注释行、中文卡组名、多行、代码块、行内前后文字；
- 错误输入：空串、纯空白、仅注释、非法 base64、截断代码、过短代码；Python 侧返回错误状态；
- Sideboard round-trip：备牌数量与内容一致，Python / JS 编码一致；
- 已知基线：世锦赛死亡骑士代码解析为 30 张。

### 测试样本来源

- `public/v5/hs/env.json`：vicioussyndicate 数据挖掘报告天梯牌组（42 套）；
- `public/v5/hs/pro-decks.json`：2026 Hearthstone 世界锦标赛四强牌表（15 套）；
- 离线可用，不依赖网络；样例解码明细见 `training/v74/deckcode/result.json`。

## 7. 局限与已知边界

1. **数量上限**：deckstring 仅支持 1 / 2 张；3 张及以上复制（碧阿崔克丝）导出时截断为 2 张，解码侧不还原特殊复制规则。
2. **令牌 / 衍生物**：不编码；代码中出现但本地卡表未收录的 dbfId 进入 `unknown`，并在警告中列出（最多展示前 5 个）。
3. **标准环境判定**：解码仅记录代码自带的 `format` 字段；当前牌组是否标准可用，仍以项目卡表的 `STANDARD_SETS` 过滤为准（UI 标准 / 狂野切换）。
4. **Sideboard 宿主映射**：备牌段保留 `hostDbfId`，但本地特殊构筑宿主（ETC / 下水道之王）匹配走项目卡表规则；陌生宿主不参与合法性判定。
5. **分析报告**：为基于卡牌构成的轻量推断（制胜点 / 缺陷 / 连招），不等同 AI 对局胜率；完整胜率、回合数、环境对照请使用「开始 AI 分析」。
6. **版本兼容**：解析校验 `version ≤ 5`、`format ≤ 12`；未来官方新增字段段会按尾部可选段兼容读取，无法识别的尾部数据被忽略。
