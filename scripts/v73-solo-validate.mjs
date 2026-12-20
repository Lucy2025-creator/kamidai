// KAMIDAI v7.3 · SoloStone 隐藏信息管线验收脚本（独立测试目录 / 独立二进制，不碰运行中 v71 管线）
//
// 验收项：
//   1. 等价性：同 seed 小批对比 v72(.tmp/hssim-opt) 与 v73(.tmp/hssim-v73) 在 greedy/random 下逐局结果；
//   2. 泄漏检查：score/mcts 观测中对手手牌/牌库/奥秘不得暴露 cardId；
//   3. 性能：greedy/random/score/mcts 的 gps、耗时、决策/局面密度；
//   4. mix 调度：0–1M 热身 random ≤10% 之后归零，1M–30M 内部强 AI，30M–60M 外部开源引入，
//      60M–100M 50% 自对弈 + 50% 对外挑战；桥接 blocked 期间对应对局 0 派发；
//   5. 旧管线未受干扰：training/v71/solo 状态仍 running 且累计不回退。
//
// 产物：training/v73/solo/{validation,equivalence,leakage-check,mix-design}.json
// 用法：node scripts/v73-solo-validate.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { DECK_DB } from '../src/v5/deck-db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(ROOT, '.tmp');
const TEST_DIR = path.join(TMP, 'v73-solo-test');
const OUT_DIR = path.join(ROOT, 'training', 'v73', 'solo');

const EXE_V73 = path.join(TMP, 'hssim-v73', 'bin', 'Release', 'net10.0', 'HsSim.exe');
const EXE_V72 = path.join(TMP, 'hssim-opt', 'bin', 'Release', 'net10.0', 'HsSim.exe');

const GAMES_EQUIV = Number(process.env.VAL_GAMES_EQUIV || 200);
const GAMES_NEW = Number(process.env.VAL_GAMES_NEW || 300);
const WORKERS = Number(process.env.VAL_WORKERS || 2);
const SEED_START = 0;

const DEFAULT_DECKS = [
  'mage', 'warrior', 'priest', 'mage-frost', 'warrior-control',
  'priest-combo', 'paladin', 'paladin-control',
  'proof-mage', 'proof-warrior',
  'core-2026-1', 'core-2026-2', 'core-2026-3', 'core-2026-4',
  'core-reprints-1', 'core-reprints-2',
  'standard-spike1-druid', 'standard-batch-1-1', 'standard-batch-1-2',
  'pool-pilot-paladin-v1', 'pool-pilot-mage-v1',
  'death-knight-v1-rainbow', 'death-knight-v1-frost', 'death-knight-v1-unholy',
];

// 牌组 → 引擎职业（按 Simulation.Deck 分支推断；与 probe 实测 failures=0 对应）。
const DECK_CLASS = {
  mage: 'MAGE', 'mage-frost': 'MAGE', 'proof-mage': 'MAGE', 'pool-pilot-mage-v1': 'MAGE',
  warrior: 'WARRIOR', 'warrior-control': 'WARRIOR', 'proof-warrior': 'WARRIOR',
  priest: 'PRIEST', 'priest-combo': 'PRIEST',
  paladin: 'PALADIN', 'paladin-control': 'PALADIN', 'pool-pilot-paladin-v1': 'PALADIN',
  'core-2026-1': 'ROGUE', 'core-2026-2': 'ROGUE', 'core-2026-3': 'ROGUE', 'core-2026-4': 'ROGUE',
  'core-reprints-1': 'ROGUE', 'core-reprints-2': 'ROGUE',
  'standard-spike1-druid': 'DRUID',
  'standard-batch-1-1': 'WARRIOR', 'standard-batch-1-2': 'WARLOCK',
  'death-knight-v1-rainbow': 'DEATHKNIGHT', 'death-knight-v1-frost': 'DEATHKNIGHT', 'death-knight-v1-unholy': 'DEATHKNIGHT',
};

