#!/usr/bin/env node
// KAMIDAI 监控 · SoloStone 真实对局推流
// 拉起已构建的 HsSim（hidden 子命令，公开观测 obs 与 truth 分离），逐决策读取 JSONL，
// 映射为面板事件 POST 到 /ingest。truth 不进入任何事件；默认无上帝视角。
//
// 用法：
//   node scripts/monitor-solostone.mjs [--port 5190] [--delay 80] [--games 0]
//         [--suite classic] [--policy greedy]
//   --games 0 表示持续循环跑对局；--delay 为两步之间节流毫秒数（肉眼观看）。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  resolveSsCardId, resolveCard, mapSsObsToSnapshot, MAIN_ROOT, ROOT, readWeightsMeta,
} from './monitor-common.mjs';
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
  policy: arg('policy', 'greedy'),
};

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

let gameCounter = 0;
let decisionsTotal = 0;
let wins = { player: 0, enemy: 0, draw: 0 };

async function runGame() {
  const rt = resolveRuntime();
  const gameId = `ss-${Date.now()}-${gameCounter}`;
  const obsFile = path.join(WORKTMP, `obs-${gameCounter}.jsonl`);
  const t0 = Date.now();

  const argv = rt.useExe
    ? [rt.exe, 'hidden', '--suite', cfg.suite, '--games', '1', '--workers', '1', '--policy', cfg.policy, '--obs-games', '1', '--obs-out', obsFile, '--light']
    : [rt.dotnet, rt.dll, 'hidden', '--suite', cfg.suite, '--games', '1', '--workers', '1', '--policy', cfg.policy, '--obs-games', '1', '--obs-out', obsFile, '--light'];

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

  const prevPlayed = { player: new Set(), enemy: new Set() };
  let decisions = 0;

  for (const rec of records) {
    const obs = rec.obs || rec;
    const acting = rec.playerSide === 'enemy' ? 'enemy' : 'player';
    const self = obs.self || {};
    const opp = obs.opponent || {};
    const playing = acting === 'player' ? self : opp;

    const playedIds = (playing.played || []).map((x) => (typeof x === 'string' ? x : x.id)).filter(Boolean);
    const newId = playedIds.find((id) => !prevPlayed[acting].has(id)) || null;
    playedIds.forEach((id) => prevPlayed[acting].add(id));

    const card = newId ? await resolveCard(newId, {}) : null;
    const snapshot = mapSsObsToSnapshot(rec, { godView: false });

    await post({ kind: 'snapshot', gameId, source: 'solostone', snapshot, ts: new Date().toISOString() });
    decisions++;

    const bestText = card ? `${card.name}（费用 ${card.cost}）` : '结束回合 / 战术操作';
    await post({
      kind: 'decision',
      gameId,
      source: 'solostone',
      acting,
      bestText,
      bestCard: card ? {
        cardId: card.cardId, name: card.name, cost: card.cost,
        atk: card.atk, hp: card.hp, kw: card.kw, text: card.text, art: card.art,
      } : null,
      candidates: [],
      depth: null,
      elapsedMs: null,
      note: 'SoloStone 内置策略未输出模型候选评分',
      ts: new Date().toISOString(),
    });

    // 对手后验：只用已公开打出的牌（公开信息推断）
    const enemyPlayed = (opp.played || [])
      .map((x) => (typeof x === 'string' ? x : x.id))
      .filter(Boolean)
      .map((id) => resolveSsCardId(id) || id);
    const belief = beliefFor((opp.heroClass || 'unknown').toLowerCase(), enemyPlayed);
    await post({ kind: 'intel', gameId, source: 'solostone', intel: belief, ts: new Date().toISOString() });

    await sleep(cfg.delay);
  }

  const winner = parseWinner(res.stderr);
  if (winner) wins[winner] = (wins[winner] || 0) + 1;
  await post({
    kind: 'gameend', gameId, source: 'solostone', winner,
    decisions, elapsedMs: Date.now() - t0, ts: new Date().toISOString(),
  });

  gameCounter++;
  decisionsTotal += decisions;
  const totalGames = gameCounter;
  const decided = wins.player + wins.enemy;
  const winrate = decided ? wins.player / decided : null;

  await post({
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
      reward: null,
      loss: null,
      weights: readWeightsMeta(),
    },
    ts: new Date().toISOString(),
  });

  return { decisions, elapsed: Date.now() - t0 };
}

async function main() {
  console.log(`[solostone] 推流目标 ${INGEST} · suite=${cfg.suite} policy=${cfg.policy} delay=${cfg.delay}ms`);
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

  while (cfg.games === 0 || gameCounter < cfg.games) {
    const r = await runGame();
    if (!r) break;
    console.log(`[solostone] 对局 #${gameCounter} 完成：决策 ${r.decisions} / ${(r.elapsed / 1000).toFixed(2)}s`);
  }
  console.log('[solostone] 推流结束');
}

main().catch((err) => { console.error(err); process.exit(1); });
