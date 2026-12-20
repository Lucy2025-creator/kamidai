# v7.3 · C1 卡组库（DECK_DB）扩充与当前/历史分桶说明

> 生成脚本：`scripts/v73-deckdb-expand.mjs`
> 测试脚本：`scripts/v73-deckdb-test.mjs`
> 产物模块：`src/v5/deck-db-v73.js`（兼容旧导出 API）
> 汇总数据：`training/v73/deckdb/summary.json`

## 1. 目标与范围

在既有 v6.5 卡组库（441 套）基础上，做一次真实牌组的标准化、分级与分桶：

- **current 池**：当前环境可用卡组（标准 / 狂野 / 起始 / 本地提取 / 开源内嵌），供对局匹配、强度评测、卡组辨识训练使用。
- **historical 池**：历史版本归档流派，**不混入** current 采样与评测；仅用于卡组理解、原型辨识与历史对照训练。

本次只追加/修改必要脚本、数据派生文件、测试与本文档；未改动 `package.json`、`README.md`、release 产物及 `training/v71/solo` 生产数据。

## 2. 数据规模与分类（本次生成结果）

| 指标 | 数值 |
| --- | --- |
| 总数 total | 452 |
| current 池 | 320 |
| historical 池 | 132 |
| mainstream（主流） | 99 |
| off-meta（非主流） | 79 |
| niche（冷门/教学/起始） | 142 |
| historical（历史分级） | 132 |

### 按来源（source / license）

| source | 套数 | license 标签 | 说明 |
| --- | --- | --- | --- |
| env | 41 | `local-curated-ladder-report` | 本地整理自公开天梯/环境报告；卡牌资产 © Blizzard |
| pro | 15 | `public-tournament-decklist` | 公开赛事牌表；卡牌资产 © Blizzard |
| historical | 132 | `community-archived-archetype` | 社区归档历史流派原型（2014–2025 跨版本） |
| starter | 11 | `default-built-in-deck` | 游戏内置 11 职业起始牌组 |
| external | 234 | `third-party-public-listing` | 第三方公开卡组聚合页收录；商用需另行授权 |
| solo | 8 | `local-solostone-derived` | 本地 SoloStone truth 提取，非公开对局数据 |
| opensource-local | 11 | `repo-no-license-offline` | 本地开源仓库内嵌卡组代码；仓库无显式 LICENSE，**仅离线研究使用，不并入发布产物** |

### 11 职业覆盖（套数）

warrior 39 · paladin 34 · priest 46 · deathknight 47 · warlock 45 · demonhunter 36 · mage 46 · shaman 45 · rogue 35 · hunter 37 · druid 42。

## 3. 标准化规则

每条记录字段：`deckId, name, nameEn, heroId, heroClass, archetype, format, tier, bucket, env, patch, expansion, year, source, license, licenseNote, sourceUrl, site, accessed, origin, tags, cards, size, sizeOk, invalidCards, specialRules`。

1. **职业**：仅保留炉石原版 11 职业；自创主将（blade/shrine/oni/onmyo/shinobi）不进入训练/评测池。
2. **卡牌存在性**：每张卡对照本地 `V5_CARDS` 校验；不存在的记入 `invalidCards`，不进入牌表。
3. **限副**：传说 ≤1 张，其他 ≤2 张；超限副本截断以保持牌组合法。
4. **去重**：按 `heroId + 排序后牌表` 去重；重复套不计入。
5. **长度 / 合法性**：保留有效卡 ≥20 张的牌组；`sizeOk = (cards.length === 30)`。历史起始/旧版牌组多为 26 张，已在 `sizeNon30` 统计并标注，不视为非法排除项。
6. **分级 tier**：
   - `historical`：来源为历史流派，format 置 `historical`。
   - `pro` → mainstream（赛事公开牌表）。
   - `env`：按来源 `rank` 字段 1–2 → mainstream，3–6 → off-meta，7–10 → niche。
   - `external`：按 `tags.powerTier` 1–2 → mainstream，3 → off-meta，4–5 → niche。
   - `starter` → niche；`solo` / `opensource-local` → off-meta（无公开强度依据，默认非主流并注明）。
7. **format / env / patch / expansion**：standard / wild / historical；`env` 记录来源分组；`patch`、`expansion` 暂无可信依据，置 `null`，`year` 保留来源年份。

## 4. 分桶与过滤（供训练 / 评测调用）

`src/v5/deck-db-v73.js` 导出：

- `DECK_DB_V73`：全部标准化记录（v73 富字段）。
- `DECK_DB_CURRENT`：current 池（320）。
- `DECK_DB_HISTORICAL`：historical 池（132）。
- `isCurrent(deck)` / `isHistorical(deck)` / `selectDecks({ bucket, tier, heroId, source })`。
- 旧 API 兼容：`DECK_DB`、`DECK_DB_BY_HERO`、`DECK_DB_META`、默认导出。

