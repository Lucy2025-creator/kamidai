#!/usr/bin/env node
// KAMIDAI · SoloStone AI 观战台（独立分支 / 纯观看 / 不影响训练）
//
// 拓扑：
//   standalone server (本文件, 127.0.0.1:5192)
//     ├─ SSE/REST 静态前端 watch/{index.html,watch.css,watch.js}
//     ├─ Python 侧车 training/v79/v79_ss_sidecar.py（CPU 推理，加载 V78 最强权重）
//     └─ 每局拉起 SoloStone HsSim hidden --policy oracle（真实引擎、隐藏信息公开观测）
//
// 纪律：
//   · 只读主仓库权重/引擎/卡面；不会写 training/、src/、main 分支或任何训练产物。
//   · 侧车固定 --device cpu --threads 2，不占用训练 GPU；单局单 worker、可暂停/调速/跳过。
//   · 观战桥只使用 SoloStone 的公开观测（己方手牌 + 双方公开场面）与合法动作列表。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  resolveCard, resolveSsCardId, mapSsObsToSnapshot, MAIN_ROOT,
} from '../scripts/monitor-common.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WATCH_DIR = path.join(ROOT, 'watch');
const RUNTIME_DIR = process.env.KAMIDAI_WATCH_RUNTIME || path.join(ROOT, '.watch-runtime');
const REPLAY_DIR = path.join(RUNTIME_DIR, 'replays');
const TMP_DIR = path.join(RUNTIME_DIR, 'tmp');
fs.mkdirSync(REPLAY_DIR, { recursive: true });
fs.mkdirSync(TMP_DIR, { recursive: true });

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}
const PORT = Number(process.env.KAMIDAI_WATCH_PORT || arg('port', '5192'));
const HOST = process.env.KAMIDAI_WATCH_HOST || '127.0.0.1';
const WEIGHTS = process.env.KAMIDAI_WATCH_WEIGHTS || path.join(MAIN_ROOT, 'training', 'v77', 'weights-v78-full-best.pt');
const PY = process.env.KAMIDAI_PYTHON || path.join(MAIN_ROOT, '.tmp', 'torch-cuda-venv', 'Scripts', 'python.exe');
const SIDECAR_SCRIPT = process.env.KAMIDAI_WATCH_SIDECAR || path.join(MAIN_ROOT, 'training', 'v79', 'v79_ss_sidecar.py');
const SS_ROOT = path.join(MAIN_ROOT, 'third_party', 'SoloStone');
const NODE_EXE = process.execPath;

// SoloStone classic 套件可用炉石原版职业牌组（与 monitor-solostone 同口径）。
const DECK_WHITELIST = [
  'mage', 'mage-frost', 'warrior', 'warrior-control',
  'priest', 'priest-combo', 'paladin', 'paladin-control',
];
const DECK_LABEL = {
  mage: '法师 · 经典', 'mage-frost': '冰法', warrior: '战士 · 经典', 'warrior-control': '防战',
  priest: '牧师 · 经典', 'priest-combo': '连击牧', paladin: '圣骑士 · 经典', 'paladin-control': '奶骑',
};
const TYPE_MAP = {
  CHOOSE: 'CHOOSE', END_TURN: 'END_TURN', HERO_ATTACK: 'HERO_ATTACK', HERO_POWER: 'HERO_POWER',
  MINION_ATTACK: 'MINION_ATTACK', PLAY_CARD: 'PLAY_CARD', TRADE_CARD: 'TRADE_CARD',
  ACTIVATE_LOCATION: 'ACTIVATE_LOCATION', ACTIVATE_OLD_GOD: 'ACTIVATE_OLD_GOD',
};
const ACT_VERB = {
  PLAY_CARD: '打出', MINION_ATTACK: '指挥随从攻击', HERO_ATTACK: '英雄攻击', HERO_POWER: '使用英雄技能',
  END_TURN: '结束回合', CHOOSE: '抉择', TRADE_CARD: '交易', ACTIVATE_LOCATION: '启动地标',
  ACTIVATE_OLD_GOD: '启动古神',
};

// ---------- 权重元信息 ----------
function weightInfo() {
  const out = {
    version: 'v78-full-best', label: 'V78 最强权重',
    file: path.relative(MAIN_ROOT, WEIGHTS).replace(/\\/g, '/'),
    params: 11116836, exists: false, sizeBytes: null, mtime: null,
    device: 'cpu', threads: 2, engine: 'SoloStone · HsSim hidden oracle',
    policy: 'V78 策略头 argmax · 公开信息观测', hiddenInfo: '仅公开观测 + 行动方己方手牌',
  };
  try {
    const st = fs.statSync(WEIGHTS);
    out.exists = true; out.sizeBytes = st.size; out.mtime = st.mtime.toISOString();
  } catch { /* 保持 exists=false */ }
  return out;
}

