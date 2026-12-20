// KAMIDAI v7.6 · 在线产局可选公共观测标签采集（独立新脚本，不改在跑的 fast pipeline / 14M 训练）
//
// 用途：供 fast pipeline 下一轮以“可选开关”方式挂载；在线产局同时落一份公开监督标签：
//   公开状态(obs.self/opponent) + 合法动作集(legalActions) + 所选动作(actionIndex/chosenAction) +
//   胜负(winner/winnerSide) + 回合(turn/turns) + 牌组(ourClass/oppClass/ourDeckId)。
// 不采对手隐藏手牌/牌库/奥秘身份；truth sidecar 读完即删；落盘前 0 泄漏审计。
//
// 用法（独立验证 1–2k 局）：
//   node scripts/v76-online-label-collect.mjs --games 1000 --procs 4 --workers 4 --policy greedy \
//       --label-out .tmp/v76-online-labels/labels.jsonl
//
// fast pipeline 下一轮接入（不改动当前运行文件）：
//   1. 产局进程照常调用 HsSim hidden，新增透传 --obs-out / --games-out 到临时目录；
//   2. 产局回合结束后，以可选参数 --label-out 调用本脚本做剥离/审计/追加；或复用本脚本的
//      buildPublicRecord / auditRecord 函数（纯函数，无后台副作用）。
//   3. 不传 --label-out 时行为与现状完全一致（不写标签文件）。

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const EXE = path.join(ROOT, '.tmp', 'hssim-v74', 'HsSim.exe');

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : (isNaN(Number(v)) ? v : Number(v));
}

const GAMES = Number(arg('games', 1000));
const PROCS = Number(arg('procs', 4));
const WORKERS = Number(arg('workers', 4));
const POLICY = String(arg('policy', 'greedy'));
const SEED_START = Number(arg('seed', 8600001));
const DECISION_RATIO = Number(arg('decision-ratio', 1.0));
const LABEL_OUT = String(arg('label-out', path.join(ROOT, '.tmp', 'v76-online-labels', 'labels.jsonl')));
const TMP_DIR = path.join(ROOT, '.tmp', 'v76-online-labels', 'tmp');
fs.mkdirSync(path.dirname(LABEL_OUT), { recursive: true });
fs.mkdirSync(TMP_DIR, { recursive: true });

const DECKS = [
  'mage', 'warrior', 'priest', 'mage-frost', 'warrior-control', 'priest-combo', 'paladin', 'paladin-control',
  'proof-mage', 'proof-warrior', 'core-2026-1', 'core-2026-2', 'core-2026-3', 'core-2026-4',
  'core-reprints-1', 'core-reprints-2', 'standard-spike1-druid', 'standard-batch-1-1', 'standard-batch-1-2',
  'pool-pilot-paladin-v1', 'pool-pilot-mage-v1', 'death-knight-v1-rainbow', 'death-knight-v1-frost', 'death-knight-v1-unholy',
];

const FORBIDDEN_TRUTH_KEYS = new Set([
  'truth', 'opponentDeck', 'opponentHand', 'opponentDeckRemaining', 'opponentPlayed',
  'oppSecretIds', 'oppHand', 'oppDeck', 'oppDeckId', 'Hand', 'Deck', 'Secrets', 'SecretZone', 'oppSecret',
]);
const ALLOWED_OPP_KEYS = new Set([
  'heroClass', 'heroName', 'hp', 'armor', 'mana', 'baseMana', 'fatigue',
  'handCount', 'deckCount', 'secretCount', 'secretsFired', 'weapon', 'board', 'quests', 'locations', 'played',
]);
const OPP_HIDDEN_ARRAYS = ['hand', 'deck', 'secrets', 'Hand', 'Deck', 'Secrets'];

function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
    .map((s) => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
}

/** 纯函数：从 HsSim 观测记录构造公开标签记录；剥离 truth 与对手隐藏字段。 */
export function buildPublicRecord(obs, gameMeta, policy) {
  const legal = Array.isArray(obs.legalActions) ? obs.legalActions : [];
  return {
    schema: 'v76-online-label/1',
    gameId: obs.gameId, seed: gameMeta?.seed ?? null,
    decisionIndex: obs.decisionIndex, turn: obs.turn, playerSide: obs.playerSide,
    ourClass: gameMeta?.ourClass ?? null, oppClass: gameMeta?.oppClass ?? null, ourDeckId: gameMeta?.ourDeckId ?? null,
    policy: policy ?? null,
    winner: gameMeta?.winner ?? null, winnerSide: gameMeta?.winnerSide ?? null, turns: gameMeta?.turns ?? null,
    actionIndex: obs.actionIndex, chosenAction: obs.chosenAction ?? null, legalActions: legal,
    obs: { self: obs.obs?.self || {}, opponent: obs.obs?.opponent || {} },
  };
}

