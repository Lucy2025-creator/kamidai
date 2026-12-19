# KAMIDAI v7.0 · 训练/评测池去自创职业审计与修复说明

日期：2026-12-20
范围：训练 / 自对弈 / 消融 / 评测 / 牌组库数据池；**不含**游戏 UI 玩法层。

## 1. 口径与边界

- 炉石原版 11 职业（`HS_HERO_IDS`，见 `src/v5/cards.js`）：
  `warrior, paladin, priest, deathknight, warlock, demonhunter, mage, shaman, rogue, hunter, druid`。
- 自创主将（`KAMIDAI_CLASSES`）：`blade, shrine, oni, onmyo, shinobi`。
- **允许保留**：UI 选将/开局、自创起始牌组 `STARTER_DECKS` 本体、玩法回归测试中对自创主将的开局校验。
- **必须剔除**：RL/专家训练样本、自对弈与消融对局、评测对手池、贝叶斯推断/深度分析/快速适配数据池、`DECK_DB` 牌组库与测试用牌组。

## 2. 审计清单与结论

| # | 审计对象 | 结论 | 处理 |
|---|---------|------|------|
| 1 | `src/v5/deck-db.js`（DECK_DB） | 修复前含 5 套自创 starter（blade/shrine/oni/onmyo/shinobi 各 1） | 重建，仅保留 11 原版职业 |
| 2 | `scripts/v65-build-deckdb.mjs` | starter 循环遍历全量 `CLASSES`，混入自创；来源 json 未过滤 | 改为 `HS_HERO_IDS` 遍历，并在 `pushDeck` 加职业白名单防御 |
| 3 | `public/v5/hs/env.json`（41 套） | 全部为原版职业，无自创 | 无需清理 |
| 4 | `public/v5/hs/pro-decks.json`（15 套） | 全部为原版职业，无自创 | 无需清理 |
| 5 | `public/v5/hs/historical-decks.json`（132 套） | 全部为原版职业，无自创 | 无需清理 |
| 6 | `public/v5/hs/ladder.json` / `mastery.json` / `stats.json` | 镜像 env 或为卡牌目录统计，无自创牌组 | 无需清理 |
| 7 | `scripts/v66-rl-train.mjs` | 已有 `HERO_SET` 硬编码 11 职业防御；改为由 `HS_HERO_IDS` 派生（worker + 主线程） | 已修 |
| 8 | `scripts/v65-mastery-train.mjs` | DECK_DB 读取未过滤；合成 heroes 拼接了自创职业（`[...HS_HERO_IDS, ...CLASSES 非 HS]`） | DECK_DB 过滤 HS；合成 heroes 仅用 `HS_HERO_IDS` |
| 9 | `scripts/v63-hidden-train.mjs` / `v63-eval-core.mjs` | 起始牌组池从全量 `CLASSES` 构建；合成 heroes 混入自创 | 起始池与合成 heroes 均改为 `HS_HERO_IDS` |
| 10 | `scripts/v61-expert-train.mjs` / `v6-expert-train.mjs` / `v5-train.mjs` / `v5-hs-train.mjs` | 训练对局/起始牌组池遍历全量 `CLASSES` | 改为 `HS_HERO_IDS` |
| 11 | `src/v5/belief.js` | 索引直接读 DECK_DB，未做职业白名单 | 索引构建过滤 `HS_HERO_IDS` |
| 12 | `src/v5/deck-intel.js` | 委托 `belief.js`，无独立牌组池 | 随 belief 收口，无需改动 |
| 13 | `src/v5/deck-eval.js` | 环境对手池读 DECK_DB 未过滤 | `selectEnvOpponents` 过滤 `HS_HERO_IDS` |
| 14 | `src/v5/deck-analysis.js` | 相似环境牌组池读 DECK_DB 未过滤 | `similarMetaDecks` 过滤 `HS_HERO_IDS` |
| 15 | `src/v5/deck-adapt.js` | 快速适配对手池读 DECK_DB 未过滤 | 对手池过滤 `HS_HERO_IDS` |
| 16 | `src/v5/ai.js` | 无环境牌组时的兜底对手遍历全量 `CLASSES` | 兜底对手改为 `HS_HERO_IDS` |
| 17 | `scripts/v67-custom-deck-test.mjs` | `MIXED_HEROES` 含 blade/onmyo；报告 meta `heroes` 用全量 `CLASSES` | 职业列表改为 10 个原版职业；meta 用 `HS_HERO_IDS` |
| 18 | `scripts/v67-custom-deck-bench.mjs` | `MIXED_HEROES` 含 blade/onmyo/shinobi | 改为 10 个原版职业 |
| 19 | `scripts/v65-analysis-test.mjs` | 辅助函数校验用 `STARTER_DECKS.onmyo` | 改为 `STARTER_DECKS.mage` |
| 20 | `scripts/v65-intel-test.mjs` | 奥秘空采样用 `blade` | 改为 `mage` |
| 21 | `scripts/v67-strategic-ablation.mjs` / `v67-hidden-eval.mjs` / `v67-intel-eval.mjs` / `v68-soloparity.mjs` | DECK_DB 消费处未做职业防御 | 均加 `HS_HERO_IDS.includes(d.heroId)` 过滤 |
| 22 | `scripts/v65-test.mjs` | 断言「全部 16 职业在 DECK_DB 有牌组」，与新口径冲突 | 改为断言 11 原版职业全覆盖、DECK_DB 不含自创 |
| 23 | `third_party/SoloStone/sim/HsSim/Simulation.cs` / `HiddenRunner.cs` / `plugin/LocalDecks.cs` | 静态扫描无任何自创职业 id；`classic` suite 由 `LocalDecks.All` 派生，为原版炉石引擎 | 无需改动（见 §5） |
| 24 | `training/v67/custom-deck-test.json` / `custom-deck-bench.json` | 旧快照含 blade/onmyo/shinobi 样本 | 代码修复后重跑，已更新为纯原版职业 |