// ---------- 运行状态 ----------
const SSE_CLIENTS = new Set();
let eventSeq = 0;
const state = {
  control: { paused: false, speed: 1, stepMs: 1500 },
  phase: 'boot', // boot | loading | playing | intermission | error
  gameIndex: 0,
  meta: null,
  snapshot: null,
  decision: null,
  log: [],
  scores: { player: 0, enemy: 0, draw: 0 },
  recentGames: [],
  lastGame: null,
  weights: weightInfo(),
  sidecar: { ready: false, error: null, device: 'cpu' },
  updatedAt: new Date().toISOString(),
};
let currentChild = null;
let currentReplay = [];
let currentReplayId = null;
let skipRequested = false;
let paused = false;
let speed = 1;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function nowIso() { return new Date().toISOString(); }

function pushEvent(type, payload = {}, { replay = true } = {}) {
  const ev = { seq: ++eventSeq, type, ts: nowIso(), ...payload };
  if (replay) currentReplay.push(ev);
  for (const res of SSE_CLIENTS) {
    try { res.write(`data: ${JSON.stringify(ev)}\n\n`); } catch { SSE_CLIENTS.delete(res); }
  }
  return ev;
}

function statusPayload() {
  return {
    phase: state.phase, control: state.control, scores: state.scores,
    gameIndex: state.gameIndex, meta: state.meta, weights: state.weights,
    sidecar: state.sidecar, recentGames: state.recentGames.slice(-8),
    updatedAt: state.updatedAt,
  };
}
function broadcastStatus() {
  state.updatedAt = nowIso();
  pushEvent('status', statusPayload(), { replay: false });
}

function pushLog(side, text, turn) {
  const line = { side, text, turn: turn ?? null, ts: nowIso() };
  state.log.push(line);
  if (state.log.length > 60) state.log.shift();
  return line;
}

// ---------- Python 侧车（V78, CPU） ----------
let sidecar = null;
let sidecarReadyResolve = null;
let sidecarReady = new Promise((r) => { sidecarReadyResolve = r; });
let sidecarPending = new Map();
let sidecarSeq = 0;
let sidecarRestartTimer = null;

function startSidecar() {
  if (sidecar && !sidecar.killed) return;
  state.sidecar = { ready: false, error: null, device: 'cpu' };
  const args = [
    SIDECAR_SCRIPT, '--weights', WEIGHTS, '--device', 'cpu', '--threads', '2',
    '--tag', 'watch-v78', '--vram-frac', '0', '--batch', '0',
  ];
  console.log('[watch] starting sidecar:', PY, args.join(' '));
  const proc = spawn(PY, args, {
    cwd: MAIN_ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1',
      TEMP: TMP_DIR, TMP: TMP_DIR,
    },
  });
  sidecar = proc;
  let buf = '';
  proc.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.ready) {
        state.sidecar = { ready: true, error: null, device: msg.device || 'cpu', tag: msg.tag || 'watch-v78', nDecks: msg.nDecks ?? null };
        console.log('[watch] sidecar ready:', JSON.stringify(msg));
        sidecarReadyResolve?.(true);
        broadcastStatus();
        continue;
      }
      const p = sidecarPending.get(msg.id);
      if (p) { sidecarPending.delete(msg.id); p.resolve(msg); }
    }
  });
  proc.stderr.on('data', (d) => {
    const s = d.toString().trim();
    if (s) console.error('[watch:sidecar] ' + s.slice(0, 1000));
  });
  proc.on('exit', (code) => {
    console.error(`[watch] sidecar exit code=${code}`);
    state.sidecar = { ready: false, error: `sidecar exit ${code}`, device: 'cpu' };
    for (const p of sidecarPending.values()) p.reject(new Error(`sidecar exit ${code}`));
    sidecarPending.clear();
    sidecar = null;
    if (!serverClosing) {
      clearTimeout(sidecarRestartTimer);
      sidecarRestartTimer = setTimeout(() => {
        sidecarReady = new Promise((r) => { sidecarReadyResolve = r; });
        startSidecar();
      }, 1500);
    }
  });
  proc.on('error', (err) => {
    console.error('[watch] sidecar spawn error:', err.message);
    state.sidecar.error = err.message;
  });
}

function sidecarDecide(payload) {
  return new Promise((resolve, reject) => {
    if (!sidecar || sidecar.killed) return reject(new Error('sidecar not running'));
    const id = `w${++sidecarSeq}`;
    const timer = setTimeout(() => {
      sidecarPending.delete(id);
      reject(new Error('sidecar timeout 30s'));
    }, 30_000);
    sidecarPending.set(id, {
      resolve: (msg) => { clearTimeout(timer); resolve(msg); },
      reject: (err) => { clearTimeout(timer); reject(err); },
    });
    try {
      sidecar.stdin.write(JSON.stringify({ id, ...payload }) + '\n');
    } catch (err) {
      clearTimeout(timer); sidecarPending.delete(id); reject(err);
    }
  });
}

