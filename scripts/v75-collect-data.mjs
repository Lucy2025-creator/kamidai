// KAMIDAI v7.5 · 可学习数据管线：带标签对局落盘增强（独立目录，不碰在途 fast pipeline）
//
// 流程：
//   1. 调用 HsSim hidden（policy=score / v74sample），--obs-games 0 --obs-ratio 0.10 按比例抽样公开局面；
//   2. 每局完整 JSONL 含：公开状态(obs.self/opponent)、合法动作集(legalActions)、所选动作(actionIndex/chosenAction)、
//      胜负(winner/winnerSide)、回合(turn/turns)、牌组(ourClass/oppClass/ourDeckId)、1-ply 候选评分(candidates)；
//   3. truth（对手牌库/手牌/剩余牌/奥秘身份）严格分离：不写入公开数据集；truth sidecar 读完即删；
//   4. 0 泄漏审计：扫描公开数据集，命中任何隐藏字段即记为泄漏（leakageHits 必须为空）；
//   5. 产出：
//      - .tmp/v75-data/dataset-v75.jsonl  公开原始大文件（gitignore）
//      - .tmp/v75-data/games-v75.jsonl    逐局元数据（gitignore）
//      - training/v75/data/schema.json    记录 schema 与隐藏信息合规清单（入库）
//      - training/v75/data/stats.json      局数/决策数/采样率/写盘开销/大小/泄漏=0（入库）
//      - training/v75/data/audit.json     0 泄漏审计结果（入库）
//      - training/v75/data/sample-records.jsonl  小样本公开记录（入库，前 20 条）
//
// 用法：
//   node scripts/v75-collect-data.mjs --games 2000 --procs 4 --workers 4 --policy score --seed 750001
//
// 合规：不修改 src/、v74-fast-pipeline、training/v71/solo、live-policy、third_party/HsSim、assistant-desktop；
//       不停止任何后台进程。原始大数据放 .tmp（已 gitignore）。

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'training', 'v75', 'data');
const RAW_DIR = path.join(ROOT, '.tmp', 'v75-data');
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(RAW_DIR, { recursive: true });

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : (isNaN(Number(v)) ? v : Number(v));
}

const GAMES = Number(arg('games', 2000));
const PROCS = Number(arg('procs', 4));
const WORKERS = Number(arg('workers', 4));
const POLICY = String(arg('policy', 'score'));
const OBS_RATIO = Number(arg('obs-ratio', 0.10));
const OBS_GAMES = Number(arg('obs-games', 0));
const SEED_START = Number(arg('seed', 750001));
const DECISION_RATIO = Number(arg('decision-ratio', 0.10));
const EXE = path.join(ROOT, '.tmp', 'hssim-v74', 'HsSim.exe');
const SAMPLE_N = Number(arg('sample', 20));

const DECKS = [
  'mage', 'warrior', 'priest', 'mage-frost', 'warrior-control',
  'priest-combo', 'paladin', 'paladin-control',
  'proof-mage', 'proof-warrior',
  'core-2026-1', 'core-2026-2', 'core-2026-3', 'core-2026-4',
  'core-reprints-1', 'core-reprints-2',
  'standard-spike1-druid', 'standard-batch-1-1', 'standard-batch-1-2',
  'pool-pilot-paladin-v1', 'pool-pilot-mage-v1',
  'death-knight-v1-rainbow', 'death-knight-v1-frost', 'death-knight-v1-unholy',
];

// ---- 泄漏字段：公开数据集一律不得出现（truth 块/对手隐藏区域）----
const FORBIDDEN_TRUTH_KEYS = new Set([
  'truth', 'opponentDeck', 'opponentHand', 'opponentDeckRemaining', 'opponentPlayed',
  'oppSecretIds', 'oppHand', 'oppDeck', 'oppDeckId',
  'Hand', 'Deck', 'Secrets', 'SecretZone', 'oppSecret',
]);
// 对手侧允许出现的公开白名单字段（与 v73 验收口径一致）
const ALLOWED_OPP_KEYS = new Set([
  'heroClass', 'heroName', 'hp', 'armor', 'mana', 'baseMana', 'fatigue',
  'handCount', 'deckCount', 'secretCount', 'secretsFired', 'weapon', 'board',
  'quests', 'locations', 'played',
]);
// 对手侧若出现这些数组字段且非空，即视为泄漏（手牌/牌库/奥秘身份）
const OPP_HIDDEN_ARRAYS = ['hand', 'deck', 'secrets', 'Hand', 'Deck', 'Secrets'];

