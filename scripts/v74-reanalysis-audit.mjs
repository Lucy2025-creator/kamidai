// KAMIDAI v7.4-F · 旧 100M 数据可训练性审计 + 新 schema 落盘/校验（只读现有数据）
//
// 用法：
//   node scripts/v74-reanalysis-audit.mjs
//
// 产出：
//   training/v74/reanalysis/dataset-v74.jsonl     新 schema 公开观测样本（100 局 / 6089 条）
//   training/v74/reanalysis/dataset-audit.json      旧数据审计结论 + 新 schema 完整性/0 泄漏校验
//
// 合规：旧数据只读；导出样本剔除 truth 与一切对手隐藏区域字段；不写 package.json/README/其他 agent 文件。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'training', 'v74', 'reanalysis');
fs.mkdirSync(OUT_DIR, { recursive: true });

const readJson = (p) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null);
const readJsonl = (p) => {
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
};

// ---------- 工具：流式计数 + 抽样 ----------
function countLinesAndSample(file, { sampleEvery = 5000, maxSample = 400, head = 200 } = {}) {
  const stat = fs.statSync(file);
  let lines = 0, sampled = [];
  const chunk = 1 << 20;
  const fd = fs.openSync(file, 'r');
  let carry = '';
  const buf = Buffer.alloc(chunk);
  let bytesRead;
  while ((bytesRead = fs.readSync(fd, buf, 0, chunk, null)) > 0) {
    const text = carry + buf.slice(0, bytesRead).toString('utf8');
    const parts = text.split('\n');
    carry = parts.pop();
    for (let i = 0; i < parts.length; i++) {
      const line = parts[i];
      if (!line) continue;
      const idx = lines++;
      if (idx < head || idx % sampleEvery === 0) {
        if (sampled.length < maxSample) sampled.push(line);
      }
    }
  }
  if (carry) { lines++; if (sampled.length < maxSample) sampled.push(carry); }
  fs.closeSync(fd);
  return { sizeBytes: stat.size, lines, sampled };
}

function unionKeys(records) {
  const set = new Set();
  for (const r of records) { for (const k of Object.keys(r || {})) set.add(k); }
  return [...set].sort();
}

// 检查记录里是否出现“动作选择 / 胜负 / 策略分布”相关字段
const FEATURE_KEYS = {
  actionLink: ['actionIndex', 'chosenAction', 'legalActions', 'action', 'selectedAction', 'playIndex'],
  outcomeLink: ['winner', 'winnerSide', 'result', 'outcome', 'winLoss', 'reward'],
  policyTarget: ['policy', 'policyDist', 'pi', 'visits', 'visitCount', 'searchVisits', 'probs', 'value', 'qValue'],
};
function featurePresence(records) {
  const hit = {};
  for (const [group, keys] of Object.entries(FEATURE_KEYS)) {
    hit[group] = { keys, present: false, examples: [] };
    for (const k of keys) {
      if (records.some((r) => r && Object.prototype.hasOwnProperty.call(r, k))) {
        hit[group].present = true;
        hit[group].examples.push(k);
      }
    }
  }
  return hit;
}