## 3. DECK_DB 清理前后计数

### 清理前（204 套）

| 职业 | 套数 | 职业 | 套数 |
|------|------|------|------|
| druid | 21 | warlock | 21 |
| shaman | 20 | mage | 17 |
| rogue | 18 | priest | 18 |
| warrior | 19 | deathknight | 16 |
| demonhunter | 17 | paladin | 17 |
| hunter | 15 | **blade** | **1** |
| **shrine** | **1** | **oni** | **1** |
| **onmyo** | **1** | **shinobi** | **1** |

自创合计 5 套，全部为 starter 来源。

### 清理后（199 套，`heroId` 集合 ⊆ 11 原版职业）

| 来源 | 套数 |
|------|------|
| env（天梯标准/狂野） | 41 |
| pro（职业赛事） | 15 |
| historical（历史流派） | 132 |
| starter（原版起始） | 11 |
| **合计** | **199** |

职业分布：druid 21 / shaman 20 / rogue 18 / warrior 19 / demonhunter 17 / warlock 21 / mage 17 / priest 18 / deathknight 16 / paladin 17 / hunter 15；自创 0 套。

## 4. 修改 / 新增文件清单

### 脚本（修改）
- `scripts/v65-build-deckdb.mjs`
- `scripts/v66-rl-train.mjs`
- `scripts/v65-mastery-train.mjs`
- `scripts/v63-hidden-train.mjs`
- `scripts/v63-eval-core.mjs`
- `scripts/v61-expert-train.mjs`
- `scripts/v6-expert-train.mjs`
- `scripts/v5-train.mjs`
- `scripts/v5-hs-train.mjs`
- `scripts/v67-custom-deck-test.mjs`
- `scripts/v67-custom-deck-bench.mjs`
- `scripts/v65-analysis-test.mjs`
- `scripts/v65-intel-test.mjs`
- `scripts/v67-strategic-ablation.mjs`
- `scripts/v67-hidden-eval.mjs`
- `scripts/v67-intel-eval.mjs`
- `scripts/v68-soloparity.mjs`
- `scripts/v65-test.mjs`

### 源码（修改）
- `src/v5/belief.js`
- `src/v5/deck-eval.js`
- `src/v5/deck-analysis.js`
- `src/v5/deck-adapt.js`
- `src/v5/ai.js`
- `src/v5/V5Modes.jsx`（构筑面板默认主将由 `blade` 改为 `mage`；自创主将仍可在职业按钮中手动选择，UI 玩法支持保留）

### 新增
- `scripts/v70-class-pool-test.mjs` — 纯 Node assert 职业池审计测试（可入 CI）。

### 重建 / 重跑产物
- `src/v5/deck-db.js`（由 `v65-build-deckdb.mjs` 重建，199 套）
- `training/v67/custom-deck-test.json`（15/15 通过）
- `training/v67/custom-deck-bench.json`（14 套）

### 未触碰（按约束）
- `README.md`、`package.json`、`src/v5/update.js`、`src/v5/expert-weights.js`（只读）、监控 worktree `D:\DSH\Future\kamidai-monitor`。