// ---------- SoloStone 进程 ----------
function runtimeEnv() {
  const sdk = path.join(MAIN_ROOT, '.tmp', 'dotnet-sdk');
  return {
    ...process.env,
    DOTNET_ROOT: fs.existsSync(sdk) ? sdk : (process.env.DOTNET_ROOT || ''),
    PATH: (fs.existsSync(sdk) ? sdk + ';' : '') + (process.env.PATH || ''),
    DOTNET_CLI_HOME: path.join(TMP_DIR, 'dotnet-home'),
    NUGET_PACKAGES: path.join(TMP_DIR, 'nuget'),
    TEMP: TMP_DIR, TMP: TMP_DIR,
    DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1',
  };
}

function resolveRuntime() {
  const dir = path.join(MAIN_ROOT, '.tmp', 'hssim', 'bin', 'Release', 'net10.0');
  const exe = process.env.KAMIDAI_HSSIM_EXE || path.join(dir, 'HsSim.exe');
  const dll = path.join(dir, 'HsSim.dll');
  const dotnet = process.env.KAMIDAI_DOTNET || path.join(MAIN_ROOT, '.tmp', 'dotnet-sdk', 'dotnet.exe');
  if (fs.existsSync(exe)) return { exe, dll, dotnet, useExe: true };
  if (fs.existsSync(dll)) return { exe, dll, dotnet, useExe: false };
  throw new Error('HsSim 未找到：' + exe);
}

function parseGameId(gameId) {
  const m = /^([^-]+)-(.+)-vs-(.+)-s(\d+)-(.+)-hidden$/.exec(gameId || '');
  if (!m) return { playerDeck: null, enemyDeck: null, seed: null, policy: null };
  return { playerDeck: m[2], enemyDeck: m[3], seed: Number(m[4]), policy: m[5] };
}

function parseWinner(stderr) {
  if (!stderr) return { winner: null, summary: null };
  const m = stderr.match(/hidden:\s*(\{.*\})/);
  if (!m) return { winner: null, summary: null };
  let j = null;
  try { j = JSON.parse(m[1]); } catch { return { winner: null, summary: null }; }
  let winner = null;
  if (j.draw === 1) winner = 'draw';
  else if (j.winner1 === 1) winner = 'player';
  else if (j.winner2 === 1) winner = 'enemy';
  return { winner, summary: j };
}