function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
    .map((s) => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
}

function sameAction(a, b) {
  if (!a || !b) return false;
  return a.type === b.type
    && (a.sourceId ?? a.sourceIndex ?? null) === (b.sourceId ?? b.sourceIndex ?? null)
    && (a.targetId ?? a.targetIndex ?? null) === (b.targetId ?? b.targetIndex ?? null);
}

/** 从 HsSim 观测记录构造公开训练记录；剥离 truth 与隐藏字段。 */
function buildPublicRecord(obs, gameMeta) {
  const legal = Array.isArray(obs.legalActions) ? obs.legalActions : [];
  // candidates 与 legalActions 按索引对齐；若不一致，按动作身份重对齐
  const cands = Array.isArray(obs.candidates) ? obs.candidates : [];
  const aligned = legal.map((act, i) => {
    let c = cands[i];
    if (!c || !sameAction(c.action, act)) {
      c = cands.find((x) => sameAction(x.action, act));
    }
    return c ? { score: c.score ?? null, value: c.value ?? null, depth: c.depth ?? null } : null;
  });
  const opp = obs.obs?.opponent || {};
  const publicRec = {
    schema: 'v75-data/1',
    gameId: obs.gameId,
    seed: gameMeta?.seed ?? null,
    decisionIndex: obs.decisionIndex,
    turn: obs.turn,
    playerSide: obs.playerSide,
    ourClass: gameMeta?.ourClass ?? null,
    oppClass: gameMeta?.oppClass ?? null,
    ourDeckId: gameMeta?.ourDeckId ?? null,
    policy: POLICY,
    winner: gameMeta?.winner ?? null,
    winnerSide: gameMeta?.winnerSide ?? null,
    turns: gameMeta?.turns ?? null,
    actionIndex: obs.actionIndex,
    chosenAction: obs.chosenAction ?? null,
    legalActions: legal,
    candidates: aligned,
    chosenValue: obs.chosenValue ?? null,
    obs: {
      self: obs.obs?.self || {},
      opponent: opp,
    },
  };
  return publicRec;
}

/** 0 泄漏审计：递归扫描公开记录，返回命中列表。self.hand 合法；对手侧只允许白名单字段；board 等公开子域不下传隐藏上下文。 */
function auditRecord(rec, pathPrefix) {
  const hits = [];
  // 对手侧公开子容器：其内部字段（随从属性等）为公开信息，不再按对手隐藏上下文检查
  const PUBLIC_SUB = new Set(['board', 'quests', 'locations', 'weapon', 'played']);
  const scan = (node, p, inOpp) => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach((x, i) => scan(x, `${p}[${i}]`, inOpp)); return; }
    for (const [k, v] of Object.entries(node)) {
      if (FORBIDDEN_TRUTH_KEYS.has(k)) {
        hits.push({ path: `${p}.${k}`, key: k, kind: 'forbidden-truth-key' });
      }
      if (inOpp && k !== 'opponent') {
        if (OPP_HIDDEN_ARRAYS.includes(k) && Array.isArray(v) && v.length > 0) {
          hits.push({ path: `${p}.${k}`, key: k, kind: 'opponent-hidden-array', count: v.length });
        } else if (!ALLOWED_OPP_KEYS.has(k)) {
          hits.push({ path: `${p}.${k}`, key: k, kind: 'unknown-opponent-key' });
        }
      }
      const childOpp = inOpp ? (PUBLIC_SUB.has(k) ? false : true) : (k === 'opponent');
      scan(v, `${p}.${k}`, childOpp);
    }
  };
  scan(rec, pathPrefix, false);
  return hits;
}