function dotnetEnv() {
  return {
    ...process.env,
    DOTNET_ROOT: path.join(TMP, 'dotnet-sdk'),
    PATH: path.join(TMP, 'dotnet-sdk') + ';' + (process.env.PATH || ''),
    DOTNET_CLI_HOME: path.join(TMP, 'dotnet-home'),
    NUGET_PACKAGES: path.join(TMP, 'nuget-packages'),
    TEMP: path.join(TMP, 't'), TMP: path.join(TMP, 't'),
    APPDATA: path.join(TMP, 'appdata'),
    LOCALAPPDATA: path.join(TMP, 'appdata/Local'),
    DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    DOTNET_NOLOGO: '1',
    DOTNET_TieredPGO: '1',
  };
}

function runHidden({ exe, policy, games, recordsOut, obsOut, obsGames, gamesOut, obsRatio, obsStep }) {
  const args = [
    'hidden', '--games', String(games), '--seeds', `${SEED_START}..${SEED_START + games - 1}`,
    '--policy', policy, '--workers', String(WORKERS),
    '--decks', DEFAULT_DECKS.join(','),
  ];
  if (recordsOut) args.push('--records-out', recordsOut);
  if (obsOut) args.push('--obs-out', obsOut, '--obs-games', String(obsGames ?? games));
  if (gamesOut) args.push('--games-out', gamesOut);
  if (obsRatio != null) args.push('--obs-ratio', String(obsRatio));
  if (obsStep != null) args.push('--obs-step', String(obsStep));

  return new Promise((resolve) => {
    const child = spawn(exe, args, { cwd: ROOT, env: dotnetEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', () => {
      const line = (err + '\n' + out).split('\n').map((s) => s.trim()).reverse().find((s) => s.startsWith('hidden:'));
      let summary = null;
      if (line) { try { summary = JSON.parse(line.replace(/^hidden:\s*/, '')); } catch { summary = null; } }
      let records = [];
      if (recordsOut && fs.existsSync(recordsOut)) {
        records = fs.readFileSync(recordsOut, 'utf8').trim().split('\n').filter(Boolean)
          .map((s) => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
      }
      let gameRecords = [], gameTruth = [];
      if (gamesOut && fs.existsSync(gamesOut)) {
        gameRecords = readJsonl(gamesOut);
        const truthPath = gamesOut + '.truth.jsonl';
        if (fs.existsSync(truthPath)) gameTruth = readJsonl(truthPath);
      }
      resolve({ summary, records, gameRecords, gameTruth, stderr: err.slice(-500) });
    });
  });
}

function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
    .map((s) => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
}

// ---- 1. 等价性：v72 vs v73 greedy/random 逐局对比 ----
async function equivalence() {
  const policies = ['greedy', 'random'];
  const result = { binary: { v73: EXE_V73, v72: EXE_V72 }, seedRange: [SEED_START, SEED_START + GAMES_EQUIV - 1], games: GAMES_EQUIV, policies: {} };

  for (const policy of policies) {
    const r73 = path.join(TEST_DIR, `records-validate-v73-${policy}.jsonl`);
    const r72 = path.join(TEST_DIR, `records-validate-v72-${policy}.jsonl`);
    const [a, b] = await Promise.all([
      runHidden({ exe: EXE_V73, policy, games: GAMES_EQUIV, recordsOut: r73 }),
      runHidden({ exe: EXE_V72, policy, games: GAMES_EQUIV, recordsOut: r72 }),
    ]);
    const byId73 = new Map(a.records.map((r) => [r.id, r]));
    const byId72 = new Map(b.records.map((r) => [r.id, r]));
    const ids = [...new Set([...byId73.keys(), ...byId72.keys()])].sort();
    const mismatches = [];
    for (const id of ids) {
      const x = byId73.get(id), y = byId72.get(id);
      if (!x || !y) { mismatches.push({ id, reason: 'missing', v73: !!x, v72: !!y }); continue; }
      if (x.winner !== y.winner || x.turns !== y.turns || x.actions !== y.actions) {
        mismatches.push({ id, v73: { winner: x.winner, turns: x.turns, actions: x.actions }, v72: { winner: y.winner, turns: y.turns, actions: y.actions } });
      }
    }
    const agg = (rs) => ({
      games: rs.length,
      decisions: rs.reduce((s, r) => s + (r.actions || 0), 0),
      positions: rs.reduce((s, r) => s + (r.turns || 0), 0),
      winner1: rs.filter((r) => r.winner === 1).length,
      winner2: rs.filter((r) => r.winner === 2).length,
      draw: rs.filter((r) => r.winner === 0).length,
      failures: rs.filter((r) => r.failure).length,
    });
    result.policies[policy] = {
      v73: agg(a.records),
      v72: agg(b.records),
      exactMatch: mismatches.length === 0,
      mismatches,
      summaryV73: a.summary,
      summaryV72: b.summary,
    };
  }
  result.allExactMatch = Object.values(result.policies).every((p) => p.exactMatch && p.v73.failures === 0 && p.v72.failures === 0);
  return result;
}

// ---- 2. 泄漏检查：score/mcts 观测不得含对手隐藏 cardId ----
function scanLeakage(obsFile, policy) {
  const records = readJsonl(obsFile);
  const violations = [];
  let opponentHandSeen = 0;
  let opponentDeckListSeen = 0;
  let opponentSecretIdSeen = 0;

  for (const rec of records) {
    const opp = rec?.obs?.opponent;
    if (!opp) continue;
    // 对手手牌：必须为空/缺省；若出现卡牌对象即泄漏。
    if (Array.isArray(opp.Hand) && opp.Hand.length > 0) {
      opponentHandSeen += opp.Hand.length;
      violations.push({ gameId: rec.gameId, decisionIndex: rec.decisionIndex, kind: 'opponent-hand-cards', count: opp.Hand.length });
    }
    // 对手牌库：观测侧只应有 DeckCount，不应出现牌库卡牌列表字段。
    if (Array.isArray(opp.Deck) && opp.Deck.length > 0) {
      opponentDeckListSeen += opp.Deck.length;
      violations.push({ gameId: rec.gameId, decisionIndex: rec.decisionIndex, kind: 'opponent-deck-list', count: opp.Deck.length });
    }
    // 对手奥秘：只应有 SecretCount / SecretsFired，不应出现奥秘 cardId 列表。
    if (Array.isArray(opp.Secrets) && opp.Secrets.length > 0) {
      opponentSecretIdSeen += opp.Secrets.length;
      violations.push({ gameId: rec.gameId, decisionIndex: rec.decisionIndex, kind: 'opponent-secret-ids', count: opp.Secrets.length });
    }
  }

  // 公开白名单字段复查：对手侧允许出现的字段（场面/血量/数量/公开历史）。
  const allowedOppKeys = new Set([
    'heroClass', 'heroName', 'hp', 'armor', 'mana', 'baseMana', 'fatigue',
    'handCount', 'deckCount', 'secretCount', 'secretsFired', 'weapon', 'board',
    'quests', 'locations', 'hand', 'played',
  ]);
  const unknownKeys = new Set();
  for (const rec of records) {
    const opp = rec?.obs?.opponent;
    if (!opp) continue;
    for (const k of Object.keys(opp)) if (!allowedOppKeys.has(k)) unknownKeys.add(k);
  }

  return {
    policy,
    recordsScanned: records.length,
    violations: violations.slice(0, 50),
    violationCount: violations.length,
    counts: { opponentHandSeen, opponentDeckListSeen, opponentSecretIdSeen },
    unknownOpponentKeys: [...unknownKeys],
    clean: violations.length === 0 && unknownKeys.size === 0,
  };
}

async function leakageAndPerf() {
  const perf = {};
  const leakage = { policies: {}, clean: true };

  // 既有 greedy/random 观测也顺带扫一遍（回归）。
  const extra = ['greedy', 'random'];
  for (const policy of extra) {
    const obs = path.join(TEST_DIR, `obs-validate-${policy}.jsonl`);
    const res = await runHidden({ exe: EXE_V73, policy, games: GAMES_EQUIV, obsOut: obs, obsGames: GAMES_EQUIV });
    perf[policy] = summarizePerf(res.summary, res.records);
    const scan = scanLeakage(obs, policy);
    leakage.policies[policy] = scan;
    if (!scan.clean) leakage.clean = false;
  }

  for (const policy of ['score', 'mcts']) {
    const obs = path.join(TEST_DIR, `obs-validate-${policy}.jsonl`);
    const res = await runHidden({ exe: EXE_V73, policy, games: GAMES_NEW, obsOut: obs, obsGames: GAMES_NEW });
    perf[policy] = summarizePerf(res.summary, res.records);
    perf[policy].failures = res.records.filter((r) => r.failure).length;
    const scan = scanLeakage(obs, policy);
    leakage.policies[policy] = scan;
    if (!scan.clean) leakage.clean = false;
  }
  return { perf, leakage };
}

function summarizePerf(summary, records) {
  const games = summary?.games ?? records.length ?? 0;
  const decisions = summary?.decisions ?? records.reduce((s, r) => s + (r.actions || 0), 0);
  const positions = summary?.positionSamples ?? records.reduce((s, r) => s + (r.turns || 0), 0);
  const wallSeconds = summary?.wallSeconds ?? 0;
  return {
    games, decisions, positions, wallSeconds,
    gamesPerSecond: summary?.gamesPerSecond ?? (wallSeconds > 0 ? +(games / wallSeconds).toFixed(3) : 0),
    decisionsPerGame: games > 0 ? +(decisions / games).toFixed(2) : 0,
    positionsPerGame: games > 0 ? +(positions / games).toFixed(2) : 0,
    failures: summary?.failures ?? 0,
  };
}

// ---- 监督信号验收：chosenAction/legalActions/actionIndex + 逐局结果行 + truth 分区 ----
async function supervision() {
  const games = Math.min(GAMES_EQUIV, 100);
  const obs = path.join(TEST_DIR, 'obs-supervision.jsonl');
  const gamesOut = path.join(TEST_DIR, 'games-supervision.jsonl');
  const res = await runHidden({
    exe: EXE_V73, policy: 'greedy', games, obsOut: obs, obsGames: games,
    gamesOut, obsRatio: 1, obsStep: 1,
  });
  const obsRecs = readJsonl(obs);
  const issues = [];
  let actionMatch = 0;
  for (const rec of obsRecs) {
    if (!rec.chosenAction || !Array.isArray(rec.legalActions) || typeof rec.actionIndex !== 'number') {
      issues.push({ gameId: rec.gameId, decisionIndex: rec.decisionIndex, kind: 'missing-supervision-fields' });
      continue;
    }
    const chosen = rec.legalActions[rec.actionIndex];
    if (!chosen || JSON.stringify(chosen) !== JSON.stringify(rec.chosenAction)) {
      issues.push({ gameId: rec.gameId, decisionIndex: rec.decisionIndex, kind: 'action-index-mismatch' });
    } else {
      actionMatch++;
    }
  }
  const publicHasOppDeck = res.gameRecords.some((g) => 'oppDeckId' in g);
  const truthMatches = res.gameTruth.length === res.gameRecords.length;
  const gameFieldsOk = res.gameRecords.every((g) =>
    ['gameId', 'seed', 'winner', 'winnerSide', 'turns', 'actions', 'ourClass', 'oppClass', 'ourDeckId', 'policy', 'obsCount', 'obsStep']
      .every((k) => k in g));
  const summary = {
    games,
    obsRecords: obsRecs.length,
    actionMatch,
    gameRecords: res.gameRecords.length,
    gameTruth: res.gameTruth.length,
    publicHasOppDeck,
    truthMatches,
    gameFieldsOk,
  };
  const clean = issues.length === 0 && actionMatch === obsRecs.length && !publicHasOppDeck
    && truthMatches && gameFieldsOk && res.gameRecords.length === games;
  return { summary, issues: issues.slice(0, 50), clean };
}

// ---- 3. mix 调度设计与模拟（100M 四阶段课程 + 桥接 blocked 预留） ----
function buildMixDesign() {
  const warmupGames = 1_000_000;
  const rampStartGames = 30_000_000;
  const challengeStartGames = 60_000_000;
  const target = 100_000_000;
  const batch = 2000;
  const bridges = {
    hp: { status: 'blocked', ready: false, adapter: null, interface: 'JSONL / 子进程策略（A3 待交付）',
      note: '未接入前不派发 hp 对局、不伪造 HP 样本；phase 2/3 仅在 ready 后进入。' },
    league: { status: 'blocked', ready: false, adapter: null, interface: 'JS 侧 checkpoint 池自对弈（B1 训练侧对接，待交付）',
      note: '未接入前不派发 league 自对弈对局、不伪造样本；phase 3 自对弈槽位保留。' },
    openai: { status: 'blocked', ready: false, adapter: null, interface: '其他已适配开源 AI 策略适配器（待交付）',
      note: '未接入前不派发 openai 对局；phase 2/3 开源 AI 槽位保留。' },
  };
  const phases = [
    { id: 0, name: 'warmup', kind: 'warmup', untilGames: warmupGames,
      description: '0–1M 热身：random ≤10%，其余内部强 AI；热身结束 random=0。',
      opponents: { random: 0.10, score: 0.36, mcts: 0.27, greedy: 0.27, hp: 0, openai: 0, league: 0 },
      bridges: [] },
    { id: 1, name: 'internal-strong-ai', kind: 'internal', untilGames: rampStartGames,
      description: '1M–30M 内部强 AI 主训：score/mcts/greedy 40/30/30，random=0。',
      opponents: { random: 0, score: 0.40, mcts: 0.30, greedy: 0.30, hp: 0, openai: 0, league: 0 },
      bridges: [] },
    { id: 2, name: 'external-ramp', kind: 'external', untilGames: challengeStartGames,
      description: '30M–60M：内部 AI 保留对照，逐步引入外部开源 AI（HP 优先，openai 备选）；random=0。',
      opponents: { random: 0, score: 0.18, mcts: 0.16, greedy: 0.16, hp: 0.35, openai: 0.15, league: 0 },
      bridges: ['hp', 'openai'] },
    { id: 3, name: 'selfplay-challenge', kind: 'selfplay+external', untilGames: target,
      description: '60M–100M：50% 自对弈（league 确定化 + 样本回流）+ 50% 对外挑战（hp 0.35，openai 0.15）。',
      opponents: { random: 0, score: 0, mcts: 0, greedy: 0, hp: 0.35, openai: 0.15, league: 0.50 },
      bridges: ['hp', 'openai', 'league'] },
  ];

  function selectPolicy(batchIndex, phase) {
    const names = [];
    const weights = [];
    for (const k of Object.keys(phase.opponents)) {
      const w = phase.opponents[k];
      if (!(w > 0)) continue;
      if (k === 'random' && phase.id !== 0) continue;
      if ((k === 'hp' || k === 'league' || k === 'openai') && !bridges[k].ready) continue;
      names.push(k);
      weights.push(w);
    }
    if (!names.length) return null;
    const total = weights.reduce((a, x) => a + x, 0) || 1;
    const scaled = weights.map((x) => x / total);
    const bucket = (((batchIndex * 2654435761) >>> 0) % 1000) / 1000;
    let acc = 0;
    for (let i = 0; i < names.length; i++) { acc += scaled[i]; if (bucket < acc) return names[i]; }
    return names[names.length - 1];
  }

  // 全量 100M 排程模拟（batch=2000，50,000 批）；blocked 桥接对局 0 派发。
  const SIM_BATCHES = Math.floor(target / batch);
  const slotOf = (p) => ['warmup', 'internal', 'external', 'selfplay'][p.id];
  const phaseOf = (cum) => cum < warmupGames ? phases[0] : cum < rampStartGames ? phases[1] : cum < challengeStartGames ? phases[2] : phases[3];
  const tally = { warmup: {}, internal: {}, external: {}, selfplay: {} };
  const dispatched = [];
  let cum = 0;
  for (let b = 0; b < SIM_BATCHES; b++) {
    const ph = phaseOf(cum);
    const p = selectPolicy(b, ph);
    if (p) { tally[slotOf(ph)][p] = (tally[slotOf(ph)][p] || 0) + 1; dispatched.push(p); }
    cum += batch;
  }
  const hpDispatched = dispatched.filter((p) => p === 'hp').length;
  const leagueDispatched = dispatched.filter((p) => p === 'league').length;
  const openaiDispatched = dispatched.filter((p) => p === 'openai').length;
  const externalDispatched = hpDispatched + openaiDispatched;
  const share = (t) => {
    const total = Object.values(t).reduce((a, x) => a + x, 0) || 1;
    return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, { batches: v, share: +(v / total).toFixed(4) }]));
  };

  // 排程校验：权重和、热身 random 上限、热身外 random=0、phase 3 对半、blocked 零派发。
  const checks = {};
  for (const ph of phases) {
    const sum = Object.values(ph.opponents).reduce((a, x) => a + x, 0);
    checks[`phase${ph.id}WeightSum`] = Math.abs(sum - 1) < 1e-9;
  }
  checks.randomWarmupCap = phases[0].opponents.random <= 0.10;
  checks.randomAfterWarmupZero = [1, 2, 3].every((i) => phases[i].opponents.random === 0);
  const p3 = phases[3].opponents;
  checks.phase3SelfplayHalf = Math.abs(p3.league - 0.50) < 1e-9;
  checks.phase3ExternalHalf = Math.abs(p3.hp + p3.openai - 0.50) < 1e-9;
  checks.hpBlockedNoDispatch = hpDispatched === 0 && bridges.hp.status === 'blocked';
  checks.leagueBlockedNoDispatch = leagueDispatched === 0;
  checks.openaiBlockedNoDispatch = openaiDispatched === 0;

  const switchPoints = phases.slice(1).map((p) => ({ id: p.id, name: p.name, atGames: p.untilGames }));

  const decks = DEFAULT_DECKS.map((id) => ({ id, heroClass: DECK_CLASS[id] || 'UNKNOWN', source: id.startsWith('proof-') || id.startsWith('core-') || id.startsWith('core-reprints') || id.startsWith('standard-') || id.startsWith('pool-') || id.startsWith('death-knight') ? 'engine-fixture' : 'LocalDecks.All' }));
  const loadedClasses = [...new Set(decks.map((d) => d.heroClass))].sort();
  const missingClasses = ['SHAMAN', 'HUNTER', 'DEMONHUNTER'];

  // DECK_DB env/pro 经典可用牌组（11 职业），JS 引擎侧候选；当前不进 HsSim hidden 批次。
  const dbByClass = {};
  let envCount = 0;
  let proCount = 0;
  for (const d of DECK_DB) {
    if (d.source !== 'env' && d.source !== 'pro') continue;
    (dbByClass[d.heroId] ||= []).push({ id: d.id, name: d.name, archetype: d.archetype, source: d.source });
    if (d.source === 'env') envCount += 1; else proCount += 1;
  }

  return {
    mixVersion: 'v73-3',
    phases,
    bridges,
    schedule: {
      target, batchSize: batch, warmupGames, rampStartGames, challengeStartGames, switchPoints,
      windows: [
        { phase: 0, label: 'warmup', from: 0, to: warmupGames },
        { phase: 1, label: 'internal-strong-ai', from: warmupGames, to: rampStartGames },
        { phase: 2, label: 'external-ramp', from: rampStartGames, to: challengeStartGames },
        { phase: 3, label: 'selfplay-challenge', from: challengeStartGames, to: target },
      ],
    },
    accounting: {
      phaseGames: '逐阶段累计局数，落 ledger.phaseGames（键为阶段 id）',
      switchPoints: '阶段切换点（id/name/atGames/switchedAt/reason），落 ledger.switchPoints',
      hpBlocked: 'HP 桥接 blocked 布尔，落 ledger.hpBlocked',
    },
    rule: {
      warmupGames, rampStartGames, challengeStartGames, target,
      warmupRandomShareCap: 0.10,
      randomAfterWarmup: 0,
      phase0: phases[0].opponents,
      phase1: phases[1].opponents,
      phase2: phases[2].opponents,
      phase3: phases[3].opponents,
      description: '0–1M 热身（random ≤10%，之后归零）→ 1M–30M 内部强 AI → 30M–60M 逐步引入外部开源 AI（HP 优先）→ 60M–100M 50% 自对弈 + 50% 对外挑战；桥接 blocked 期间对应对局 0 派发，回退内部阶段。',
    },
    simulation: {
      batches: SIM_BATCHES, games: SIM_BATCHES * batch,
      warmup: share(tally.warmup), internal: share(tally.internal),
      external: share(tally.external), selfplay: share(tally.selfplay),
      hpDispatched, leagueDispatched, openaiDispatched, externalDispatched,
      hpBlocked: bridges.hp.status === 'blocked',
      bridgesBlocked: Object.fromEntries(Object.entries(bridges).map(([k, v]) => [k, v.status])),
    },
    checks,
    deckPool: decks,
    classCoverage: { loaded: loadedClasses, missing: missingClasses, note: '缺失职业在当前 HsSim 快照无可解析夹具（test-standard-batch-2-* 探针 failures=2/局），不强行入池；待引擎补充职业牌组后纳入。' },
    deckDbPool: {
      classCount: Object.keys(dbByClass).length,
      classes: Object.keys(dbByClass).sort(),
      counts: { env: envCount, pro: proCount, total: envCount + proCount },
      engineReady: false,
      reason: 'DECK_DB 为 JS 引擎牌组（hs_ 前缀卡表）；HsSim hidden 路径按 LocalDeck/引擎夹具解析，当前不可直接加载，待引擎牌组导入或桥接后纳入真实批次。',
      byClass: dbByClass,
    },
  };
}