// ---------- 观测 → 侧车输入 ----------
function compactBoard(board) {
  return (board || []).map((m) => {
    const c = resolveCard(m.id || m.cardId || '', m);
    return {
      id: m.id || m.cardId || null, atk: m.atk ?? c.atk ?? 0, hp: m.hp ?? m.health ?? c.hp ?? 0,
      frozen: !!m.frozen, taunt: !!m.taunt, charge: !!m.charge, rush: !!m.rush,
      divineShield: !!m.divineShield, lifesteal: !!m.lifesteal, windfury: !!m.windfury, stealth: !!m.stealth,
    };
  });
}
function compactSide(s, { withHand = false } = {}) {
  const hand = (s.hand || []).map((h) => ({
    id: h.id || h.cardId || null, cost: h.cost || 0,
    type: String(h.type || 'OTHER').toUpperCase(), atk: h.atk || 0, health: h.health ?? h.hp ?? 0,
  }));
  return {
    heroClass: s.heroClass || s.heroId || '',
    hp: s.hp ?? 30, armor: s.armor ?? 0, mana: s.mana ?? 0, baseMana: s.baseMana ?? s.maxMana ?? 0,
    fatigue: s.fatigue ?? 0, handCount: s.handCount ?? hand.length, deckCount: s.deckCount ?? 0,
    secretCount: s.secretCount ?? 0, secretsFired: s.secretsFired ?? 0,
    wAtk: s.weapon?.atk || 0, wDur: s.weapon?.durability ?? s.weapon?.dur ?? 0,
    board: compactBoard(s.board), hand: withHand ? hand : [],
    played: (s.played || []).slice(-24).map((x) => (typeof x === 'string' ? x : x?.id)).filter(Boolean),
  };
}
const HERO_ID_BY_CLASS = {
  WARRIOR: 'HERO_01', SHAMAN: 'HERO_02', ROGUE: 'HERO_03', PALADIN: 'HERO_04', HUNTER: 'HERO_05',
  DRUID: 'HERO_06', WARLOCK: 'HERO_07', MAGE: 'HERO_08', PRIEST: 'HERO_09',
  DEMONHUNTER: 'HERO_10', DEATHKNIGHT: 'HERO_11',
};
function normCardId(id) {
  if (!id) return null;
  const s = String(id);
  return (s.startsWith('hs_') ? s.slice(3) : s).toUpperCase();
}
function canonicalSidecarActions(legal, { mulligan = false, selfClass = '' } = {}) {
  if (mulligan) {
    return {
      actions: legal.map((l) => ({ type: TYPE_MAP[String(l.type || '').toUpperCase()] || 'CHOOSE', sourceId: null, targetId: null })),
      origIndices: legal.map((_, i) => i),
    };
  }
  const ownHeroId = HERO_ID_BY_CLASS[String(selfClass || '').toUpperCase()] || null;
  const byKey = new Map();
  for (let i = 0; i < legal.length; i++) {
    const l = legal[i] || {};
    const type = String(l.type || '').toUpperCase();
    const sourceId = normCardId(l.sourceId);
    let targetId = normCardId(l.targetId);
    if (targetId && /^HERO_/i.test(targetId)) targetId = 'HERO';
    const action = { type: TYPE_MAP[type] || 'OTHER', sourceId, targetId };
    const key = [action.type, action.sourceId || '', action.targetId || ''].join('|');
    // 同一规范动作（不同站位/重复英雄目标）只保留一个；英雄目标优先代表“敌方英雄”。
    const rawTargetHero = String(l.targetId || '');
    const pref = targetId === 'HERO' && rawTargetHero && rawTargetHero !== ownHeroId ? 2 : 1;
    const prev = byKey.get(key);
    if (!prev || pref > prev.pref) byKey.set(key, { action, origIndex: i, pref });
  }
  const entries = [...byKey.values()];
  return { actions: entries.map((e) => e.action), origIndices: entries.map((e) => e.origIndex) };
}
function sidecarRequestFromOracle(req, actionsOverride = null) {
  const o = req.obs || {};
  const self = compactSide(o.self || {}, { withHand: true });
  const foe = compactSide(o.opponent || o.foe || {}, { withHand: false });
  const actions = actionsOverride || (req.legal || []).map((l) => ({
    type: TYPE_MAP[l.type] || 'OTHER', sourceId: normCardId(l.sourceId), targetId: normCardId(l.targetId),
  }));
  return {
    actions, ourClass: self.heroClass, oppClass: foe.heroClass, turn: req.turn ?? 0,
    side: req.side === 'opponent' || req.side === 'enemy' ? 'enemy' : 'player',
    self, foe,
  };
}

function cardName(id, fallback, isTarget = false) {
  const sid = id ? String(id) : '';
  const fb = fallback ? String(fallback) : '';
  if (/^HERO_/i.test(sid) || /^HERO_/i.test(fb)) {
    if (fb && !/^HERO_/i.test(fb)) return fb;
    return isTarget ? '敌方英雄' : '英雄';
  }
  if (id) {
    const c = resolveCard(id, {});
    if (c?.name) return c.name;
  }
  return fb || sid;
}
function isMulliganLegal(legal, req) {
  return (req?.turn ?? 2) <= 1 && Array.isArray(legal) && legal.length > 0
    && legal.every((l) => String(l?.type || '').toUpperCase() === 'CHOOSE');
}
function legalLabel(legal, { mulligan = false, index = 0 } = {}) {
  if (!legal) return '结束回合';
  const type = String(legal.type || '').toUpperCase();
  if (type === 'END_TURN') return '结束回合';
  if (mulligan) return `起手调度方案 #${index + 1}`;
  const src = cardName(legal.sourceId, legal.sourceName, false);
  const tgt = cardName(legal.targetId, legal.targetName, true);
  const verb = ACT_VERB[type] || type || '行动';
  if (type === 'PLAY_CARD' || type === 'CHOOSE' || type === 'TRADE_CARD') return `${verb} ${src}${tgt ? ' → ' + tgt : ''}`.trim();
  if (type === 'MINION_ATTACK' || type === 'HERO_ATTACK') return `${verb} ${src}${tgt ? ' → ' + tgt : ''}`;
  return `${verb}${src ? ' ' + src : ''}${tgt ? ' → ' + tgt : ''}`;
}