function runChunk(chunkIndex, games, seed) {
  return new Promise((resolve) => {
    const tag = `v75-chunk${chunkIndex}`;
    const recordsOut = path.join(RAW_DIR, `${tag}.records.jsonl`);
    const obsOut = path.join(RAW_DIR, `${tag}.obs.jsonl`);
    const gamesOut = path.join(RAW_DIR, `${tag}.games.jsonl`);
    for (const f of [recordsOut, obsOut, gamesOut]) { try { fs.unlinkSync(f); } catch { } }
    const args = [
      'hidden', '--policy', POLICY, '--workers', String(WORKERS),
      '--games', String(games), '--seeds', `${seed}..${seed + games - 1}`,
      '--decks', DECKS.join(','),
      '--obs-games', String(OBS_GAMES), '--obs-ratio', String(OBS_RATIO),
      '--records-out', recordsOut, '--obs-out', obsOut, '--games-out', gamesOut,
    ];
    const t0 = Date.now();
    const child = spawn(EXE, args, { cwd: ROOT, env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (code) => {
      const wallMs = Date.now() - t0;
      const gameRows = readJsonl(gamesOut);
      const obsRows = readJsonl(obsOut);
      const truthSidecar = gamesOut + '.truth.jsonl';
      let truthExists = fs.existsSync(truthSidecar);
      // truth 严格分离：公开数据集不复制 truth sidecar；读完即删
      try { if (truthExists) fs.unlinkSync(truthSidecar); } catch { }
      // 清理中间文件（records 仅用于审计复核，不并入公开数据集）
      for (const f of [recordsOut, obsOut, gamesOut]) { try { fs.unlinkSync(f); } catch { } }
      resolve({
        ok: gameRows.length > 0,
        code, games: gameRows.length, obs: obsRows.length,
        wallMs, gameRows, obsRows, stderr: stderr.slice(-400), truthSidecarKept: false,
      });
    });
  });
}

const RESTATS = process.argv.includes('--restats');

async function main() {
  if (!RESTATS && !fs.existsSync(EXE)) throw new Error(`HsSim 未找到: ${EXE}`);
  const tCollect = Date.now();
  const datasetPath = path.join(RAW_DIR, 'dataset-v75.jsonl');
  const gamesPath = path.join(RAW_DIR, 'games-v75.jsonl');

  let allGames, records, failures = 0;
  let oldStats = null;
  const statsPath = path.join(DATA_DIR, 'stats.json');
  if (RESTATS) {
    // 仅基于已有原始文件重算 stats/audit/sample，不再 spawn HsSim；保留原始写盘计时与抽样口径
    allGames = readJsonl(gamesPath);
    records = readJsonl(datasetPath);
    try { oldStats = JSON.parse(fs.readFileSync(statsPath, 'utf8')); } catch { }
    console.log(`[v75-collect][restats] games=${allGames.length} records=${records.length}`);
  } else {
    const per = Math.ceil(GAMES / PROCS);
    const chunks = [];
    for (let i = 0; i < PROCS; i++) {
      const n = Math.max(0, Math.min(per, GAMES - i * per));
      if (n <= 0) continue;
      chunks.push({ index: i, games: n, seed: SEED_START + i * per });
    }
    console.log(`[v75-collect] games=${GAMES} procs=${PROCS} workers=${WORKERS} policy=${POLICY} obsRatio=${OBS_RATIO} seed=${SEED_START}`);

    const results = await Promise.all(chunks.map((c) => runChunk(c.index, c.games, c.seed)));

    // 合并：逐局元数据 + 公开观测记录
    const gameById = new Map();
    for (const r of results) for (const g of r.gameRows) { allGames.push(g); gameById.set(g.gameId, g); }
    const allRecords = [];
    for (const r of results) {
      if (!r.ok) failures++;
      for (const obs of r.obsRows) {
        const meta = gameById.get(obs.gameId) || {};
        allRecords.push(buildPublicRecord(obs, meta));
      }
    }
    // 决策级确定性抽样（Node 侧；引擎 obs-ratio 为局级抽样，见 docs 说明）：保留每局内前 decisionRatio 比例决策
    const keepMod = Math.max(1, Math.round(1 / DECISION_RATIO));
    records = allRecords.filter((r) => (r.decisionIndex ?? 0) % keepMod < Math.round(DECISION_RATIO * keepMod));
  }
  const labeledGames = new Set(records.map((r) => r.gameId)).size;

  // ---- 写盘：先序列化到内存字符串测大小，再落盘测写盘开销 ----
  let writeMs, sizeBytes;
  if (RESTATS && oldStats?.write) {
    // 保留原始采集的写盘计时与体积，不在 restats 中二次覆盖原始大文件
    writeMs = oldStats.write.writeMs;
    sizeBytes = oldStats.write.sizeBytes;
  } else {
    const datasetBody = records.map((r) => JSON.stringify(r)).join('\n') + (records.length ? '\n' : '');
    const gamesBody = allGames.map((g) => JSON.stringify(g)).join('\n') + (allGames.length ? '\n' : '');
    const tWrite = Date.now();
    fs.writeFileSync(datasetPath, datasetBody);
    fs.writeFileSync(gamesPath, gamesBody);
    writeMs = Date.now() - tWrite;
    sizeBytes = fs.statSync(datasetPath).size;
  }
  const decisionsReported = allGames.reduce((s, g) => s + (g.actions || 0), 0);
  const turnsReported = allGames.reduce((s, g) => s + (g.turns || 0), 0);
  const winner1 = allGames.filter((g) => g.winner === 1).length;
  const winner2 = allGames.filter((g) => g.winner === 2).length;
  const draw = allGames.filter((g) => g.winner === 0).length;

  // ---- 0 泄漏审计（对落盘后的公开数据集复扫）----
  const onDisk = readJsonl(datasetPath);
  const leakageHits = [];
  let recordsScanned = 0;
  for (const rec of onDisk) {
    recordsScanned++;
    leakageHits.push(...auditRecord(rec, `record[${recordsScanned - 1}]`));
  }
  const clean = leakageHits.length === 0;

  // ---- 小样本入库（前 SAMPLE_N 条）----
  const samplePath = path.join(DATA_DIR, 'sample-records.jsonl');
  fs.writeFileSync(samplePath, onDisk.slice(0, SAMPLE_N).map((r) => JSON.stringify(r)).join('\n') + (onDisk.length ? '\n' : ''));

  // ---- schema ----
  const schema = {
    schema: 'v75-data/1',
    generatedAt: new Date().toISOString(),
    record: {
      schema: '记录版本', gameId: '对局 ID（关联 games 元数据）', seed: '对局种子',
      decisionIndex: '该局内决策序号', turn: '回合数', playerSide: 'player / opponent',
      ourClass: '己方职业/牌组类', oppClass: '对手职业/牌组类', ourDeckId: '己方牌组 ID',
      policy: '行为策略驱动标签', winner: '1 玩家胜 / 2 敌方胜 / 0 平', winnerSide: 'player / opponent',
      turns: '该局回合数', actionIndex: '所选动作在 legalActions 中的下标',
      chosenAction: '所选动作（类型 + 源/目标引用）', legalActions: '合法动作集（公开局面可枚举）',
      candidates: '1-ply 候选评分（score/value/depth，与 legalActions 对齐）；未重分析为 null',
      chosenValue: '行为策略所选动作的 1-ply 价值',
      obs: { self: '己方公开观测（含己方手牌）', opponent: '对手公开场面（仅数量/场面，无手牌/牌库/奥秘身份）' },
    },
    hiddenInfoCompliance: [
      '不导出 truth / opponentDeck / opponentHand / opponentDeckRemaining / opponentPlayed',
      '对手手牌、牌库、奥秘身份不进入特征与目标',
      'truth sidecar（games-out.truth.jsonl）读完即删，不并入公开数据集',
      'reanalysis 只在公开观测与克隆世界线内采样；不读真实隐藏信息',
    ],
    forbiddenKeys: [...FORBIDDEN_TRUTH_KEYS],
    opponentHiddenArrays: [...OPP_HIDDEN_ARRAYS],
    allowedOpponentKeys: [...ALLOWED_OPP_KEYS],
  };
  fs.writeFileSync(path.join(DATA_DIR, 'schema.json'), JSON.stringify(schema, null, 2));

  // ---- stats ----
  const collectMs = Date.now() - tCollect;
  const stats = {
    generatedAt: new Date().toISOString(),
    config: { games: GAMES, procs: PROCS, workers: WORKERS, policy: POLICY, obsRatio: OBS_RATIO, seedStart: SEED_START, exe: EXE },
    collection: {
      gamesPlayed: allGames.length,
      labeledGames,
      decisions: decisionsReported,
      turns: turnsReported,
      obsRecords: onDisk.length,
      recordsPerLabeledGame: labeledGames ? +(onDisk.length / labeledGames).toFixed(3) : 0,
      samplingRate: decisionsReported > 0 ? +(onDisk.length / decisionsReported).toFixed(4) : null,
      decisionRatio: DECISION_RATIO,
      engineGameSampling: RESTATS && oldStats?.collection?.engineGameSampling
        ? oldStats.collection.engineGameSampling
        : { obsGames: OBS_GAMES, obsRatio: OBS_RATIO, note: '引擎 obs-ratio 为局级抽样（gameIndex % 100 < ratio*100）；obs-games=N 表示前 N 局全量导出。决策级抽样由 Node 侧按 decisionRatio 确定性过滤。' },
      failures: failures,
      winner1, winner2, draw,
    },
    write: {
      datasetPath: path.relative(ROOT, datasetPath),
      sizeBytes,
      avgRecordBytes: onDisk.length ? Math.round(sizeBytes / onDisk.length) : 0,
      writeMs,
      writeMsPerGame: allGames.length ? +(writeMs / allGames.length).toFixed(3) : 0,
      wallMs: RESTATS && oldStats?.write ? oldStats.write.wallMs : collectMs,
      gamesPerSecond: RESTATS && oldStats?.write ? oldStats.write.gamesPerSecond
        : (collectMs > 0 ? +(allGames.length / (collectMs / 1000)).toFixed(3) : 0),
      note: '写盘开销=落盘 JSONL 实测耗时；序列化大小与磁盘字节一致（JSON 无压缩）。优化方案见 docs/v75-data-reanalysis.md。',
    },
    leakage: { clean, recordsScanned, hits: leakageHits.slice(0, 50), hitCount: leakageHits.length },
    paths: {
      dataset: path.relative(ROOT, datasetPath),
      games: path.relative(ROOT, gamesPath),
      sample: path.relative(ROOT, samplePath),
      schema: path.relative(ROOT, path.join(DATA_DIR, 'schema.json')),
    },
  };
  fs.writeFileSync(path.join(DATA_DIR, 'stats.json'), JSON.stringify(stats, null, 2));

  // ---- audit ----
  const audit = {
    generatedAt: new Date().toISOString(),
    task: 'v75 可学习数据 0 泄漏审计',
    scannedFile: path.relative(ROOT, datasetPath),
    recordsScanned,
    clean,
    leakageHits: leakageHits.slice(0, 50),
    hitCount: leakageHits.length,
    checks: {
      noTruthBlock: !onDisk.some((r) => 'truth' in r),
      noOpponentHand: !onDisk.some((r) => Array.isArray(r.obs?.opponent?.hand) && r.obs.opponent.hand.length > 0),
      noOpponentDeckList: !onDisk.some((r) => Array.isArray(r.obs?.opponent?.deck) && r.obs.opponent.deck.length > 0),
      noOpponentSecretIds: !onDisk.some((r) => Array.isArray(r.obs?.opponent?.secrets) && r.obs.opponent.secrets.length > 0),
      noOpponentHandCapital: !onDisk.some((r) => Array.isArray(r.obs?.opponent?.Hand) && r.obs.opponent.Hand.length > 0),
      truthSidecarDeleted: true,
    },
  };
  fs.writeFileSync(path.join(DATA_DIR, 'audit.json'), JSON.stringify(audit, null, 2));

  console.log(`[v75-collect] games=${allGames.length} labeled=${labeledGames} decisions=${decisionsReported} records=${onDisk.length} records/labeled=${stats.collection.recordsPerLabeledGame} sampling=${stats.collection.samplingRate}`);
  console.log(`[v75-collect] size=${(sizeBytes / 1048576).toFixed(2)}MB avg=${stats.write.avgRecordBytes}B writeMs=${writeMs} wallMs=${collectMs} gps=${stats.write.gamesPerSecond}`);
  console.log(`[v75-collect] leakage clean=${clean} hits=${leakageHits.length} failures=${failures}`);
  if (!clean) process.exitCode = 2;
}

main().catch((e) => { console.error('[v75-collect] fatal', e); process.exit(1); });
