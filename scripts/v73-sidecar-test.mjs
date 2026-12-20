// KAMIDAI v7.3 · 推理侧车测试（v73-sidecar-test）
//
// 覆盖：
//   1) 真实公开观测样本上跑通侧车，校验输出 schema / 胜率区间 / 信念结构；
//   2) 0 泄漏：动态断言输出不含任何隐藏信息字段；静态扫描侧车源码，禁止读取对手手牌/牌库；
//   3) 泄漏拒绝：带 truth / opponentHand 的合成记录必须被闸门拒绝；
//   4) 吞吐基准：单条（batch-size=1）vs 批处理（batch-size=64），obs/s 与延迟分位；
//   5) 落盘 sample-output.jsonl 与 benchmark.json。
//
// 用法: node scripts/v73-sidecar-test.mjs [--sample 20] [--bench 100]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { analyze, createOpts } from '../training/v73/sidecar/sidecar.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SIDECAR_DIR = path.join(ROOT, 'training/v73/sidecar');
const SAMPLE_FILE = path.join(SIDECAR_DIR, 'sample-output.jsonl');
const BENCH_FILE = path.join(SIDECAR_DIR, 'benchmark.json');

const FORBIDDEN_KEYS = new Set([
  'truth',
  'opponentHand',
  'opponentDeck',
  'opponentDeckRemaining',
  'opponentPlayed',
  'opponentHandIds',
  'foeHand',
  'foeDeck',
]);

function parseArgs(argv) {
  const cli = { sample: 20, bench: 100 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--sample') cli.sample = Number(argv[++i]) || 20;
    else if (argv[i] === '--bench') cli.bench = Number(argv[++i]) || 100;
  }
  return cli;
}

// 候选公开观测文件：优先 v73 旁路 obs-stream，其次 v71 deck-obs（牌组级公开信息）。
function candidateObsFiles() {
  const rel = [
    '.tmp/v73-solo-test/orchestrator/obs-stream/obs-b0000000.jsonl',
    'training/v73/solo/obs-stream',
    '.tmp/v73-solo-test/orchestrator/deck-obs.jsonl',
    'training/v71/solo/deck-obs.jsonl',
  ];
  const out = [];
  for (const r of rel) {
    const p = path.join(ROOT, r);
    if (!fs.existsSync(p)) continue;
    const st = fs.statSync(p);
    if (st.isDirectory()) {
      for (const f of fs.readdirSync(p).filter((x) => x.endsWith('.jsonl'))) out.push(path.join(p, f));
    } else {
      out.push(p);
    }
  }
  return out;
}

function readJsonl(file, limit) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim().length > 0);
  const records = [];
  for (const line of lines) {
    if (records.length >= limit) break;
    try {
      records.push(JSON.parse(line));
    } catch (_) {
      // 跳过非法行（侧车 CLI 会逐条回错误记录）
    }
  }
  return records;
}

function walkLeak(obj, target, issues) {
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => walkLeak(v, `${target}[${i}]`, issues));
    return;
  }
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      if (FORBIDDEN_KEYS.has(k)) issues.push(`${target}.${k}`);
      walkLeak(v, `${target}.${k}`, issues);
    }
  }
}

function assert(cond, msg, failures) {
  if (!cond) failures.push(msg);
}

function bench(records, opts) {
  const t0 = process.hrtime.bigint();
  const outs = records.map((r) => analyze(r, opts));
  const t1 = process.hrtime.bigint();
  const ms = Number(t1 - t0) / 1e6;
  const lats = outs.map((o) => o.latencyMs || 0).sort((a, b) => a - b);
  const pct = (q) => lats.length ? lats[Math.min(lats.length - 1, Math.floor(q * lats.length))] : 0;
  return {
    records: outs.length,
    obsPerSec: +(outs.length / (ms / 1000)).toFixed(2),
    meanLatencyMs: +(ms / Math.max(1, outs.length)).toFixed(3),
    p50LatencyMs: +pct(0.5).toFixed(3),
    p95LatencyMs: +pct(0.95).toFixed(3),
    maxLatencyMs: +lats[lats.length - 1].toFixed(3),
  };
}

