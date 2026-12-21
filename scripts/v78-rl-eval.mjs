// KAMIDAI v7.8 · RL 后同口径复评（确定性 argmax，不采样）
//
// 用指定 V77Net 权重（源 best 或 PPO candidate）经 rl_sidecar 在 SoloStone 打完整对局，
// 对 score/greedy/uct-strong 出 Wilson 95% + 配对 bootstrap 95% CI；与基线 96 局口径直比。
// 只传公开观测；对手手牌仅张数；不读取 truth。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import * as C from './v75-common.mjs';
import { createBattle, applyAction, enumerateActions } from '../src/v5/engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = C.ROOT;

function parseArgs(a) {
  const o = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith('--')) {
      const v = a[i + 1];
      o[a[i].slice(2)] = v === undefined || v.startsWith('--') ? true : (isNaN(Number(v)) ? v : Number(v));
      if (v !== undefined && !v.startsWith('--')) i++;
    }
  }
  return o;
}
const ARGS = parseArgs(process.argv);
const PY = process.env.KAMIDAI_PYTHON || path.join(ROOT, '.tmp', 'torch-cuda-venv', 'Scripts', 'python.exe');
const V77_DIR = path.join(ROOT, 'training', 'v77');
const V78_DIR = path.join(ROOT, 'training', 'v78-ppo');
const SIDECAR = path.join(V78_DIR, 'rl_sidecar.py');
const SEED_BASE = Number(ARGS['seed-base'] || 782201);
const GAMES_PER_DECK = Number(ARGS['games-per-deck'] || 3);
const SIDE_CAR_TIMEOUT = Number(ARGS['sidecar-timeout'] || 30) * 1000;
const DEVICE = ARGS.device || 'cuda';
const WORKERS = Math.max(1, Math.min(Number(ARGS.workers || 4), 8));
const OPPONENTS = String(ARGS.opponents || 'score,greedy,uct-strong').split(',').map((s) => s.trim()).filter(Boolean);
const DECK_CAP = Number(ARGS.decks || 16);
const TAG = ARGS.tag || 'candidate';

function resolveWeights() {
  if (ARGS.weights && fs.existsSync(ARGS.weights)) return { file: ARGS.weights, tag: TAG };
  const cand = path.join(V78_DIR, 'candidate-rl', 'candidate.pt');
  if (fs.existsSync(cand)) return { file: cand, tag: TAG };
  const best = path.join(V77_DIR, 'weights-v78-full-best.pt');
  return { file: best, tag: 'v78-full-best' };
}

function normId(cid) { if (!cid) return null; return cid.startsWith('hs_') ? cid.slice(3).toUpperCase() : cid; }
function normType(t) { return t ? t.toUpperCase() : 'OTHER'; }
function refCardId(state, ref, side) {
  if (!ref) return null;
  if (ref.type === 'hero') return 'HERO';
  const u = state.players[ref.side || side].board.find((x) => x.uid === ref.uid);
  return u ? normId(u.cardId) : null;
}
function boardObs(s) {
  return (s.board || []).map((u) => ({
    id: normId(u.cardId), atk: u.atk || 0, hp: u.hp || 0, frozen: !!u.frozen,
    taunt: !!(u.kw && u.kw.taunt), charge: !!(u.kw && u.kw.charge), rush: !!(u.kw && u.kw.rush),
    divineShield: !!(u.kw && u.kw.divineShield), lifesteal: !!(u.kw && u.kw.lifesteal),
    windfury: !!(u.kw && u.kw.windfury), stealth: !!(u.kw && u.kw.stealth),
  }));
}
function actionToObs(state, side, act) {
  const p = state.players[side];
  const t = String(act.type || '');
  if (t === 'end') return { type: 'END_TURN', sourceId: null, targetId: null };
  if (t === 'heroPower') return { type: 'HERO_POWER', sourceId: null, targetId: refCardId(state, act.target, side) };
  if (t === 'attack') {
    const h = act.attacker && act.attacker.type === 'hero';
    return { type: h ? 'HERO_ATTACK' : 'MINION_ATTACK', sourceId: h ? null : refCardId(state, act.attacker, side), targetId: refCardId(state, act.target, side) };
  }
  if (t === 'location') return { type: 'CHOOSE', sourceId: p.location ? normId(p.location.cardId) : null, targetId: refCardId(state, act.target, side) };
  if (t === 'trade') return { type: 'TRADE_CARD', sourceId: p.hand[act.handIndex] ? normId(p.hand[act.handIndex].cardId) : null, targetId: null };
  const c = p.hand[act.handIndex];
  return { type: 'PLAY_CARD', sourceId: c ? normId(c.cardId) : null, targetId: refCardId(state, act.target, side) };
}
function buildObs(state, side) {
  const me = state.players[side];
  const foe = state.players[side === 'player' ? 'enemy' : 'player'];
  const hand = (me.hand || []).map((c) => ({ id: normId(c.cardId), cost: c.cost || 0, type: normType(c.type), atk: c.atk || 0, health: c.hp || 0 }));
  return {
    self: {
      heroClass: me.heroId, hp: me.hp, armor: me.armor || 0, mana: me.mana || 0, baseMana: me.maxMana || 0,
      fatigue: me.fatigue || 0, handCount: me.hand.length, deckCount: me.deck.length,
      secretCount: (me.secrets || []).length, secretsFired: me.secretsFired || 0,
      wAtk: me.weapon ? me.weapon.atk || 0 : 0, wDur: me.weapon ? me.weapon.dur || 0 : 0,
      board: boardObs(me), hand, played: (me.cardsPlayed || []).map(normId).slice(-24),
    },
    opponent: {
      heroClass: foe.heroId, hp: foe.hp, armor: foe.armor || 0, mana: foe.mana || 0, baseMana: foe.maxMana || 0,
      handCount: foe.hand.length, deckCount: foe.deck.length, secretCount: (foe.secrets || []).length,
      secretsFired: foe.secretsFired || 0, wAtk: foe.weapon ? foe.weapon.atk || 0 : 0, wDur: foe.weapon ? foe.weapon.dur || 0 : 0,
      board: boardObs(foe),
    },
  };
}

