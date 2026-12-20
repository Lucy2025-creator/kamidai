// KAMIDAI v7.7 · JS 侧强教师小切片采集（lookahead / uct-strong）。
//
// 背景：HsSim 原生 exe 只暴露 greedy/score/mcts/oracle/v74sample/random/first；
//       lookahead / uct-strong 是 JS 侧强搜索（v73-search-strong），无法从 C# hidden 触发。
//       本脚本在 Node 无头 JS 引擎里跑强搜索对局，落盘与 native 采集相同的公开记录 schema。
//
// 合规：只记录 obs.self（含己方手牌）与 obs.opponent 公开场面；不写对手手牌/牌库/奥秘身份；
//       候选软标签（value/prior/mixed）留在 raw JSONL，编码口径与 v75 row_to_example 一致。
//
// 用法（低并发，单进程；强搜索较慢，仅做小切片演示）：
//   node scripts/v77-collect-js-teacher.mjs --games 20 --teachers lookahead,uct-strong --seed 9900000
//
// 产物：.tmp/v77-teacher-data/{lookahead,uct-strong}/obs-*.jsonl + games-*.jsonl

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle, applyAction, enumerateActions, cloneState } from '../src/v5/engine.js';
import * as strong from '../src/v5/v73-search-strong.js';
import { loadDeckPoolSync } from './v75-common.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : (isNaN(Number(v)) ? v : Number(v));
}

const GAMES = Number(arg('games', 20));
const SEED = Number(arg('seed', 9900000));
const TEACHERS = String(arg('teachers', 'lookahead,uct-strong')).split(',').map((s) => s.trim()).filter(Boolean);
const OUT = path.join(ROOT, '.tmp', 'v77-teacher-data');

const PRESET = {
  lookahead: strong.STRONG_PRESETS.strong,
  'uct-strong': strong.STRONG_PRESETS.deep,
};

// 引擎动作类型 → v75 规范动作类型（vocab ACTION_TYPES 顺序）
const TYPE_MAP = {
  end: 'END_TURN', heroPower: 'HERO_POWER', attack: 'MINION_ATTACK',
  play: 'PLAY_CARD', trade: 'TRADE_CARD', forge: 'OTHER', location: 'OTHER',
};

function refId(ref, side, p) {
  if (!ref) return null;
  if (ref.type === 'hero') return 'HERO_';
  const m = p.board.find((u) => u.uid === ref.uid);
  return m ? m.cardId : null;
}

function actionCanonical(act, state, side) {
  const p = state.players[side];
  let sourceId = null, targetId = null;
  if (act.type === 'play') {
    const c = p.hand[act.handIndex];
    sourceId = c ? c.cardId : null;
    targetId = refId(act.target, side, p);
  } else if (act.type === 'attack') {
    sourceId = refId(act.attacker, side, p);
    targetId = refId(act.target, side, p);
  } else if (act.type === 'heroPower') {
    sourceId = 'HERO_';
    targetId = refId(act.target, side, p);
  }
  return { type: TYPE_MAP[act.type] || 'OTHER', sourceId, targetId };
}

function boardPublic(u) {
  const kw = u.kw || {};
  return {
    id: u.cardId, atk: u.atk || 0, hp: u.hp || 0,
    flags: [!!u.frozen, !!kw.taunt, !!kw.charge, !!kw.rush, !!kw.divineShield,
            !!kw.lifesteal, !!kw.windfury, !!kw.stealth],
  };
}

function handPublic(c) {
  return { id: c.cardId, cost: c.cost || 0, type: c.type || 'MINION', atk: c.atk || 0, health: c.hp || 0 };
}

function sidePublic(state, side, isSelf) {
  const p = state.players[side];
  const w = p.weapon || {};
  const out = {
    hp: p.hp, armor: p.armor || 0, mana: p.mana, baseMana: p.maxMana || 0, fatigue: p.fatigue || 0,
    handCount: p.hand.length, deckCount: p.deck.length, secretCount: (p.secrets || []).length,
    weapon: { atk: w.atk || 0, durability: w.dur || 0 },
    board: p.board.map(boardPublic),
  };
  if (isSelf) { out.hand = p.hand.map(handPublic); out.played = []; }
  // 对手侧只留公开场面：不下发手牌/牌库/奥秘身份/已出牌数组。
  return out;
}

