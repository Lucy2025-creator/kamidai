// Self-play data generation for KamiNet (v4: 3-row board + tactical order actions).
// Usage: node training/selfplay.mjs --games 8000 --tag v4 --teacher 3 [--workers 8] [--no-tactics] [--use-net]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { createBattle, applyAction, runCombat } from '../src/game/engine.js';
import { planSearch, getNet } from '../src/game/ai.js';
import { encodeState, actionIndex, END_ACTION } from '../src/game/features.js';
import { autoDeck, HERO_LIST, ARCHETYPE_KEYS, mulberry } from '../src/game/content.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
function arg(name, def) { const i = args.indexOf('--' + name); return i >= 0 ? (args[i + 1] ?? true) : def; }
const GAMES = parseInt(arg('games', '1000'), 10);
let TAG = arg('tag', 'v1');
let TEACHER = parseInt(arg('teacher', '3'), 10);
let SEED0 = parseInt(arg('seed', '1000'), 10);
let USE_NET = args.includes('--use-net');
// KamiNet v4: teachers use the tactical action space (hold / charge / focus / move) by default.
let TACTICS = !args.includes('--no-tactics');
let MIX = parseFloat(arg('mix', '0.25')); // probability of using a weaker teacher for diversity
const WORKERS = Math.max(1, Math.min(24, parseInt(arg('workers', '1'), 10)));
const OUT_DIR = path.join(__dirname, 'data');
fs.mkdirSync(OUT_DIR, { recursive: true });
const HEROES = HERO_LIST.map((h) => h.id);

function playGames(start, end, seedSalt) {
  const lines = [];
  let totalSamples = 0, totalActions = 0, finished = 0;
  const t0 = Date.now();
  const rng = mulberry((SEED0 ^ 0x9e3779b9 ^ seedSalt) >>> 0);
  const net = USE_NET ? getNet() : null;
  if (USE_NET && !net) throw new Error('No trained net available for --use-net');
  function pickTeacher() {
    if (TEACHER <= 2) return 2;
    if (rng() < MIX) return 2;
    return TEACHER;
  }
  for (let g = start; g < end; g++) {
    const seed = SEED0 + g * 37 + 1;
    const hr = mulberry(seed ^ 0xabcdef);
    const heroP = HEROES[Math.floor(hr() * HEROES.length)];
    let heroE = HEROES[Math.floor(hr() * HEROES.length)];
    if (heroE === heroP) heroE = HEROES[(HEROES.indexOf(heroP) + 1) % HEROES.length];
    const archP = ARCHETYPE_KEYS[heroP][Math.floor(hr() * 3)];
    const archE = ARCHETYPE_KEYS[heroE][Math.floor(hr() * 3)];
    const deckP = autoDeck(heroP, archP, 24, (seed * 13) >>> 0, 0.35 + hr() * 0.35, 0.25 + hr() * 0.3);
    const deckE = autoDeck(heroE, archE, 24, (seed * 17 + 5) >>> 0, 0.35 + hr() * 0.35, 0.25 + hr() * 0.3);
    const state = createBattle({ seed, kind: 'selfplay', player: { heroId: heroP, leaderName: heroP, deck: deckP, hp: 36, maxHp: 36 }, enemy: { heroId: heroE, leaderName: heroE, deck: deckE, hp: 36, maxHp: 36 } });
    const samples = [];
    let guard = 0;
    while (!state.winner && guard++ < 30) {
      for (const side of ['player', 'enemy']) {
        if (state.winner) break;
        const lv = pickTeacher();
        const plan = planSearch(state, side, { level: lv, net: USE_NET ? net : null, alpha: USE_NET ? undefined : 0, tactics: TACTICS });
        for (const action of plan) {
          if (state.winner) break;
          const feats = encodeState(state, side);
          const ai = actionIndex(action, side);
          if (ai >= 0) samples.push({ side, a: ai, f: feats });
          const res = applyAction(state, side, action, null);
          if (!res.ok) break;
        }
        if (!state.winner) {
          const feats = encodeState(state, side);
          samples.push({ side, a: END_ACTION, f: feats });
        }
      }
      if (state.winner) break;
      runCombat(state, null);
    }
    const winner = state.winner || (state.sides.player.hp === state.sides.enemy.hp ? 'draw' : state.sides.player.hp > state.sides.enemy.hp ? 'player' : 'enemy');
    if (state.winner) finished++;
    for (const s of samples) {
      const v = winner === 'draw' ? 0.5 : winner === s.side ? 1 : 0;
      const f = s.f.map((x) => Math.round(x * 10000) / 10000);
      lines.push(JSON.stringify({ g, a: s.a, v, f }));
      totalSamples++;
      if (s.a !== END_ACTION) totalActions++;
    }
    if ((g - start + 1) % 200 === 0 && WORKERS <= 1) {
      const el = ((Date.now() - t0) / 1000).toFixed(1);
      console.log(`[${TAG}] ${g - start + 1}/${end - start} games, ${totalSamples} samples, ${el}s`);
    }
  }
  return { lines, totalSamples, totalActions, finished, seconds: +((Date.now() - t0) / 1000).toFixed(1) };
}