class SidecarClient {
  constructor(weights) {
    this.seq = 0; this.pending = new Map(); this.decisionMs = []; this.bridgeErrors = 0;
    this.ready = new Promise((res, rej) => { this._res = res; this._rej = rej; });
    this.proc = spawn(PY, [SIDECAR, '--weights', weights.file, '--tag', weights.tag, '--device', DEVICE, '--vram-frac', '0.25'], {
      stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, TEMP: path.join(ROOT, '.tmp'), TMP: path.join(ROOT, '.tmp') },
    });
    let buf = '';
    this.proc.stdout.on('data', (ch) => {
      buf += ch.toString(); let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim(); buf = buf.slice(idx + 1);
        if (!line) continue;
        let msg; try { msg = JSON.parse(line); } catch { continue; }
        if (msg.ready) { this._res(msg); continue; }
        const p = this.pending.get(msg.id); if (p) { this.pending.delete(msg.id); p.resolve(msg); }
      }
    });
    this.proc.stderr.on('data', (d) => { const s = d.toString(); if (s.trim()) process.stderr.write(`[eval-sidecar] ${s}`); });
    this.proc.on('exit', (code) => { for (const p of this.pending.values()) p.reject(new Error(`sidecar 退出 ${code}`)); this.pending.clear(); });
  }
  decide(req) {
    const id = `e${++this.seq}`; const t0 = Date.now();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('超时')); }, SIDE_CAR_TIMEOUT);
      this.pending.set(id, {
        resolve: (m) => { clearTimeout(timer); this.decisionMs.push(Date.now() - t0); resolve(m); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.proc.stdin.write(JSON.stringify({ id, ...req, sample: false }) + '\n');
    });
  }
  stop() { try { this.proc.stdin.end(); } catch { /* noop */ } }
}

function outcome(winner, side) { return winner === 'draw' ? 0.5 : winner === side ? 1 : 0; }

async function playOne(deckA, deckB, opp, seed, netSide, client) {
  let st;
  try { st = createBattle({ heroId: deckA.heroId, enemyHeroId: deckB.heroId, playerDeck: deckA.cards, enemyDeck: deckB.cards, seed }); }
  catch (e) { return { winner: 'draw', failure: String((e && e.message) || e), decisions: 0, bridgeErrors: 0 }; }
  const rng = C.mkRng(seed * 5 + 3);
  const oppPolicy = C.getPolicy(opp, {});
  let steps = 0, outer = 0, decisions = 0, bridgeErrors = 0;
  try {
    while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
      const now = st.active, t0 = st.turn; let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
        const netThis = now === netSide; let act;
        if (netThis) {
          const obs = buildObs(st, now);
          const acts = enumerateActions(st, now, { positions: false });
          const obsActs = acts.map((a) => actionToObs(st, now, a));
          const req = { turn: st.turn, side: now, ourClass: st.players[now].heroId,
            oppClass: st.players[now === 'player' ? 'enemy' : 'player'].heroId, self: obs.self, foe: obs.opponent, actions: obsActs };
          let resp;
          try { resp = await client.decide(req); if (resp.error || resp.actionIndex == null) throw new Error(resp.error || 'no idx'); }
          catch (e) { bridgeErrors++; resp = { actionIndex: 0, error: String((e && e.message) || e) }; }
          act = acts[Math.min(resp.actionIndex, acts.length - 1)];
        } else act = oppPolicy(st, now, rng);
        decisions++;
        try { applyAction(st, now, act, []); }
        catch { try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; } break; }
        steps++; if (act.type === 'end') break;
      }
      if (!st.winner && st.active === now && st.turn === t0) {
        try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; break; }
      }
      if (st.active === now && st.turn === t0 && !st.winner) break;
    }
  } catch (e) { return { winner: st.winner || 'draw', failure: String((e && e.message) || e), decisions, bridgeErrors }; }
  return { winner: st.winner || 'draw', failure: null, decisions, bridgeErrors, outcome: outcome(st.winner, netSide) };
}