function shortAction(legal, legalIndex, opts = {}) {
  if (!legal) return { text: '结束回合', type: 'END_TURN', cardId: null, targetName: null };
  const type = String(legal.type || '').toUpperCase();
  let srcName = cardName(legal.sourceId, legal.sourceName, false);
  if (!srcName && type === 'HERO_ATTACK') srcName = '英雄';
  const tgtName = legal.targetId ? cardName(legal.targetId, legal.targetName, true) : null;
  let text = '';
  if (opts.mulligan) text = `起手调度方案 #${legalIndex + 1}`;
  else if (type === 'END_TURN') text = '结束回合';
  else if (type === 'PLAY_CARD') text = `打出 ${srcName}${tgtName ? ' → ' + tgtName : ''}`;
  else if (type === 'MINION_ATTACK' || type === 'HERO_ATTACK') text = `${srcName}${tgtName ? ' 攻击 ' + tgtName : ' 攻击'}`;
  else if (type === 'HERO_POWER') text = `英雄技能${tgtName ? ' → ' + tgtName : ''}`;
  else text = legalLabel(legal, { mulligan: !!opts.mulligan, index: legalIndex });
  const cardId = type === 'PLAY_CARD' || type === 'MINION_ATTACK' ? legal.sourceId : (type === 'END_TURN' || type === 'CHOOSE' ? null : legal.sourceId);
  return { text, type, cardId: cardId || null, sourceName: srcName || null, targetName: tgtName || null, legalIndex };
}

function deckLabel(id) { return DECK_LABEL[id] || id || '随机牌组'; }

// ---------- 暂停 / 调速 / 跳过 ----------
async function waitWhilePaused() {
  while (paused && !skipRequested) {
    await sleep(80);
    if (!currentChild) break;
  }
}
async function pace(ms) {
  let remaining = ms;
  while (remaining > 0 && !skipRequested) {
    await waitWhilePaused();
    if (skipRequested) break;
    const chunk = Math.min(remaining, 80);
    await sleep(chunk);
    if (!paused) remaining -= chunk;
  }
}

function skipCurrentGame() {
  skipRequested = true;
  if (currentChild) {
    try { currentChild.kill(); } catch { /* ignore */ }
  }
  broadcastStatus();
}