async function main() {
  const t0 = Date.now();
  const outFile = path.join(OUT_DIR, `selfplay_${TAG}.jsonl.gz`);
  let totalSamples = 0, totalActions = 0, finished = 0;
  let fileSizeMB = 0;
  if (WORKERS <= 1) {
    const res = playGames(0, GAMES, 0);
    fs.writeFileSync(outFile, zlib.gzipSync(Buffer.from(res.lines.join('\n'), 'utf8'), { level: 6 }));
    totalSamples = res.totalSamples; totalActions = res.totalActions; finished = res.finished;
    fileSizeMB = +(fs.statSync(outFile).size / 1e6).toFixed(2);
  } else {
    const per = Math.ceil(GAMES / WORKERS);
    const jobs = [];
    for (let w = 0; w < WORKERS; w++) {
      const start = w * per, end = Math.min(GAMES, start + per);
      if (start >= end) continue;
      jobs.push({ w, start, end });
    }
    await Promise.all(jobs.map((job) => new Promise((resolve, reject) => {
      const partFile = path.join(OUT_DIR, `.selfplay_${TAG}.part${job.w}.jsonl.gz`);
      const worker = new Worker(fileURLToPath(import.meta.url), {
        workerData: { worker: true, start: job.start, end: job.end, seedSalt: (job.w + 1) * 0x1000193, partFile, tag: TAG, teacher: TEACHER, mix: MIX, seed0: SEED0, useNet: USE_NET, tactics: TACTICS },
      });
      worker.on('error', reject);
      worker.on('exit', (code) => { if (code !== 0) reject(new Error(`worker ${job.w} exited ${code}`)); else resolve(); });
    })));
    // Merge gz parts (decompress -> concat -> gzip) in game order.
    const chunks = [];
    jobs.forEach((job) => {
      const partFile = path.join(OUT_DIR, `.selfplay_${TAG}.part${job.w}.jsonl.gz`);
      // Each worker file has no trailing newline; add one so the merged JSONL never glues two records together.
      chunks.push(zlib.gunzipSync(fs.readFileSync(partFile)), Buffer.from('\n'));
      const stats = JSON.parse(fs.readFileSync(partFile + '.meta.json', 'utf8'));
      totalSamples += stats.totalSamples; totalActions += stats.totalActions; finished += stats.finished;
      try { fs.unlinkSync(partFile); } catch (e) {}
      try { fs.unlinkSync(partFile + '.meta.json'); } catch (e) {}
    });
    fs.writeFileSync(outFile, zlib.gzipSync(Buffer.concat(chunks), { level: 6 }));
    fileSizeMB = +(fs.statSync(outFile).size / 1e6).toFixed(2);
  }
  const meta = { tag: TAG, games: GAMES, workers: WORKERS, samples: totalSamples, actions: totalActions, teacher: TEACHER, useNet: USE_NET, tactics: TACTICS, mix: MIX, seed: SEED0, finished, seconds: +((Date.now() - t0) / 1000).toFixed(1), file: path.basename(outFile), sizeMB: fileSizeMB };
  fs.writeFileSync(path.join(OUT_DIR, `selfplay_${TAG}.meta.json`), JSON.stringify(meta, null, 2));
  console.log('DONE', meta);
}

if (isMainThread) {
  main().catch((err) => { console.error(err); process.exit(1); });
} else if (workerData && workerData.worker) {
  try {
    const { start, end, seedSalt, partFile } = workerData;
    if (workerData.tag != null) TAG = workerData.tag;
    if (workerData.teacher != null) TEACHER = workerData.teacher;
    if (workerData.mix != null) MIX = workerData.mix;
    if (workerData.seed0 != null) SEED0 = workerData.seed0;
    if (workerData.useNet != null) USE_NET = workerData.useNet;
    if (workerData.tactics != null) TACTICS = workerData.tactics;
    const res = playGames(start, end, seedSalt);
    fs.writeFileSync(partFile, zlib.gzipSync(Buffer.from(res.lines.join('\n'), 'utf8'), { level: 6 }));
    fs.writeFileSync(partFile + '.meta.json', JSON.stringify({ totalSamples: res.totalSamples, totalActions: res.totalActions, finished: res.finished, seconds: res.seconds }));
    parentPort.postMessage({ totalSamples: res.totalSamples, totalActions: res.totalActions, finished: res.finished, seconds: res.seconds });
    process.stdout.write(`[${TAG}] worker ${start}-${end} done: ${res.totalSamples} samples, ${res.seconds}s\n`);
    process.exitCode = 0;
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  }
}