let client;
async function main() {
  const weights = resolveWeights();
  const pool = C.loadDeckPoolSync();
  const decks = C.selectEvalDecks(pool.decks, { minDecks: 57 }).decks.slice(0, DECK_CAP);
  client = new SidecarClient(weights);
  const ready = await client.ready;
  console.log(`[v78-eval] sidecar ready: ${ready.weights} (${ready.device})`);

  const perOpp = {}; const t0 = Date.now();
  for (const opp of OPPONENTS) {
    const w = { n: 0, score: 0, losses: 0, draws: 0, failures: 0, decisions: 0, bridgeErrors: 0 };
    const sNet = [], sOpp = [];
    let next = 0; const N = decks.length;
    async function worker() {
      while (next < N) {
        const di = next++;
        const dA = decks[di], dB = decks[(di * 7 + 5) % N];
        for (let g = 0; g < GAMES_PER_DECK; g++) {
          const seed = SEED_BASE + di * 1000 + g;
          const g1 = await playOne(dA, dB, opp, seed, 'player', client);
          const g2 = await playOne(dB, dA, opp, seed, 'enemy', client);
          for (const [game, side] of [[g1, 'player'], [g2, 'enemy']]) {
            if (game.failure) { w.failures++; continue; }
            const s = game.outcome ?? outcome(game.winner, side);
            w.decisions += game.decisions || 0; w.bridgeErrors += game.bridgeErrors || 0;
            sNet.push(s); sOpp.push(1 - s); w.score += s;
            if (s === 1) w.n++; else if (s === 0) w.losses++; else w.draws++;
          }
        }
      }
    }
    await Promise.all(Array.from({ length: WORKERS }, worker));
    const valid = w.n + w.losses + w.draws;
    const wr = valid ? (w.n + w.draws * 0.5) / valid : 0;
    const wil = C.wilsonCI(w.n + w.draws * 0.5, valid);
    const boot = C.pairedBootstrap(sNet, sOpp, 2000, SEED_BASE + 77 + opp.length);
    const sign = C.signTest(sNet, sOpp);
    perOpp[opp] = { games: valid, wins: w.n, losses: w.losses, draws: w.draws, failures: w.failures,
      decisions: w.decisions, bridgeErrors: w.bridgeErrors, winrate: +wr.toFixed(4), wilson95: wil,
      pairedBootstrap95: { meanDelta: boot.meanDelta, ci95: boot.ci95, n: boot.n, B: boot.B }, signTest: sign };
    console.log(`[v78-eval] ${opp}: 局 ${valid} 胜 ${w.n} 负 ${w.losses} 平 ${w.draws} 失败 ${w.failures} 胜率 ${(wr * 100).toFixed(2)}% [${wil.lower}, ${wil.upper}]`);
  }

  const dec = client.decisionMs;
  const result = {
    schema: 'v78-rl-eval/1', generatedAt: new Date().toISOString(), tag: TAG,
    weights: { file: weights.file, tag: weights.tag },
    protocol: { device: DEVICE, sideSwap: 'g1 player / g2 enemy', seedBase: SEED_BASE, gamesPerDeck: GAMES_PER_DECK, decks: decks.length, deterministic: true },
    opponents: perOpp,
    timing: { wallSec: +((Date.now() - t0) / 1000).toFixed(1), decisions: dec.length,
      avgDecisionMs: dec.length ? +(dec.reduce((a, x) => a + x, 0) / dec.length).toFixed(2) : 0,
      maxDecisionMs: dec.length ? dec.reduce((m, x) => (x > m ? x : m), 0) : 0 },
  };
  const out = path.join(V78_DIR, `result-v78-rl-eval-${TAG}.json`);
  C.atomicWrite(out, result);
  console.log(`[v78-eval] 产物：${out}`);
  client.stop();
}
main().catch((e) => { console.error('[v78-eval] 错误:', e?.stack || e); try { client?.stop(); } catch { /* noop */ } process.exit(1); });