// ---------- 单局流程 ----------
async function runGame(gameIndex) {
  const rt = resolveRuntime();
  const seedBase = Number(process.env.KAMIDAI_WATCH_SEED || 880001);
  const seed = seedBase + gameIndex;
  const gameKey = `watch-${gameIndex}-${seed}`;
  currentReplay = [];
  currentReplayId = `${gameKey}`;
  state.gameIndex = gameIndex;
  state.meta = {
    gameIndex, seed, gameId: null, playerDeck: null, enemyDeck: null,
    playerHero: null, enemyHero: null, startedAt: nowIso(),
  };
  state.snapshot = null; state.decision = null;
  state.phase = 'playing';
  broadcastStatus();
  pushEvent('game_start', { gameIndex, seed, meta: state.meta }, { replay: true });

  const baseArgs = [
    'hidden', '--suite', 'classic', '--games', '1', '--workers', '1',
    '--seeds', `${seed}..${seed}`, '--decks', DECK_WHITELIST.join(','),
    '--policy', 'oracle', '--light',
  ];
  const argv = rt.useExe ? [rt.exe, ...baseArgs] : [rt.dotnet, rt.dll, ...baseArgs];
  const child = spawn(argv[0], argv.slice(1), {
    cwd: SS_ROOT, env: runtimeEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  currentChild = child;
  skipRequested = false;
  let stdoutBuf = '';
  let stderrBuf = '';
  let chain = Promise.resolve();
  let decisionCount = 0;
  let lastPlayerHand = [];

  child.stderr.on('data', (chunk) => {
    stderrBuf += chunk.toString();
    if (stderrBuf.length > 80_000) stderrBuf = stderrBuf.slice(-60_000);
  });
  child.on('error', (err) => console.error('[watch] HsSim spawn error:', err.message));

  const done = new Promise((resolve) => {
    child.on('close', (code, signal) => resolve({ code, signal }));
  });

  child.stdout.on('data', (chunk) => {
    stdoutBuf += chunk.toString('utf8');
    const parts = stdoutBuf.split(/\r?\n/);
    stdoutBuf = parts.pop();
    for (const line of parts) {
      if (!line.trim()) continue;
      let req;
      try { req = JSON.parse(line); } catch { continue; }
      if (req.phase !== 'decision') continue;
      chain = chain.then(async () => {
        if (skipRequested || !currentChild) return;
        const side = req.side === 'opponent' || req.side === 'enemy' ? 'enemy' : 'player';
        const legal = req.legal || [];
        const mulligan = isMulliganLegal(legal, req);
        // 初始化对局元信息
        if (!state.meta.gameId) {
          const parsed = parseGameId(req.gameId);
          state.meta = {
            ...state.meta, gameId: req.gameId, ...parsed,
            seed: parsed.seed ?? seed,
            playerDeck: parsed.playerDeck || req.obs?.self?.heroClass || null,
            enemyDeck: parsed.enemyDeck || req.obs?.opponent?.heroClass || null,
            playerHero: req.obs?.self?.heroName || req.obs?.self?.heroClass || null,
            enemyHero: req.obs?.opponent?.heroName || req.obs?.opponent?.heroClass || null,
          };
        }
        const started = Date.now();
        const selfClass = req.obs?.self?.heroClass || req.obs?.self?.heroId || '';
        const { actions: sideActions, origIndices } = canonicalSidecarActions(legal, { mulligan, selfClass });
        const canonicalCount = sideActions.length;
        let resp = null;
        let bridgeError = null;
        try {
          resp = await sidecarDecide(sidecarRequestFromOracle(req, sideActions));
          if (resp.error) throw new Error(resp.error);
        } catch (err) {
          bridgeError = String(err.message || err);
          console.error('[watch] sidecar decide failed:', bridgeError);
        }
        const canonIdx = resp && Number.isFinite(resp.actionIndex)
          ? Math.max(0, Math.min(canonicalCount - 1, resp.actionIndex)) : 0;
        const idx = origIndices[canonIdx] ?? 0;
        const chosenLegal = legal[idx] || null;
        const action = shortAction(chosenLegal, idx, { mulligan });
        const elapsedMs = Math.max(1, Date.now() - started);

        // 快照（公开观测；对手手牌只留张数）
        const snapshot = mapSsObsToSnapshot(
          { obs: req.obs, playerSide: side, turn: req.turn, gameId: req.gameId },
          { godView: false },
        );
        snapshot.engine = 'solostone';
        snapshot.gameIndex = gameIndex;
        snapshot.seed = state.meta.seed;
        snapshot.playerDeck = state.meta.playerDeck;
        snapshot.enemyDeck = state.meta.enemyDeck;
        snapshot.decks = { player: deckLabel(state.meta.playerDeck), enemy: deckLabel(state.meta.enemyDeck) };
        // 蓝方手牌在红方回合不公开：用蓝方上一回合最后一次公开手牌做灰显缓存，仅供旁观。
        if (!mulligan) {
          const curPlayerHand = snapshot.players?.player?.hand || [];
          if (side === 'player' && curPlayerHand.length) {
            lastPlayerHand = curPlayerHand.map((c) => ({ ...c }));
          } else if (side === 'enemy' && !curPlayerHand.length && lastPlayerHand.length) {
            snapshot.players.player.hand = lastPlayerHand.map((c) => ({ ...c }));
            snapshot.playerHandStale = true;
          }
          if (chosenLegal) {
            const cId = chosenLegal.sourceId || (chosenLegal.type !== 'END_TURN' ? chosenLegal.targetId : null);
            snapshot.action = { side, type: action.type, cardId: cId || null, text: action.text, legalIndex: idx };
          }
          state.snapshot = snapshot;
        }

        // 候选概率（sidecar top 的 actionIndex 相对规范动作下标；映射回原始合法动作下标）
        const topSeen = new Set();
        const top = (resp?.top || [])
          .filter((t) => {
            const ci = Number(t.actionIndex);
            return Number.isInteger(ci) && ci >= 0 && ci < canonicalCount && !topSeen.has(ci);
          })
          .map((t) => {
            const ci = Number(t.actionIndex);
            topSeen.add(ci);
            const oi = origIndices[ci] ?? 0;
            const a = shortAction(legal[oi], oi, { mulligan });
            return { index: oi, canonicalIndex: ci, text: a.text, type: a.type, prob: Number(t.prob) || 0 };
          })
          .sort((a, b) => b.prob - a.prob)
          .slice(0, 5);
        const value = Number.isFinite(resp?.value) ? resp.value : null;

        const decision = {
          side, actor: side === 'player' ? '蓝方 AI' : '红方 AI',
          turn: req.turn ?? null, step: req.step ?? null,
          action, chosenIndex: idx, legalCount: legal.length, canonicalCount, rawLegalCount: legal.length,
          top, value, elapsedMs, bridgeError,
          weightsVersion: 'v78-full-best',
          card: action.cardId ? resolveCard(action.cardId, {}) : null,
          ts: nowIso(),
        };
        // 起手调度只用于内部选址，不推送到观战端、不占正常炉石节奏。
        if (!mulligan) {
          state.decision = decision;
          decisionCount++;
          const logLine = pushLog(side, action.text, req.turn);
          const meta = { gameIndex, seed: state.meta.seed, playerDeck: state.meta.playerDeck, enemyDeck: state.meta.enemyDeck };

          pushEvent('snapshot', { snapshot, meta });
          pushEvent('decision', { decision, logLine, meta });
          state.updatedAt = nowIso();
        }

        // 回传 SoloStone：只需要 index；decision 一并写入便于 obs-out/日志兼容。
        const asciiJson = JSON.stringify({
          index: idx,
          decision: {
            chosen: { action: action.type, name: action.text, cardId: action.cardId || null, target: action.targetName || null },
            candidates: top.map((t) => ({ name: t.text, prob: t.prob })),
            winrate: value, width: legal.length, depth: 1, rollouts: 1, elapsedMs,
            reason: 'V78 策略头 argmax（SoloStone 公开观测）', weightsVersion: 'v78-full-best',
          },
        }).replace(/[^\x20-\x7E]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
        try { child.stdin.write(asciiJson + '\n'); } catch { /* 进程已退出 */ }

        if (!mulligan && !skipRequested && !paused) {
          const actionType = String(action.type || '').toUpperCase();
          let waitMs = state.control.stepMs;
          if (actionType === 'PLAY_CARD' || actionType === 'MINION_ATTACK' || actionType === 'HERO_ATTACK') waitMs = state.control.stepMs + 300;
          else if (actionType === 'HERO_POWER') waitMs = state.control.stepMs + 150;
          else if (actionType === 'END_TURN') waitMs = Math.max(1000, state.control.stepMs - 300);
          await pace(waitMs / Math.max(0.25, speed));
        }
      }).catch((err) => console.error('[watch] oracle step error:', err.message));
    }
  });

  await done;
  await chain.catch(() => {});
  try { child.stdin.end(); } catch { /* ignore */ }
  if (currentChild === child) currentChild = null;

  if (skipRequested) {
    skipRequested = false;
    state.phase = 'intermission';
    state.meta = { ...state.meta, aborted: true, endedAt: nowIso() };
    broadcastStatus();
    return { aborted: true };
  }

  const { winner, summary } = parseWinner(stderrBuf);
  const decided = winner === 'player' || winner === 'enemy';
  if (decided) state.scores[winner]++;
  else if (winner === 'draw') state.scores.draw++;

  const gameResult = {
    id: currentReplayId, gameIndex, seed: state.meta.seed,
    winner, playerDeck: state.meta.playerDeck, enemyDeck: state.meta.enemyDeck,
    playerDeckLabel: deckLabel(state.meta.playerDeck), enemyDeckLabel: deckLabel(state.meta.enemyDeck),
    decisions: decisionCount, turns: state.snapshot?.turn ?? null,
    endedAt: nowIso(), scores: { ...state.scores },
    summary: summary || null,
  };
  state.lastGame = gameResult;
  state.recentGames.push(gameResult);
  if (state.recentGames.length > 40) state.recentGames.shift();
  state.phase = 'intermission';
  broadcastStatus();
  pushEvent('gameend', { game: gameResult, scores: state.scores, summary });
  try {
    const file = path.join(REPLAY_DIR, `${currentReplayId}.jsonl`);
    fs.writeFileSync(file, currentReplay.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  } catch (err) { console.error('[watch] save replay failed:', err.message); }
  return { aborted: false, gameResult };
}

async function mainLoop() {
  state.phase = 'loading';
  broadcastStatus();
  console.log('[watch] starting sidecar and waiting ready...');
  startSidecar();
  await sidecarReady;
  const seedBase = Number(process.env.KAMIDAI_WATCH_SEED || 880001);
  let gi = 0;
  while (!serverClosing) {
    gi++;
    try {
      const r = await runGame(gi);
      if (r.aborted) { await sleep(350); continue; }
    } catch (err) {
      console.error('[watch] game loop error:', err?.stack || err);
      state.phase = 'error';
      broadcastStatus();
      pushEvent('error', { message: String(err?.message || err) }, { replay: false });
      await sleep(2500);
    }
    // 局间展示：等 5.2s，可被跳过提前结束
    const waitUntil = Date.now() + 5200;
    while (!serverClosing && Date.now() < waitUntil && !skipRequested) await sleep(100);
    if (skipRequested) skipRequested = false;
  }
}

// ---------- HTTP / SSE ----------
function sendJson(res, obj, code = 200) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
  res.end(body);
}
function safeJoin(base, rel) {
  const p = path.normalize(path.join(base, rel));
  if (!p.startsWith(path.normalize(base))) return null;
  return p;
}
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};
function serveFile(res, file, cache = 'no-store') {
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('not found'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': cache, 'Access-Control-Allow-Origin': '*',
    });
    res.end(data);
  });
}
const PLACEHOLDER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3a2e57"/><stop offset="1" stop-color="#181325"/></linearGradient></defs><rect width="256" height="256" rx="24" fill="url(#g)"/><circle cx="128" cy="112" r="44" fill="#e8b64c" opacity=".22"/><text x="128" y="205" font-size="26" text-anchor="middle" fill="#9c93b5" font-family="sans-serif">KAMIDAI</text></svg>`;