function playOne(deckA, deckB, teacher, seed) {
  const cfg = { ...(PRESET[teacher] || PRESET.lookahead) };
  const st = createBattle({ heroId: deckA.heroId, enemyHeroId: deckB.heroId, playerDeck: deckA.cards, enemyDeck: deckB.cards, seed });
  const ra = strong.mkRng ? strong.mkRng(seed * 3 + 1) : null;
  const records = [];
  let steps = 0, outer = 0, failure = null;
  try {
    while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
      const now = st.active, t0 = st.turn;
      let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
        let res;
        try { res = strong.strongSearch(st, now, { ...cfg, rng: ra }); } catch { res = { best: { type: 'end' }, candidates: [] }; }
        const best = res.best || { type: 'end' };
        const acts = enumerateActions(st, now, { positions: false });
        let actIdx = acts.findIndex((a) => a === best);
        if (actIdx < 0) actIdx = acts.findIndex((a) => JSON.stringify(a) === JSON.stringify(best));
        if (actIdx < 0) actIdx = 0;
        const legal = acts.map((a) => actionCanonical(a, st, now));
        const candidates = (res.candidates || []).map((c) => ({
          action: actionCanonical(c.action, st, now),
          score: c.mixed, value: c.value, prior: c.prior, terminal: c.terminal,
        }));
        records.push({
          gameId: `${teacher}-s${seed}`, decisionIndex: records.length, turn: st.turn,
          playerSide: now, actionIndex: actIdx, chosenAction: legal[actIdx], legalActions: legal,
          candidates, obs: { self: sidePublic(st, now, true), opponent: sidePublic(st, now === 'player' ? 'enemy' : 'player', false) },
        });
        try { applyAction(st, now, best, []); } catch { try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; } break; }
        steps++;
        if (best.type === 'end') break;
      }
      if (!st.winner && st.active === now && st.turn === t0) {
        try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; break; }
      }
      if (st.active === now && st.turn === t0 && !st.winner) break;
    }
  } catch (e) { failure = String((e && e.message) || e); }

  const winner = st.winner || 'draw';
  const game = {
    gameId: `${teacher}-s${seed}`, seed, winner, winnerSide: winner, turns: st.turn,
    actions: records.length, ourClass: deckA.heroId, oppClass: deckB.heroId, policy: teacher, obsCount: records.length,
  };
  return { game, records, failure };
}

const FORBIDDEN = new Set(['truth', 'opponentDeck', 'opponentHand', 'opponentDeckRemaining', 'opponentPlayed']);

function audit(records) {
  const hits = [];
  const scan = (node, p, inOpp) => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach((x, i) => scan(x, `${p}[${i}]`, inOpp)); return; }
    for (const [k, v] of Object.entries(node)) {
      if (FORBIDDEN.has(k)) hits.push(`${p}.${k}`);
      if (inOpp && ['hand', 'deck', 'secrets'].includes(k) && Array.isArray(v) && v.length > 0) hits.push(`${p}.${k}:hidden`);
      scan(v, `${p}.${k}`, inOpp && !['board', 'quests', 'locations', 'weapon', 'played'].includes(k));
    }
  };
  records.forEach((r, i) => scan(r, `record[${i}]`, false));
  return hits;
}

async function main() {
  const pool = loadDeckPoolSync().decks;
  fs.mkdirSync(OUT, { recursive: true });
  const summary = { generatedAt: new Date().toISOString(), teachers: {}, totalRecords: 0, leakage: { clean: true, hitCount: 0 } };
  for (const teacher of TEACHERS) {
    const dir = path.join(OUT, teacher);
    fs.mkdirSync(dir, { recursive: true });
    const obsLines = [], gameLines = [];
    let games = 0, fails = 0;
    for (let i = 0; i < GAMES; i++) {
      const seed = SEED + i;
      const A = pool[i % pool.length], B = pool[(i + 7) % pool.length];
      const r = playOne(A, B, teacher, seed);
      if (r.failure || r.records.length === 0) { fails++; continue; }
      games++;
      for (const rec of r.records) obsLines.push(JSON.stringify(rec));
      gameLines.push(JSON.stringify(r.game));
    }
    fs.writeFileSync(path.join(dir, `obs-js-0.jsonl`), obsLines.join('\n') + (obsLines.length ? '\n' : ''));
    fs.writeFileSync(path.join(dir, `games-js-0.jsonl`), gameLines.join('\n') + (gameLines.length ? '\n' : ''));
    const hits = audit(JSON.parse('[' + obsLines.join(',') + ']'));
    summary.teachers[teacher] = { games, fails, records: obsLines.length, leakage: { clean: hits.length === 0, hits: hits.slice(0, 50) } };
    summary.totalRecords += obsLines.length;
    console.log(`[v77-js] ${teacher} games=${games} fails=${fails} records=${obsLines.length} clean=${hits.length === 0}`);
  }
  summary.leakage.clean = Object.values(summary.teachers).every((t) => t.leakage.clean);
  summary.leakage.hitCount = Object.values(summary.teachers).reduce((s, t) => s + t.leakage.hits.length, 0);
  fs.writeFileSync(path.join(OUT, 'js-teacher-audit.json'), JSON.stringify(summary, null, 2));
  console.log(`[v77-js] DONE records=${summary.totalRecords} clean=${summary.leakage.clean}`);
}

main().catch((e) => { console.error('[v77-js] fatal', e); process.exit(1); });