/** 纯函数：0 泄漏审计，返回命中列表。 */
export function auditRecord(rec, pathPrefix) {
  const hits = [];
  const PUBLIC_SUB = new Set(['board', 'quests', 'locations', 'weapon', 'played']);
  const scan = (node, p, inOpp) => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach((x, i) => scan(x, `${p}[${i}]`, inOpp)); return; }
    for (const [k, v] of Object.entries(node)) {
      if (FORBIDDEN_TRUTH_KEYS.has(k)) hits.push({ path: `${p}.${k}`, key: k, kind: 'forbidden-truth-key' });
      if (inOpp && k !== 'opponent') {
        if (OPP_HIDDEN_ARRAYS.includes(k) && Array.isArray(v) && v.length > 0)
          hits.push({ path: `${p}.${k}`, key: k, kind: 'opponent-hidden-array', count: v.length });
        else if (!ALLOWED_OPP_KEYS.has(k)) hits.push({ path: `${p}.${k}`, key: k, kind: 'unknown-opponent-key' });
      }
      scan(v, `${p}.${k}`, inOpp ? (PUBLIC_SUB.has(k) ? false : true) : (k === 'opponent'));
    }
  };
  scan(rec, pathPrefix, false);
  return hits;
}

function runChunk(index, games, seed) {
  return new Promise((resolve) => {
    const tag = `online-${index}`;
    const obsOut = path.join(TMP_DIR, `${tag}.obs.jsonl`);
    const gamesOut = path.join(TMP_DIR, `${tag}.games.jsonl`);
    for (const f of [obsOut, gamesOut]) { try { fs.unlinkSync(f); } catch { } }
    const args = ['hidden', '--policy', POLICY, '--workers', String(WORKERS), '--games', String(games),
      '--seeds', `${seed}..${seed + games - 1}`, '--decks', DECKS.join(','),
      '--obs-games', String(games), '--obs-out', obsOut, '--games-out', gamesOut, '--light'];
    const t0 = Date.now();
    const child = spawn(EXE, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', () => {
      const gameRows = readJsonl(gamesOut);
      const obsRows = readJsonl(obsOut);
      const truth = gamesOut + '.truth.jsonl';
      try { if (fs.existsSync(truth)) fs.unlinkSync(truth); } catch { }
      for (const f of [obsOut, gamesOut]) { try { fs.unlinkSync(f); } catch { } }
      resolve({ ok: gameRows.length > 0, games: gameRows.length, obs: obsRows.length, wallMs: Date.now() - t0, gameRows, obsRows, stderr: stderr.slice(-300) });
    });
  });
}

async function main() {
  if (!fs.existsSync(EXE)) throw new Error(`HsSim 未找到: ${EXE}`);
  const per = Math.ceil(GAMES / PROCS);
  const chunks = [];
  for (let i = 0; i < PROCS; i++) {
    const n = Math.max(0, Math.min(per, GAMES - i * per));
    if (n > 0) chunks.push({ index: i, games: n, seed: SEED_START + i * per });
  }
  console.log(`[v76-online] games=${GAMES} procs=${PROCS} workers=${WORKERS} policy=${POLICY} labelOut=${LABEL_OUT}`);

  const results = await Promise.all(chunks.map((c) => runChunk(c.index, c.games, c.seed)));
  const gameById = new Map();
  for (const r of results) for (const g of r.gameRows) gameById.set(g.gameId, g);

  const all = [];
  for (const r of results) for (const obs of r.obsRows) all.push(buildPublicRecord(obs, gameById.get(obs.gameId) || {}, POLICY));
  const keepMod = Math.max(1, Math.round(1 / DECISION_RATIO));
  const records = all.filter((r) => (r.decisionIndex ?? 0) % keepMod < Math.round(DECISION_RATIO * keepMod));

  // 0 泄漏审计
  const hits = [];
  records.forEach((rec, i) => hits.push(...auditRecord(rec, `record[${i}]`)));
  const clean = hits.length === 0;

  const body = records.map((r) => JSON.stringify(r)).join('\n') + (records.length ? '\n' : '');
  fs.writeFileSync(LABEL_OUT, body);
  const labeledGames = new Set(records.map((r) => r.gameId)).size;
  const summary = {
    generatedAt: new Date().toISOString(),
    games: results.reduce((s, r) => s + r.games, 0), labeledGames,
    records: records.length, policy: POLICY, decisionRatio: DECISION_RATIO,
    sizeBytes: fs.statSync(LABEL_OUT).size, leakage: { clean, hitCount: hits.length, hits: hits.slice(0, 50) },
    labelOut: path.relative(ROOT, LABEL_OUT),
  };
  fs.writeFileSync(path.join(path.dirname(LABEL_OUT), 'label-audit.json'), JSON.stringify(summary, null, 2));
  console.log(`[v76-online] games=${summary.games} labeled=${labeledGames} records=${records.length} size=${summary.sizeBytes}B clean=${clean} hits=${hits.length}`);
  if (!clean) process.exitCode = 2;
}

main().catch((e) => { console.error('[v76-online] fatal', e); process.exit(1); });