function main() {
  const cli = parseArgs(process.argv.slice(2));
  const failures = [];

  // ---- 选择公开观测样本 ----
  const files = candidateObsFiles();
  if (!files.length) throw new Error('未找到公开观测样本文件');
  let records = [];
  let sampleFile = files[0];
  for (const f of files) {
    const recs = readJsonl(f, Math.max(cli.sample, cli.bench));
    if (recs.length) { records = recs; sampleFile = f; break; }
  }
  assert(records.length > 0, '公开观测样本为空', failures);
  console.log(`[sidecar-test] sample file: ${path.relative(ROOT, sampleFile)} (${records.length} records)`);

  const opts = createOpts();
  const analyzed = records.map((r) => analyze(r, opts));

  // ---- 结构 / 胜率 / 信念断言 ----
  analyzed.forEach((rec, i) => {
    assert(rec.schema === 'kamidai-v73-sidecar/1', `#${i} schema 不符`, failures);
    assert(typeof rec.winRate.self === 'number' && rec.winRate.self >= 0 && rec.winRate.self <= 1, `#${i} 我方胜率越界`, failures);
    assert(typeof rec.winRate.opponent === 'number' && rec.winRate.opponent >= 0 && rec.winRate.opponent <= 1, `#${i} 对手胜率越界`, failures);
    const [lo, hi] = rec.winRate.ci95.self;
    assert(lo <= hi, `#${i} CI 区间倒置`, failures);
    assert(rec.belief && Array.isArray(rec.belief.deckPosteriorTopK), `#${i} 后验结构缺失`, failures);
    assert(rec.metrics && rec.metrics.lethalLine && rec.metrics.opponentNextThreat, `#${i} 关键指标缺失`, failures);
    if (rec.actions) {
      assert(rec.actions.searchDepth === 1, `#${i} 搜索深度口径错误`, failures);
      assert(Array.isArray(rec.actions.scored), `#${i} 动作评分缺失`, failures);
    }
    const issues = [];
    walkLeak(rec, `#${i}`, issues);
    assert(issues.length === 0, `#${i} 输出含隐藏字段: ${issues.join(', ')}`, failures);
  });

  // ---- 静态扫描：源码禁止读取对手手牌 / 牌库 / 真相 ----
  const sidecarSrc = fs.readFileSync(path.join(SIDECAR_DIR, 'sidecar.mjs'), 'utf8');
  const forbiddenReads = [
    /\bfoe\.hand\b(?!\s*:\s*\[\])/,
    /\bopponent\.hand\b/,
    /\bfoe\.deck\b/,
    /\bopponent\.deck\b/,
    /\.truth\b/,
    /\.opponentHand\b/,
    /\.opponentDeck\b/,
  ];
  for (const re of forbiddenReads) {
    const m = sidecarSrc.match(re);
    assert(!m, `静态扫描命中隐藏信息读取: ${re.source}`, failures);
  }
  // 源码必须保留公开信息闸门
  assert(sidecarSrc.includes('FORBIDDEN_FIELDS'), '缺少隐藏字段闸门常量', failures);

  // ---- 泄漏拒绝：合成带 truth / opponentHand 的记录 ----
  const poisoned = {
    gameId: 'poisoned',
    obs: {
      self: { hp: 10, handCount: 2, deckCount: 18, board: [], hand: [], played: [] },
      opponent: { heroClass: 'MAGE', hp: 10, handCount: 4, deckCount: 16, board: [], played: [] },
    },
    truth: { opponentDeck: ['CS2_029'] },
    opponentHand: ['CS2_029'],
  };
  const poisonedOut = analyze(poisoned, opts);
  assert(poisonedOut.error === 'leakage-field-rejected', '带 truth/opponentHand 的记录未被拒绝', failures);
  assert(Array.isArray(poisonedOut.leaked) && poisonedOut.leaked.includes('truth'), '泄漏字段清单不完整', failures);

  // ---- 动作评分分支：合成公开观测 + legalActions ----
  const actionRec = {
    gameId: 'action-sample',
    turn: 8,
    legalActions: [
      { type: 'END_TURN' },
      { type: 'HERO_POWER' },
      { type: 'MINION_ATTACK', sourceId: 'CS2_200', sourceName: 'Boulderfist Ogre', targetId: 'HERO_08', targetName: 'Jaina Proudmoore' },
      { type: 'PLAY_CARD', sourceId: 'CS2_029', sourceName: 'Fireball', targetId: 'HERO_08', targetName: 'Jaina Proudmoore' },
    ],
    obs: {
      self: {
        heroClass: 'MAGE', hp: 17, mana: 8, handCount: 2, deckCount: 18,
        board: [{ id: 'CS2_200', name: 'Boulderfist Ogre', atk: 6, hp: 7 }],
        hand: [{ id: 'CS2_029', name: 'Fireball', cost: 4, type: 'SPELL', atk: 0, health: 0 }],
        played: ['EX1_608'],
      },
      opponent: { heroClass: 'MAGE', hp: 4, mana: 1, handCount: 8, deckCount: 16, board: [], played: ['EX1_015'] },
    },
  };
  const actionOut = analyze(actionRec, opts);
  assert(actionOut.actions && actionOut.actions.count === 4, '动作评分分支未覆盖 legalActions', failures);
  assert(actionOut.actions.scored.length === 4, '动作评分条数不符', failures);
  assert(typeof actionOut.actions.scored[0].score === 'number', '动作评分缺少数值分', failures);
  assert(actionOut.actions.latencyMs >= 0, '动作评分缺少耗时', failures);
  {
    const issues = [];
    walkLeak(actionOut, 'action-sample', issues);
    assert(issues.length === 0, `动作样例含隐藏字段: ${issues.join(', ')}`, failures);
  }

  // ---- 真实 supervision（含 truth）必须被拒绝，不得进入推理 ----
  const supervisionPath = path.join(ROOT, '.tmp/v73-solo-test/supervision/obs.jsonl');
  if (fs.existsSync(supervisionPath)) {
    const sup = readJsonl(supervisionPath, 1)[0];
    const supOut = analyze(sup, opts);
    assert(supOut.error === 'leakage-field-rejected', 'supervision 观测（含 truth）未被拒绝', failures);
  }

  // ---- 吞吐基准：单条 vs 批处理 ----
  const benchN = Math.min(cli.bench, records.length);
  const benchRecords = records.slice(0, benchN);
  const single = bench(benchRecords, createOpts({ batchSize: 1 }));
  const batch = bench(benchRecords, createOpts({ batchSize: 64 }));
  const ratio = +(batch.obsPerSec / Math.max(1, single.obsPerSec)).toFixed(3);
  assert(single.obsPerSec > 0 && batch.obsPerSec > 0, '吞吐基准结果为 0', failures);
  console.log(`[sidecar-test] single: ${single.obsPerSec} obs/s, mean ${single.meanLatencyMs}ms, p95 ${single.p95LatencyMs}ms`);
  console.log(`[sidecar-test] batch : ${batch.obsPerSec} obs/s, mean ${batch.meanLatencyMs}ms, p95 ${batch.p95LatencyMs}ms, ratio=${ratio}`);

  const benchReport = {
    schema: 'kamidai-v73-sidecar-bench/1',
    generatedAt: new Date().toISOString(),
    sourceFile: path.relative(ROOT, sampleFile),
    single,
    batch,
    ratio,
    note: '侧车为离线旁路，不阻塞 SoloStone；其吞吐不参与对局 gps 统计。批处理主要摊还序列化/索引准备开销。',
  };
  fs.writeFileSync(BENCH_FILE, JSON.stringify(benchReport, null, 2) + '\n', 'utf8');

  // ---- 样例输出落盘（真实公开观测） ----
  const sampleRecs = analyzed.slice(0, cli.sample);
  const sampleLines = sampleRecs.map((r) => JSON.stringify(r));
  fs.writeFileSync(SAMPLE_FILE, sampleLines.join('\n') + '\n', 'utf8');

  // 复核样例文件无泄漏
  const sampleParsed = readJsonl(SAMPLE_FILE, sampleLines.length);
  sampleParsed.forEach((rec, i) => {
    const issues = [];
    walkLeak(rec, `sample#${i}`, issues);
    assert(issues.length === 0, `样例 #${i} 含隐藏字段: ${issues.join(', ')}`, failures);
  });

  if (failures.length) {
    console.error('[sidecar-test] FAIL:');
    for (const f of failures) console.error('  - ' + f);
    process.exit(1);
  }
  console.log(`[sidecar-test] PASS: ${analyzed.length} records, sample=${path.relative(ROOT, SAMPLE_FILE)}, bench=${path.relative(ROOT, BENCH_FILE)}`);
}

main();