function handleRequest(req, res) {
  const u = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  const p = decodeURIComponent(u.pathname);

  if (p === '/healthz') return sendJson(res, { ok: true, phase: state.phase, sidecar: state.sidecar, control: state.control, gameIndex: state.gameIndex });

  if (p === '/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive', 'X-Accel-Buffering': 'no', 'Access-Control-Allow-Origin': '*',
    });
    res.write('retry: 1500\n\n');
    SSE_CLIENTS.add(res);
    const init = {
      type: 'init', ts: nowIso(),
      status: statusPayload(), snapshot: state.snapshot, decision: state.decision,
      log: state.log, lastGame: state.lastGame,
    };
    try { res.write(`data: ${JSON.stringify(init)}\n\n`); } catch { /* ignore */ }
    const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* ignore */ } }, 15000);
    req.on('close', () => { clearInterval(ping); SSE_CLIENTS.delete(res); });
    return;
  }

  if (p.startsWith('/api/')) {
    if (p === '/api/status') return sendJson(res, { ...statusPayload(), snapshot: state.snapshot, decision: state.decision, log: state.log });
    if (p === '/api/weights') return sendJson(res, weightInfo());
    if (p === '/api/control') {
      const action = u.searchParams.get('action') || '';
      if (action === 'pause') paused = true;
      else if (action === 'resume') paused = false;
      else if (action === 'toggle') paused = !paused;
      else if (action === 'speed') {
        const v = Number(u.searchParams.get('value'));
        if (Number.isFinite(v) && v >= 0.25 && v <= 8) speed = v;
      } else if (action === 'skip') {
        skipCurrentGame();
      }
      state.control = { paused, speed, stepMs: 1500 };
      broadcastStatus();
      return sendJson(res, { ok: true, control: state.control, scores: state.scores });
    }
    if (p === '/api/replays') {
      let files = [];
      try { files = fs.readdirSync(REPLAY_DIR).filter((f) => f.endsWith('.jsonl')); } catch { files = []; }
      const items = files.map((f) => {
        const st = fs.statSync(path.join(REPLAY_DIR, f));
        return { id: f.replace(/\.jsonl$/, ''), size: st.size, mtime: st.mtime.toISOString() };
      }).sort((a, b) => b.mtime.localeCompare(a.mtime)).slice(0, 30);
      return sendJson(res, { items });
    }
    const mReplay = /^\/api\/replay\/([A-Za-z0-9._-]+)$/.exec(p);
    if (mReplay) {
      const file = path.join(REPLAY_DIR, `${mReplay[1]}.jsonl`);
      if (!fs.existsSync(file)) return sendJson(res, { error: 'not found' }, 404);
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
      return sendJson(res, { id: mReplay[1], events: lines });
    }
    return sendJson(res, { error: 'unknown api' }, 404);
  }

  // 静态前端
  if (p === '/' || p === '/index.html') return serveFile(res, path.join(WATCH_DIR, 'index.html'));
  if (p === '/watch.css') return serveFile(res, path.join(WATCH_DIR, 'watch.css'));
  if (p === '/watch.js') return serveFile(res, path.join(WATCH_DIR, 'watch.js'));
  const staticFile = safeJoin(WATCH_DIR, p.replace(/^\/+/, ''));
  if (staticFile && fs.existsSync(staticFile) && fs.statSync(staticFile).isFile()) return serveFile(res, staticFile);

  // 卡面 / 英雄图（只读主仓库 public/v5）
  if (p.startsWith('/v5/')) {
    const rel = p.slice('/v5/'.length);
    const base = path.join(MAIN_ROOT, 'public', 'v5');
    const direct = safeJoin(base, rel);
    if (direct && fs.existsSync(direct) && fs.statSync(direct).isFile()) return serveFile(res, direct, 'public, max-age=86400');
    // cardart-hd 缺失回退 cardart
    if (rel.startsWith('cardart-hd/')) {
      const fb = safeJoin(path.join(base, 'cardart'), rel.slice('cardart-hd/'.length));
      if (fb && fs.existsSync(fb) && fs.statSync(fb).isFile()) return serveFile(res, fb, 'public, max-age=86400');
    }
    if (rel.startsWith('cardart-hd/') || rel.startsWith('cardart/')) {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=3600' });
      return res.end(PLACEHOLDER_SVG);
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('not found');
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('not found');
}

let serverClosing = false;
const server = http.createServer(handleRequest);

server.listen(PORT, HOST, () => {
  console.log(`[watch] KAMIDAI SoloStone 观战台 http://${HOST}:${PORT}/`);
  console.log(`[watch] weights=${WEIGHTS}`);
  console.log(`[watch] runtime=${RUNTIME_DIR}`);
  mainLoop().catch((err) => { console.error('[watch] mainLoop crashed:', err); });
});

function shutdown() {
  serverClosing = true;
  try { currentChild?.kill(); } catch { /* ignore */ }
  try { sidecar?.kill(); } catch { /* ignore */ }
  try { server.close(); } catch { /* ignore */ }
  setTimeout(() => process.exit(0), 300);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);