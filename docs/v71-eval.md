# KAMIDAI v7.1 隐藏信息评测说明（v71-eval）

本目录配套脚本：`scripts/v71-eval.mjs`；产物目录：`training/v71/eval/`。
脚本只负责评测与门禁判定，**不修改** `src/v5/expert-weights.js`、README、package.json、训练台账与旧 v70 脚本。

## 1. 评测协议

- **严格隐藏信息**：模型与特征只使用公开观测（场面、血量/护甲、手牌张数、法力、武器、牌库张数、奥秘数量、任务/地标明牌、已打出的牌）与己方手牌；不读取对手手牌内容、牌库内容与顺序、奥秘身份、英雄牌或任何真相字段。
  - 运行时自检：篡改对手手牌 `cardId` 后，20 维特征向量必须不变；静态自检：`stateFeatures` 内对手手牌仅引用张数。
- **双向换边**：每对对局打两局，两局双方互换先后手/位置（g1：我方 player；g2：我方 enemy），消除先手偏差；每局记录我方所处位置（`sideBalance.playerGames / enemyGames`）。
- **牌池**：仅炉石原版 11 职业（warrior/mage/paladin/hunter/druid/rogue/shaman/warlock/priest/demonhunter/deathknight），牌组来自 `DECK_DB`。
- **确定性**：每对对局 `seed = seedBase + pair * 104729`；g1/g2 共用同一 seed。
- **陪练策略**（`src/v5/v70-bots.js`）：
  - `random`：均匀随机合法动作；
  - `greedy`：公开信息启发式（quickPolicyAction）；
  - `score`：1-ply 盘面评分，克隆每个合法动作按公开信息估值；
  - `mcts`：简化 MCTS，固定 playout 预算（默认 8），公开启发式 rollout，未实现后验确定化加权与节点共享。

## 2. 命令示例

### 2.1 基线：当前部署权重对 4 个陪练各 1000 局（双向换边 = 500 对）

```powershell
node scripts/v71-eval.mjs --games 1000 --workers 4 --out baseline-deployed --save-games
```

### 2.2 候选模型最终评测（≥1000 局/对手）

```powershell
node scripts/v71-eval.mjs `
  --model training/v71/train/candidate.json `
  --games 1000 --workers 4 --out candidate --save-games
```

### 2.3 候选 vs 上一代 / 部署权重自对弈对照

```powershell
node scripts/v71-eval.mjs `
  --model training/v71/train/candidate.json `
  --prev-model src/v5/expert-weights.js `
  --games 1000 --workers 4 --out candidate-vs-deployed
