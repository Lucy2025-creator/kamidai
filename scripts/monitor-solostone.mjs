#!/usr/bin/env node
// KAMIDAI 监控 · SoloStone 真实对局推流
// 拉起已构建的 HsSim（hidden 子命令，公开观测 obs 与 truth 分离）：
//   · 每局独立 seed（--seeds k..k），双方牌组从原版 11 职业白名单内随机抽取，杜绝重播同一局；
//   · policy=model/oracle：逐步把公开观测 + 合法动作经 stdin/stdout 交给我方模型打分，
//     引擎仍由 SoloStone 推进，回传真实候选评分/胜率/深度/宽度/推演数/耗时/理由；
//   · policy=greedy/random/first：使用 SoloStone 内置策略（仅作对照基线）。
// truth 不进入任何事件；默认无上帝视角。
//
// 用法：
//   node scripts/monitor-solostone.mjs [--port 5190] [--delay 80] [--games 0]
//         [--suite classic] [--policy model]
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import {
  resolveSsCardId, resolveCard, mapSsObsToSnapshot, MAIN_ROOT, ROOT, readWeightsMeta,
} from './monitor-common.mjs';
import { scoreRequest } from './monitor-model.mjs';
import { beliefFor } from '../src/v5/deck-intel.js';

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : def;
}

const cfg = {
  port: Number(arg('port', '5190')),
  delay: Number(arg('delay', '80')),
  games: Number(arg('games', '0')),
  suite: arg('suite', 'classic'),
  policy: arg('policy', 'model'),
};

// 仅炉石原版职业在 SoloStone classic 套件内可用的 fixture 牌组（不含任何自创职业）。
const CLASSIC_DECK_WHITELIST = [
  'mage', 'mage-frost', 'warrior', 'warrior-control', 'priest', 'priest-combo',
  'paladin', 'paladin-control',
];

const INGEST = `http://127.0.0.1:${cfg.port}/ingest`;
const SS_ROOT = path.join(MAIN_ROOT, 'third_party', 'SoloStone');
const WORKTMP = path.join(ROOT, '.tmp-ss-monitor');
fs.mkdirSync(WORKTMP, { recursive: true });

function resolveRuntime() {
  const dir = path.join(MAIN_ROOT, '.tmp', 'hssim', 'bin', 'Release', 'net10.0');
  const exe = process.env.KAMIDAI_HSSIM_EXE || path.join(dir, 'HsSim.exe');
  const dll = path.join(dir, 'HsSim.dll');
  const dotnet = process.env.KAMIDAI_DOTNET || path.join(MAIN_ROOT, '.tmp', 'dotnet-sdk', 'dotnet.exe');
  const useExe = fs.existsSync(exe);
  if (!useExe && !fs.existsSync(dll)) throw new Error('HsSim 未构建，请先构建 third_party/SoloStone/sim/HsSim');
  return { exe, dll, dotnet, useExe };
}