export { buildMixDesign };

// ---- 4. 旧管线未受干扰复查 ----
function readLegacyStatus() {
  const p = path.join(ROOT, 'training', 'v71', 'solo', 'status.json');
  if (!fs.existsSync(p)) return null;
  try {
    const s = JSON.parse(fs.readFileSync(p, 'utf8'));
    return { running: s.running, cumGames: s.cumGames, updatedAt: s.updatedAt, failures: s.failures, gamesPerSec: s.gamesPerSec };
  } catch { return null; }
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const legacyBefore = readLegacyStatus();

  const eq = await equivalence();
  const { perf, leakage } = await leakageAndPerf();
  const sup = await supervision();
  const mix = buildMixDesign();

  const legacyAfter = readLegacyStatus();
  const legacyUntouched = !!(legacyBefore && legacyAfter && legacyAfter.running === true
    && Number(legacyAfter.cumGames) >= Number(legacyBefore.cumGames)
    && legacyAfter.failures === legacyBefore.failures);

  const validation = {
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.execPath,
      exeV73: EXE_V73,
      exeV72: EXE_V72,
      workers: WORKERS,
      gamesEquiv: GAMES_EQUIV,
      gamesNew: GAMES_NEW,
    },
    legacyPipeline: { before: legacyBefore, after: legacyAfter, untouched: legacyUntouched, note: '未停止/重启 pid 37588；未写 training/v71/solo/state.json|ledger.json|status.json。' },
    equivalence: { file: 'equivalence.json', allExactMatch: eq.allExactMatch },
    leakage: { file: 'leakage-check.json', clean: leakage.clean },
    supervision: { file: 'supervision.json', clean: sup.clean, summary: sup.summary },
    performance: perf,
    mixDesign: { file: 'mix-design.json', mixVersion: mix.mixVersion, checks: mix.checks },
    acceptance: {
      equivalencePass: eq.allExactMatch,
      leakagePass: leakage.clean,
      newPolicyZeroFailures: ['score', 'mcts'].every((p) => perf[p] && perf[p].failures === 0),
      legacyUntouched,
      hpBlockedNoDispatch: mix.simulation.hpDispatched === 0 && mix.bridges.hp.status === 'blocked',
      supervisionPass: sup.clean,
      mixSchedulePass: Object.values(mix.checks).every(Boolean),
    },
  };

  fs.writeFileSync(path.join(OUT_DIR, 'equivalence.json'), JSON.stringify(eq, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, 'leakage-check.json'), JSON.stringify(leakage, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, 'supervision.json'), JSON.stringify(sup, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, 'mix-design.json'), JSON.stringify(mix, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, 'validation.json'), JSON.stringify(validation, null, 2));

  console.log(JSON.stringify({
    equivalencePass: validation.acceptance.equivalencePass,
    leakagePass: validation.acceptance.leakagePass,
    newPolicyZeroFailures: validation.acceptance.newPolicyZeroFailures,
    supervisionPass: sup.clean,
    legacyUntouched,
    perf,
  }, null, 2));
}

const invokedDirectly = import.meta.url === `file:///${path.resolve(process.argv[1] || '').replace(/\\/g, '/')}`;
if (invokedDirectly) main().catch((e) => { console.error(e); process.exit(1); });