```

### 2.4 快速自检（100 局小样本 + 隐藏信息 / Wilson / 换边校验）

```powershell
node scripts/v71-eval.mjs --smoke
```

### 2.5 常用参数

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `--model <path>` | 部署权重 | 我方模型：`.js` 模块默认/命名导出 `EXPERT_MODEL`，或 JSON `{vModel:{bias,w}}` / 顶层 `{bias,w}`，可选 `policyModel` |
| `--prev-model <path>` | 无 | 上一代/部署权重对照；候选对其自对弈 |
| `--opponent random,greedy,score,mcts` | 全部 | 逗号分隔；`none` 跳过陪练（仅跑 `--prev-model` 自对弈对照） |
| `--games <n>` | 1000 | 每对手总对局数（双向换边，必须成对；奇数向下取偶） |
| `--workers <1-4>` | 4 | worker_threads 并发；硬上限 4，避免抢占并行训练 CPU |
| `--policy auto\|vModel\|policyModel` | auto | auto：有 policyModel 用 policyModel，否则 vModel；结果记录实际使用模式 |
| `--mcts-budget <n>` | 8 | MCTS 每决策 playout 预算 |
| `--seed-base <n>` | 7107101 | 确定性种子基准 |
| `--out <name>` | eval | 产物 `training/v71/eval/<name>.json` |
| `--save-games` | 关 | 落盘逐局压缩记录 `[pair, ourSide, result, winner, turns]` |
| `--min-games <n>` | 1000 | 门禁最少局数 |
| `--thresh-random / --thresh-greedy / --thresh-score / --thresh-mcts` | 0.90/0.60/0.50/0.65 | 分项点估计阈值 |
| `--thresh-prev` | 0.55 | 对照模型胜率阈值 |

## 3. 统计口径

- **局为单位**：每局是一个独立观测；平局记 **0.5 胜**。
- 胜率：`winrate = (wins + 0.5 * draws) / games`。
- **Wilson 95% 置信区间**（二项比例，z = 1.96）：

  ```
  p̂ = score / games
  center = (p̂ + z²/(2n)) / (1 + z²/n)
  half   = z · sqrt(p̂(1-p̂)/n + z²/(4n²)) / (1 + z²/n)
  CI     = [max(0, center - half), min(1, center + half)]
  ```

  其中 `score = wins + 0.5 * draws`。
- **平局处理**：不计入胜也不计入负，按半胜进入胜率与 CI；`wins/losses/draws` 单独输出。
- 配对说明：两局互换位置组成一对；CI 按局独立计算，**未按配对做去相关**（配对显著性见局限）。

## 4. 门禁判定（严格）

只有以下条件**全部**满足，`gate.replace = true`：

1. **局数 + CI**：每个指定对手 `games ≥ min-games`（默认 1000）且 95%CI 下界 `> 0.50`；
2. **分项点估计**：
   - vs random ≥ 0.90
   - vs greedy ≥ 0.60
   - vs score ≥ 0.50
   - vs mcts ≥ 0.65
3. **对照模型**（若提供 `--prev-model`）：候选对其胜率 ≥ 0.55 且 95%CI 下界 `> 0.50`；
4. 无任何一项失败。

每条检查在产物 JSON 的 `gate.checks[]` 中给出 `pass` 与理由；`replace` 仅为布尔判定，脚本不会自动替换部署权重。

## 5. 产物 JSON 结构

```json
{
  "schema": 1,
  "protocol": "...",
  "model": { "source": "...", "policyMode": "vModel|policyModel", "policyModelUsed": false, "bias": 0.0423, "wLen": 20 },
  "comparePrev": { "source": "...", "policyMode": "vModel" } | null,
  "config": { "games": 1000, "pairs": 500, "workers": 4, "thresholds": { "random": 0.90, "greedy": 0.60, "score": 0.50, "mcts": 0.65 }, "prevThresh": 0.55 },
  "selfChecks": ["Wilson CI 校验通过...", "隐藏信息静态/运行时校验通过..."],
  "results": [{
    "name": "random", "kind": "bot",
    "games": 1000, "wins": 0, "losses": 0, "draws": 0,
    "winrate": 0.0, "score": 0.0, "ci95": { "lower": 0, "upper": 0 },
    "avgTurns": 0.0, "avgDecisionMs": 0.0, "gamesPerSec": 0.0, "elapsedSec": 0.0,
    "failures": 0, "sideBalance": { "playerGames": 500, "enemyGames": 500 },
    "firstPlayerWinrate": 0.0,
    "gamesDetail": [[0, "player", 1, "player", 16]]
  }],
  "gate": { "replace": false, "checks": [{ "name": "random", "pass": false, "reason": "..." }], "thresholdTable": {} },
  "elapsedSec": 0.0, "gamesPerSec": 0.0
}
```

## 6. 局限

- **JS 引擎非 SoloStone 真实规则**：对局由 `src/v5/engine.js` 模拟，卡牌效果/触发与完整 Hearthstone 规则存在差异；胜率仅作内部相对参照，不代表天梯或职业 AI 水平。
- **陪练池偏弱**：random/greedy/score/mcts 均为启发式或简化搜索；mcts 未实现后验确定化加权、信念采样加权与跨局面节点共享，预算与深度受限。
- **样本量与显著性**：1000 局/对手的 Wilson CI 未按配对去相关；两局换边之间存在配对依赖，CI 偏窄；候选与上一代的对照需更大样本或配对检验才能下显著结论。
- **模型策略口径**：评测中我方策略为「quickPolicy 基线 + 候选动作上按模型价值选期望最优」，与部署端 `expertChooseAction` 的斩杀搜索/连招前瞻/推演强度不完全等同；跨版本比较时须保持同一策略口径。
- **隐藏信息自检**：运行时校验覆盖特征向量对对手手牌内容的不变性；不排除引擎内部其他路径（如 rollout 信念采样）在推演中使用采样后的世界线——该采样不读取真实隐藏内容。