**约束**：当前对局/强度评测只允许使用 `DECK_DB_CURRENT`（或 `selectDecks({ bucket: 'current' })`）；`historical` 池严禁混入采样、对位与胜率评测。测试中以静态断言保证历史卡组不出现在 current 集合。

## 5. 来源盘点、许可与可得性

### 5.1 本地已纳入（真实牌组）

| 来源 | 路径 | 许可 / 备注 |
| --- | --- | --- |
| 天梯环境 | `public/v5/hs/env.json` | 本地整理的公开环境报告；非商业研究 |
| 职业赛事 | `public/v5/hs/pro-decks.json` | 公开赛事牌表 |
| 历史流派 | `public/v5/hs/historical-decks.json` | 社区归档原型，2014–2025 |
| 起始牌组 | `src/v5/cards.js` → `STARTER_DECKS` | 游戏内置 |
| 外部聚合 | `data/decks/external-decks.json` | 第三方公开收录（hearthstone-decks.net 等）；原始抓取链路见 `scripts/v71-deck-build-external.mjs` |
| SoloStone truth | `data/decks/solo-decks.json` | 本地引擎提取，非公开数据 |
| 开源内嵌卡组代码 | `.tmp/opensource-v73/Kevzi-DeepMana/data/meta_decks.json` | 仓库无 LICENSE；离线研究，不发布 |

### 5.2 已评估但不可得 / 未纳入

| 候选来源 | 状态 | 原因 |
| --- | --- | --- |
| Kaggle 历史牌组数据集（2013–2017，源 HearthPwn） | 需登录，未获取 | Kaggle 账号登录墙；license 未明，不绕过 |
| Kaggle 选牌/稀疏矩阵/卡牌分类数据集 | 需登录，未获取 | 同上 |
| KU Leuven 专家对局回放（>2000 局） | 申请制，未获取 | 论文数据需联系作者 |
| Dockhorn 544,628 局 replay | 申请制，未获取 | 论文数据需联系作者 |
| Peter Shih 模拟器快照 | 申请制，未获取 | 论文数据需联系作者 |
| HSReplay / VSyndicate 回放与环境统计 | 私有，排除 | 商业私有数据，不抓取 |
| 竞赛预置牌组（2019/2020 PremadeDeckPlaying zip） | 已检查，未解析 | 内嵌于 SabberStone 竞赛代理 C# 代码；旧版卡牌，时间盒内未做名称→本地卡池映射，记为待办 |

### 5.3 卡牌静态数据（校验基准，非牌组）

- `HearthstoneJSON` 可收集卡牌 JSON：本地 `.tmp/opensource-v73/data/hsjson-cards.collectible.json`（8342 条），社区镜像，暴雪保留资产版权；仅用于卡池对照与特征字典，不并入发布产物。
- `HearthSim/hs-data` CardDefs XML：本地浅克隆，社区提取数据。

## 6. 局限与已知缺口

1. **历史牌组规模有限**：唯一可公开合规获取的历史牌组源为 Kaggle（登录墙），故 historical 池以本地归档原型为主（132 套），跨版本覆盖不完整；2013–2017 早期环境样本偏少。
2. **非 30 张牌组**：171 套非标准 30 张（历史 26 张、起始/部分外部牌组），已用 `sizeOk` 标注；后续若评测要求严格 30 张，可在过滤层再加 `sizeOk === true`。
3. **patch / expansion 未标注**：现有来源缺少可信补丁号/扩展名，字段置 `null`，避免臆造。
4. **分级依据有限**：env 仅按 `rank` 序数、external 仅按 `powerTier`；solo / 开源内嵌无公开强度排名，默认 off-meta。后续接入网络职业对局数据后可再校准。
5. **卡牌版权**：所有卡牌名称/文本/资产版权归 Blizzard；本库仅作非商业研究与开发用途。

## 7. 复现方式

```powershell
# 在项目根目录
$env:TEMP=$env:TMP='D:\DSH\Future\kamidai\.tmp'
node scripts/v73-deckdb-expand.mjs   # 生成 deck-db-v73.js 与 summary.json
node scripts/v73-deckdb-test.mjs     # 静态断言测试
```

## 8. 评测分桶说明（本次未重跑强度评测）

本次为卡组库扩充与分桶，**未重跑** v73 对局强度/胜率评测；现有评测入口仍为 `scripts/v73-deckpool-eval.mjs` 及 `training/v73/deckpool/`。分桶正确性已由测试静态保证：historical 记录不进入 `DECK_DB_CURRENT`，`selectDecks({bucket:'current'})` 结果不含任何 `historical` tier。后续如需在 current 池上重跑辨识/强度基线，应只引用 `DECK_DB_CURRENT`。