## 5. SoloStone suite 结论

- `Simulation.cs` 中 `DeckIds("classic")` 派生自 `LocalDecks.All`（排除 modern proof 套）；`HiddenRunner.cs` 默认 suite 为 `classic`，未自带自创牌组。
- 静态扫描 `Simulation.cs` / `HiddenRunner.cs` / `LocalDecks.cs`：未出现 `blade / shrine / oni / onmyo / shinobi` 任何自创职业 id。
- SoloStone 为第三方原版炉石模拟引擎，其职业体系来自 SabberStone `CardClass`，不含本项目自创主将。结论：**hidden classic suite 全部为原版职业，无需修复**。

## 6. 回归测试结果

| 命令 | 结果 |
|------|------|
| `node scripts/v70-class-pool-test.mjs` | ✅ passed（18 项断言全部通过，退出码 0） |
| `node scripts/v5-test.mjs` | ✅ 130987 passed / 0 failed |
| `node scripts/v65-test.mjs` | ✅ 70 passed / 0 failed |
| `node scripts/v65-analysis-test.mjs` | ✅ 通过（DECK_DB 11 职业抽样，199 套） |
| `node scripts/v67-custom-deck-test.mjs` | ✅ 15/15 通过 |
| `node scripts/v67-custom-deck-bench.mjs` | ✅ 14 套，平均 258 ms/套 |
| `node scripts/v67-intel-test.mjs` | ✅ 41 通过 / 0 失败 |
| `node scripts/v67-strategic-test.mjs` | ✅ 21 通过 / 0 失败 |
| `node scripts/v65-intel-test.mjs` | ✅ 33 通过 / 0 失败 |
| `node scripts/v65-historical-test.mjs` | ✅ 132 套，规则全部通过 |
| `node scripts/v65-cdp-test.mjs` | ✅ 26 通过 / 0 失败（预览 127.0.0.1:5178、CDP 9223 均在线） |

说明：
- `v67-custom-deck-test` 覆盖 10 套混合职业 + 3 套边界（全中立 / 24 张 / 重复传说）+ 1 套环境对照 + 1 次对象卡表回放，全部为原版职业。
- `v67-strategic-test` / `v67-intel-test` / `v65-intel-test` 等原有期望值无需调整（职业集合未变，仅剔除自创）。
- 生产包已重新 `vite build`（构建时需把 `TEMP`/`TMP` 指向项目内可写临时目录，规避系统临时目录 esbuild 二进制删除被拒的环境问题）。

## 7. 保留的 UI 玩法边界

- `STARTER_DECKS` 中 5 套自创起始牌组本体保留；UI 职业按钮、选将、开局、远征/乱斗等玩法链路不变。
- `v5-test.mjs` 中针对自创主将的内核/开局校验保留为**玩法回归测试**，不进入训练/评测数据池。
- `profile.js` 首次进入生成的玩家牌组清单仍含自创起始构筑（UI 收藏层），不属于训练/评测池；如需后续收口可另行评估。

## 8. 发现但本次未修的问题

1. **历史训练快照未重处理**：`training/rl/state.json`、各 `checkpoint-iter-*.json`、`card-understanding.json`、`training/v67/rl-expanded/`、`training/v68-*.json` 等历史产物中仍夹带自创卡牌的元数据/统计。这是过去 10.2M 局训练的固化结果，重新清洗代价高且不影响新训练链路；后续重跑训练时会随新样本自然再生。
2. **后台续跑进程**：审计时已有一个 `v66-rl-train.mjs --resume` 后台进程在跑，其启动时加载的是旧牌库（204 套含自创）。本任务未终止该进程；它结束后，新一轮训练会使用清洗后的 199 套牌库。
3. **旧报告文案**：`scripts/v67-rl-report.mjs` 中两处散文仍写「DECK_DB 204 套」，描述的是上一轮训练快照；报告重新生成前数字会保持陈旧，未改代码以免改写历史口径。
4. **遗留分析/工具脚本**：`scripts/v5-solvability.mjs`（CLI 全职业探测）、`scripts/analyze-cards.mjs`、`card-dsl.mjs`、`cards-data.mjs` 仍引用自创职业/ motif；它们是卡牌 DSL 与单机分析工具，不是训练/评测牌组池，本次未动。
5. **SoloStone 未跑 C# 小样本**：v70 测试对 SoloStone 采用静态源码校验（suite 派生关系 + 自创 id 扫描）；未在本机编译运行 HsSim 对局样本。