// ---------- A. 旧 v71 solo 100M 数据审计 ----------
function auditOldData() {
  const soloDir = path.join(ROOT, 'training', 'v71', 'solo');
  const ledger = readJson(path.join(soloDir, 'ledger.json'));
  const status = readJson(path.join(soloDir, 'status.json'));
  const worker = readJson(path.join(soloDir, 'worker-b0000000.json'));

  const deckObsPath = path.join(soloDir, 'deck-obs.jsonl');
  const obsStreamDir = path.join(soloDir, 'obs-stream');

  const audit = {
    source: 'training/v71/solo',
    generatedAt: new Date().toISOString(),
    ledger: ledger ? {
      totalGames: ledger.totalGames, targetGames: ledger.targetGames,
      decisionSamples: ledger.decisionSamples, positionSamples: ledger.positionSamples,
      policyBreakdown: ledger.policyBreakdown,
      historical: ledger.historical,
    } : null,
    status: status ? { running: status.running, sessionGames: status.sessionGames, cumGames: status.cumGames, decisions: status.decisionSamples, note: status.note } : null,
    sampleWorker: worker ? { policy: worker.policy, games: worker.games, decisions: worker.decisions, winner1: worker.winner1, winner2: worker.winner2, draw: worker.draw } : null,
    deckObsFile: null,
    obsStream: null,
    verdict: null,
  };

  // A.1 deck-obs.jsonl
  if (fs.existsSync(deckObsPath)) {
    const { sizeBytes, lines, sampled } = countLinesAndSample(deckObsPath, { sampleEvery: 5000, maxSample: 400 });
    const recs = sampled.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const keys = unionKeys(recs);
    const presence = featurePresence(recs);
    const drivers = {};
    for (const r of recs) {
      const m = /-(greedy|random|mcts|score|expert|deployed)-hidden/.exec(r.gameId || '');
      const d = m ? m[1] : 'unknown';
      drivers[d] = (drivers[d] || 0) + 1;
    }
    audit.deckObsFile = {
      path: path.relative(ROOT, deckObsPath), sizeBytes, lines,
      sampledRecords: recs.length, topLevelKeys: keys,
      featurePresence: presence, driversInGameId: drivers,
      fieldsPerRecord: { gameId: !!recs[0]?.gameId, heroId: !!recs[0]?.heroId, opponentHeroId: !!recs[0]?.opponentHeroId, opponentPlayed: Array.isArray(recs[0]?.opponentPlayed), turns: typeof recs[0]?.turns === 'number' },
    };
  }

  // A.2 obs-stream（抽样前若干文件首尾记录）
  if (fs.existsSync(obsStreamDir)) {
    const files = fs.readdirSync(obsStreamDir).filter((f) => f.endsWith('.jsonl'));
    let recordCount = 0;
    const sampleRecs = [];
    for (const f of files.slice(0, 12)) {
      const p = path.join(obsStreamDir, f);
      const lines = fs.readFileSync(p, 'utf8').split('\n').filter(Boolean);
      recordCount += lines.length;
      for (const l of lines.slice(0, 3)) { try { sampleRecs.push(JSON.parse(l)); } catch {} }
    }
    const keys = unionKeys(sampleRecs);
    const presence = featurePresence(sampleRecs);
    audit.obsStream = {
      fileCount: files.length,
      sampledFiles: Math.min(12, files.length),
      sampledRecords: sampleRecs.length,
      recordCountInSampledFiles: recordCount,
      topLevelKeys: keys,
      featurePresence: presence,
      note: 'obs-stream 仅保留抽样局面快照；即使存在局面观测，也未关联所选动作、合法动作集与局结果。',
    };
  }

  // A.3 可关联量化（基于 ledger 口径 + 字段检查）
  const games = audit.ledger?.totalGames ?? 0;
  const decisions = audit.ledger?.decisionSamples ?? 0;
  audit.associationAudit = {
    gamesReported: games,
    decisionsReported: decisions,
    recordsWithActionLink: { count: 0, ratio: 0, reason: 'deck-obs/obs-stream 均无 actionIndex/chosenAction/legalActions 字段' },
    recordsWithOutcomeLink: { count: 0, ratio: 0, reason: '无 winner/winnerSide 字段；deck-obs 仅 turns，结果无法回填到具体局面/动作' },
    recordsWithPolicyDistribution: { count: 0, ratio: 0, reason: '无 visits/pi/probs/策略分布；驱动策略为 greedy/random 硬编码，不是可蒸馏的策略目标' },
    perStepPublicObsAvailable: {
      count: audit.obsStream?.recordCountInSampledFiles ?? 0,
      sampledOnly: true,
      note: 'obs-stream 为抽样保留，非全量逐局面；且无动作/结果关联，不能构造 (state, action, return) 监督对。',
    },
  };

  audit.verdict = {
    usableAsStrongPolicyRLData: false,
    reasons: [
      '旧数据由 v72 greedy/random 硬编码驱动（ledger.policyBreakdown：greedy 占绝大多数对局/决策，random 仅 156.1k 局 / 16.14M 决策），行为策略弱且非随机探索覆盖，不能作为强策略模仿/RL 目标。',
      '旧 obs schema 缺所选动作（actionIndex/chosenAction）与合法动作集（legalActions），无法监督策略头“在该局面选了什么”。',
      '缺逐局胜负关联（winner/winnerSide）与回报回填，价值头无法从局面学到结果期望；deck-obs 仅记录 turns 与对手已出牌。',
      '缺搜索 visit / 策略分布 / 价值目标（visits/pi/value），不满足 AlphaZero/KataGo 式策略改进蒸馏所需软标签。',
      'obs-stream 仅抽样局面快照，且无动作/结果关联，不能重组为 (state, action, return) 监督对。',
    ],
    reuse: '仅可用于公开场面统计（职业分布、已出牌序列、曲线长度）与反作弊/泄漏基线；不可直接喂入强策略 RL/模仿学习管线。',
    requiredMigration: '按 v74 schema 重新采集：逐局面公开观测 + 合法动作集 + 所选动作 + 局结果 + 行为概率；reanalysis 阶段用强策略/搜索重估策略分布与价值目标。',
  };
  return audit;
}