function runtimeEnv() {
  const sdk = path.join(MAIN_ROOT, '.tmp', 'dotnet-sdk');
  return {
    ...process.env,
    DOTNET_ROOT: fs.existsSync(sdk) ? sdk : (process.env.DOTNET_ROOT || ''),
    PATH: (fs.existsSync(sdk) ? sdk + ';' : '') + (process.env.PATH || ''),
    DOTNET_CLI_HOME: path.join(WORKTMP, 'home'),
    NUGET_PACKAGES: path.join(WORKTMP, 'nuget'),
    TEMP: path.join(WORKTMP, 't'),
    TMP: path.join(WORKTMP, 't'),
    APPDATA: path.join(WORKTMP, 'appdata'),
    LOCALAPPDATA: path.join(WORKTMP, 'appdata', 'Local'),
    DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    DOTNET_NOLOGO: '1',
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(ev) {
  try {
    const res = await fetch(INGEST, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(ev),
    });
    if (!res.ok) console.error(`[solostone] ingest ${res.status}`);
  } catch (err) {
    console.error(`[solostone] ingest 失败: ${err.message}`);
  }
}

function parseWinner(stderr) {
  if (!stderr) return null;
  const m = stderr.match(/hidden:\s*(\{.*\})/);
  if (!m) return null;
  let j;
  try { j = JSON.parse(m[1]); } catch { return null; }
  if (j.draw === 1) return 'draw';
  if (j.winner1 === 1) return 'player';
  if (j.winner2 === 1) return 'enemy';
  return null;
}

function parseGameId(gameId) {
  const m = /^([^-]+)-(.+)-vs-(.+)-s(\d+)-(.+)-hidden$/.exec(gameId || '');
  if (!m) return { playerDeck: null, enemyDeck: null, seed: null, policy: null };
  return { playerDeck: m[2], enemyDeck: m[3], seed: Number(m[4]), policy: m[5] };
}

let gameCounter = 0;
let decisionsTotal = 0;
let wins = { player: 0, enemy: 0, draw: 0 };
let seedOffset = Number(arg('seed-base', String((Date.now() >>> 4) % 100000)));

function beliefFromObs(obs, acting) {
  const opp = acting === 'enemy' ? (obs.self || {}) : (obs.opponent || {});
  const enemyPlayed = (opp.played || [])
    .map((x) => (typeof x === 'string' ? x : x.id))
    .filter(Boolean)
    .map((id) => resolveSsCardId(id) || id);
  return beliefFor((opp.heroClass || 'unknown').toLowerCase(), enemyPlayed);
}

function decisionEvent(gameId, meta, acting, decision, turn, step) {
  const chosen = decision?.chosen || null;
  const card = chosen?.cardId ? resolveCard(chosen.cardId, {}) : null;
  const bestText = chosen ? `${chosen.name || chosen.action}${chosen.target ? ` → ${chosen.target}` : ''}` : '结束回合 / 战术操作';
  return {
    kind: 'decision',
    gameId,
    source: 'solostone',
    acting,
    turn: turn ?? null,
    step: step ?? null,
    bestText,
    bestCard: card ? {
      cardId: card.cardId, name: card.name, cost: card.cost,
      atk: card.atk, hp: card.hp, kw: card.kw, text: card.text, art: card.art,
    } : null,
    candidates: (decision?.candidates || []).map((c) => ({
      text: c.name,
      cardId: c.cardId,
      target: c.target,
      action: c.action,
      stat: c.winrate,
      rollout: c.winrate,
      value: c.score,
      score: c.score,
      winrate: c.winrate,
      heuristic: c.heuristic,
      rollouts: c.rollouts,
      depth: decision?.depth ?? null,
      elapsedMs: decision?.elapsedMs ?? null,
    })),
    winrate: decision?.winrate ?? null,
    depth: decision?.depth ?? null,
    width: decision?.width ?? null,
    rollouts: decision?.rollouts ?? null,
    elapsedMs: decision?.elapsedMs ?? null,
    reason: decision?.reason || '',
    weightsVersion: decision?.weightsVersion || null,
    ...meta,
    ts: new Date().toISOString(),
  };
}

function finishGame(decisions, t0, winner, meta) {
  gameCounter++;
  decisionsTotal += decisions;
  const totalGames = gameCounter;
  const decided = wins.player + wins.enemy;
  const winrate = decided ? wins.player / decided : null;

  post({
    kind: 'metrics',
    source: 'solostone',
    metrics: {
      source: 'solostone',
      policy: cfg.policy,
      suite: cfg.suite,
      games: totalGames,
      decisions,
      decisionsPerSec: decisions / Math.max(1, (Date.now() - t0) / 1000),
      samples: decisionsTotal,
      iterations: totalGames,
      winrate,
      playerWins: wins.player,
      enemyWins: wins.enemy,
      winner,
      gameIndex: meta.gameIndex,
      seed: meta.seed,
      playerDeck: meta.playerDeck,
      enemyDeck: meta.enemyDeck,
      reward: null,
      loss: null,
      weights: readWeightsMeta(),
    },
    ts: new Date().toISOString(),
  });

  return { decisions, elapsed: Date.now() - t0, winner, meta };
}

async function runGameBaseline() {
  const rt = resolveRuntime();
  const gameId = `ss-${Date.now()}-${gameCounter}`;
  const obsFile = path.join(WORKTMP, `obs-${gameCounter}.jsonl`);
  const t0 = Date.now();
  const policy = cfg.policy;
  const seed = seedOffset + gameCounter;

  const base = [
    'hidden', '--suite', cfg.suite, '--games', '1', '--workers', '1',
    '--seeds', `${seed}..${seed}`,
    '--decks', CLASSIC_DECK_WHITELIST.join(','),
    '--policy', policy, '--obs-games', '1', '--obs-out', obsFile, '--light',
  ];
  const argv = rt.useExe ? [rt.exe, ...base] : [rt.dotnet, rt.dll, ...base];

  const res = spawnSync(argv[0], argv.slice(1), {
    cwd: SS_ROOT,
    env: runtimeEnv(),
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });

  if (res.status !== 0) {
    console.error(`[solostone] HsSim 退出码 ${res.status}`);
    console.error(res.stderr || res.stdout || '');
    return null;
  }

  const lines = fs.existsSync(obsFile)
    ? fs.readFileSync(obsFile, 'utf8').trim().split(/\r?\n/).filter(Boolean)
    : [];
  const records = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

  const first = records[0];
  const parsed = first ? parseGameId(first.gameId) : {};
  const meta = {
    gameIndex: gameCounter,
    seed: parsed.seed ?? seed,
    playerDeck: parsed.playerDeck,
    enemyDeck: parsed.enemyDeck,
    playerClass: first?.obs?.self?.heroClass || null,
    enemyClass: first?.obs?.opponent?.heroClass || null,
  };

  const prevPlayed = { player: new Set(), enemy: new Set() };
  let decisions = 0;

  for (const rec of records) {
    const obs = rec.obs || rec;
    const acting = rec.playerSide === 'opponent' || rec.playerSide === 'enemy' ? 'enemy' : 'player';
    const playing = acting === 'player' ? obs.self : obs.opponent;

    const playedIds = (playing.played || []).map((x) => (typeof x === 'string' ? x : x.id)).filter(Boolean);
    const newId = playedIds.find((id) => !prevPlayed[acting].has(id)) || null;
    playedIds.forEach((id) => prevPlayed[acting].add(id));

    const card = newId ? await resolveCard(newId, {}) : null;
    const snapshot = mapSsObsToSnapshot(rec, { godView: false });
    await post({ kind: 'snapshot', gameId, source: 'solostone', snapshot, ...meta, ts: new Date().toISOString() });
    decisions++;

    await post({
      kind: 'decision',
      gameId,
      source: 'solostone',
      acting,
      bestText: card ? `${card.name}（费用 ${card.cost}）` : '结束回合 / 战术操作',
      bestCard: card ? {
        cardId: card.cardId, name: card.name, cost: card.cost,
        atk: card.atk, hp: card.hp, kw: card.kw, text: card.text, art: card.art,
      } : null,
      candidates: [],
      depth: null, width: null, rollouts: null, elapsedMs: null,
      note: '内置基线策略未输出模型候选评分',
      ...meta,
      ts: new Date().toISOString(),
    });

    await post({ kind: 'intel', gameId, source: 'solostone', intel: beliefFromObs(obs, acting), ...meta, ts: new Date().toISOString() });
    await sleep(cfg.delay);
  }

  const winner = parseWinner(res.stderr);
  if (winner) wins[winner] = (wins[winner] || 0) + 1;
  await post({ kind: 'gameend', gameId, source: 'solostone', winner, decisions, elapsedMs: Date.now() - t0, ...meta, ts: new Date().toISOString() });
  return finishGame(decisions, t0, winner, meta);
}

async function runGameModel() {
  const rt = resolveRuntime();
  const gameId = `ss-${Date.now()}-${gameCounter}`;
  const t0 = Date.now();
  let decisions = 0;
  let stderrBuf = '';
  let firstParsed = false;
  let meta = { gameIndex: gameCounter, seed: seedOffset + gameCounter, playerDeck: null, enemyDeck: null, playerClass: null, enemyClass: null };
  const seed = seedOffset + gameCounter;

  const base = [
    'hidden', '--suite', cfg.suite, '--games', '1', '--workers', '1',
    '--seeds', `${seed}..${seed}`,
    '--decks', CLASSIC_DECK_WHITELIST.join(','),
    '--policy', 'oracle', '--light',
  ];
  const argv = rt.useExe ? [rt.exe, ...base] : [rt.dotnet, rt.dll, ...base];

  const child = spawn(argv[0], argv.slice(1), { cwd: SS_ROOT, env: runtimeEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
  let stdoutBuf = '';
  let chain = Promise.resolve();

  const done = new Promise((resolve) => {
    child.on('exit', (code) => {
      if (code !== 0) {
        console.error(`[solostone] oracle 进程退出码 ${code}`);
        if (stderrBuf) console.error(`[solostone] oracle stderr: ${stderrBuf.slice(-1200)}`);
      }
      resolve();
    });
    child.on('error', (err) => { console.error(`[solostone] oracle 进程错误: ${err.message}`); resolve(); });
  });

  child.stdout.on('data', (chunk) => {
    stdoutBuf += chunk.toString();
    const parts = stdoutBuf.split(/\r?\n/);
    stdoutBuf = parts.pop();
    for (const line of parts) {
      if (!line.trim()) continue;
      let req;
      try { req = JSON.parse(line); } catch { continue; }
      if (req.phase !== 'decision') continue;
      chain = chain.then(async () => {
        if (!firstParsed) {
          const parsed = parseGameId(req.gameId);
          meta = {
            gameIndex: gameCounter,
            seed: parsed.seed ?? seed,
            playerDeck: parsed.playerDeck,
            enemyDeck: parsed.enemyDeck,
            playerClass: req.obs?.self?.heroClass || null,
            enemyClass: req.obs?.opponent?.heroClass || null,
          };
          firstParsed = true;
        }

        const acting = req.side === 'opponent' || req.side === 'enemy' ? 'enemy' : 'player';
        let bridge;
        try {
          bridge = scoreRequest({ ...req, acting });
        } catch (err) {
          console.error(`[solostone] 模型打分失败，兜底首动作: ${err.message}`);
          bridge = { index: 0, decision: { chosen: null, candidates: [], winrate: null, depth: 1, width: (req.legal || []).length, rollouts: 0, elapsedMs: 1, reason: '模型异常兜底', weightsVersion: null } };
        }

        const snapshot = mapSsObsToSnapshot({ obs: req.obs, playerSide: acting, turn: req.turn, gameId: req.gameId }, { godView: false });
        await post({ kind: 'snapshot', gameId, source: 'solostone', snapshot, ...meta, turn: req.turn, ts: new Date().toISOString() });
        await post(decisionEvent(gameId, meta, acting, bridge.decision, req.turn, req.step));
        await post({ kind: 'intel', gameId, source: 'solostone', intel: beliefFromObs(req.obs, acting), ...meta, ts: new Date().toISOString() });
        decisions++;

        // 纯 ASCII JSON（非 ASCII 全部 \uXXXX），彻底规避后台重定向 stdio 时的控制台代码页差异。
        const asciiJson = JSON.stringify({ index: bridge.index, decision: bridge.decision })
          .replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
        try { child.stdin.write(asciiJson + '\n'); } catch { /* 进程已退出 */ }
        if (cfg.delay > 0) await sleep(cfg.delay);
      }).catch((err) => { console.error(`[solostone] 事件处理异常: ${err.message}`); });
    }
  });

  child.stderr.on('data', (chunk) => { stderrBuf += chunk.toString(); });

  await done;
  await chain.catch(() => {});
  try { child.stdin.end(); } catch { /* 忽略 */ }

  const winner = parseWinner(stderrBuf);
  if (winner) wins[winner] = (wins[winner] || 0) + 1;
  await post({ kind: 'gameend', gameId, source: 'solostone', winner, decisions, elapsedMs: Date.now() - t0, ...meta, ts: new Date().toISOString() });
  return finishGame(decisions, t0, winner, meta);
}

async function main() {
  console.log(`[solostone] 推流目标 ${INGEST} · suite=${cfg.suite} policy=${cfg.policy} delay=${cfg.delay}ms seedBase=${seedOffset}`);
  await post({
    kind: 'metrics',
    source: 'solostone',
    metrics: {
      source: 'solostone', policy: cfg.policy, suite: cfg.suite,
      games: 0, decisions: 0, samples: 0, iterations: 0, winrate: null,
      weights: readWeightsMeta(),
    },
    ts: new Date().toISOString(),
  });

  const isModel = cfg.policy === 'model' || cfg.policy === 'oracle';
  while (cfg.games === 0 || gameCounter < cfg.games) {
    const r = isModel ? await runGameModel() : await runGameBaseline();
    if (!r) break;
    console.log(`[solostone] 对局 #${r.meta.gameIndex} seed=${r.meta.seed} ${r.meta.playerDeck} vs ${r.meta.enemyDeck} → ${r.winner || '未知'}：决策 ${r.decisions} / ${(r.elapsed / 1000).toFixed(2)}s`);
  }
  console.log('[solostone] 推流结束');
}

main().catch((err) => { console.error(err); process.exit(1); });