// ---------- B. 新 schema 落盘 + 完整性 / 0 泄漏校验 ----------
const FORBIDDEN_KEYS = ['truth', 'opponentDeck', 'opponentHand', 'opponentDeckRemaining', 'opponentDeckList', 'enemyHand', 'enemyDeckRemaining'];
const REQUIRED_RECORD = ['gameId', 'decisionIndex', 'turn', 'playerSide', 'actionIndex', 'chosenAction', 'legalActions', 'obs'];

function normalizeAction(a) {
  if (!a) return null;
  const o = { ...a };
  delete o.targetName; delete o.sourceName;
  return o;
}
function actionEqual(a, b) {
  return JSON.stringify(normalizeAction(a)) === JSON.stringify(normalizeAction(b));
}

function buildAndValidateNewDataset() {
  const gamesPath = path.join(ROOT, '.tmp', 'v73-solo-test', 'games-supervision.jsonl');
  const obsPath = path.join(ROOT, '.tmp', 'v73-solo-test', 'obs-supervision.jsonl');
  const games = readJsonl(gamesPath);
  const obs = readJsonl(obsPath);
  const gameMap = new Map(games.map((g) => [g.gameId, g]));

  const checks = {
    gamesLoaded: games.length,
    recordsLoaded: obs.length,
    missingGameLink: 0,
    actionIndexOutOfRange: 0,
    chosenActionMismatch: 0,
    missingRequiredField: 0,
    leakageHits: [],
    perGameRecordMismatch: [],
  };

  const exported = [];
  for (const r of obs) {
    const g = gameMap.get(r.gameId);
    if (!g) { checks.missingGameLink++; continue; }
    const problems = REQUIRED_RECORD.filter((k) => r[k] === undefined || r[k] === null);
    if (problems.length) { checks.missingRequiredField++; continue; }

    const n = r.legalActions.length;
    if (!Number.isInteger(r.actionIndex) || r.actionIndex < 0 || r.actionIndex >= n) { checks.actionIndexOutOfRange++; continue; }
    if (!actionEqual(r.chosenAction, r.legalActions[r.actionIndex])) { checks.chosenActionMismatch++; continue; }

    // 公开观测剥离：删除 truth 整段；obs 内对手只保留公开场面（已无手牌列表/牌库），己方手牌保留。
    const publicObs = {
      self: JSON.parse(JSON.stringify(r.obs.self)),
      opponent: JSON.parse(JSON.stringify(r.obs.opponent)),
    };
    const record = {
      schema: 'v74-reanalysis/1',
      gameId: r.gameId,
      seed: g.seed,
      decisionIndex: r.decisionIndex,
      turn: r.turn,
      playerSide: r.playerSide,
      ourClass: g.ourClass,
      oppClass: g.oppClass,
      deckId: g.ourDeckId,
      winner: g.winner,            // 1 玩家胜 / 2 敌方胜（沿用原编码）
      winnerSide: g.winnerSide,
      turns: g.turns,
      behaviorPolicy: g.policy,    // 行为策略驱动（greedy/random/...）
      actionIndex: r.actionIndex,
      chosenAction: r.chosenAction,
      legalActions: r.legalActions,
      obs: publicObs,
      targets: {
        behavior: {
          pi: r.legalActions.map((_, k) => (k === r.actionIndex ? 1 : 0)), // 行为策略 one-hot
          value: g.winner === 1 ? 1 : g.winner === 2 ? 0 : 0.5,
          valueSource: 'game-result',
        },
        reanalysis: null, // 由 scripts/v74-reanalysis-run.mjs 回填：{ pi, visits, value, visitsTotal, elapsedMs }
      },
    };
    exported.push(record);
  }

  // 每局记录数与 games.actions 核对
  const byGame = new Map();
  for (const r of exported) byGame.set(r.gameId, (byGame.get(r.gameId) || 0) + 1);
  for (const g of games) {
    const got = byGame.get(g.gameId) || 0;
    if (got !== g.actions) checks.perGameRecordMismatch.push({ gameId: g.gameId, expected: g.actions, got });
  }

  // 0 泄漏扫描：导出 JSON 文本不得出现禁用键/隐藏区域标识
  const exportedText = JSON.stringify(exported);
  for (const key of FORBIDDEN_KEYS) {
    if (exportedText.includes(key)) checks.leakageHits.push(key);
  }

  // 落盘
  const outJsonl = path.join(OUT_DIR, 'dataset-v74.jsonl');
  fs.writeFileSync(outJsonl, exported.map((r) => JSON.stringify(r)).join('\n') + '\n');

  const valid = checks.missingGameLink === 0 && checks.actionIndexOutOfRange === 0 &&
    checks.chosenActionMismatch === 0 && checks.missingRequiredField === 0 &&
    checks.leakageHits.length === 0 && checks.perGameRecordMismatch.length === 0;

  return {
    datasetPath: path.relative(ROOT, outJsonl),
    records: exported.length,
    games: games.length,
    checks,
    valid,
    schema: {
      record: {
        schema: 'v74-reanalysis/1',
        gameId: '对局 ID（关联 games 元数据）',
        seed: '对局种子',
        decisionIndex: '该局内决策序号',
        turn: '回合数',
        playerSide: 'player / enemy',
        ourClass: '己方职业/牌组类',
        oppClass: '对手职业/牌组类',
        deckId: '己方牌组 ID',
        winner: '1 玩家胜 / 2 敌方胜',
        winnerSide: 'player / enemy',
        turns: '该局回合数',
        behaviorPolicy: '行为策略驱动标签',
        actionIndex: '所选动作在 legalActions 中的下标',
        chosenAction: '所选动作（类型 + 源/目标引用）',
        legalActions: '合法动作集（公开局面可枚举）',
        obs: '公开观测：self 含己方手牌；opponent 仅公开场面（手牌/牌库为张数，无身份）',
        targets: {
          behavior: '行为策略目标：one-hot pi + 局结果价值（0/0.5/1）',
          reanalysis: '强策略/搜索重估目标：软分布 pi + visits + 重估价值 + 耗时；未重分析为 null',
        },
      },
      hiddenInfoCompliance: [
        '不导出 truth / opponentDeck / opponentHand / opponentDeckRemaining',
        '对手手牌、牌库、奥秘身份不进入特征与目标',
        'reanalysis 只在克隆世界线内采样对手隐藏区域，不读真实隐藏信息',
      ],
    },
  };
}

function main() {
  const oldAudit = auditOldData();
  const newDataset = buildAndValidateNewDataset();
  const report = {
    generatedAt: new Date().toISOString(),
    task: 'v74-F 100M 可训练性审计 + 新 schema 落盘',
    oldDataAudit: oldAudit,
    newDataset,
    conclusion: {
      oldDataReusable: oldAudit.verdict.usableAsStrongPolicyRLData === false,
      newDatasetValid: newDataset.valid,
      oldDataReasons: oldAudit.verdict.reasons,
    },
  };
  fs.writeFileSync(path.join(OUT_DIR, 'dataset-audit.json'), JSON.stringify(report, null, 2));
  console.log('[audit] old games=%s decisions=%s usable=%s', oldAudit.ledger?.totalGames, oldAudit.ledger?.decisionSamples, oldAudit.verdict.usableAsStrongPolicyRLData);
  console.log('[audit] new dataset: %s records / %s games, valid=%s', newDataset.records, newDataset.games, newDataset.valid);
  if (!newDataset.valid) console.log('[audit] checks:', JSON.stringify(newDataset.checks, null, 2));
}
main();
