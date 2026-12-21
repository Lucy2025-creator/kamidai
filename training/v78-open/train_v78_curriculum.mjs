// KAMIDAI v7.8 · 课程训练入口（把 curriculum-rl.json 接进 SoloStone 对局循环）
//
// 本脚本只做：课程采样 → 真实对局（自研 SoloStone 引擎 / 14M 侧车 CPU）→ 奖励塑形 →
// 落盘 episode 日志与 consumed-config 快照。**不做权重更新**；真实 PPO/更新仍在受保护的
// V77 训练进程内进行（见 consumed-config.json 的 integrationLayer）。
//
// 不修改 training/v77/train_v77.py、model_v77.py 等 V77 重建文件；本目录内脚本为 v78 新增。
//
// 用法：
//   node training/v78-open/train_v78_curriculum.mjs --episodes 24 --stage C-后期
//   node training/v78-open/train_v78_curriculum.mjs --episodes 6 --stage A-基础期 --device cpu

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as C from '../../scripts/v75-common.mjs';
import { createBattle, applyAction, enumerateActions } from '../../src/v5/engine.js';
import {
  loadCurriculum, CurriculumController, V78_DIR, EPISODE_LOG_PATH,
} from './curriculum_controller.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = C.ROOT;
const PY = process.env.KAMIDAI_PYTHON || path.join(ROOT, '.tmp', 'torch-cuda-venv', 'Scripts', 'python.exe');
const WEIGHTS = path.join(ROOT, 'training', 'v75', 'scaling', 'weights-14m-full-v3-best.pt');
const CKPT_DIR = path.join(V78_DIR, 'curve-checkpoints');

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

// ---------------------------------------------------------------- 观测翻译（对齐 v77 eval）

function normId(cid) {
  if (!cid) return null;
  return cid.startsWith('hs_') ? cid.slice(3).toUpperCase() : cid;
}

function refCardId(state, ref, side) {
  if (!ref) return null;
  if (ref.type === 'hero') return 'HERO';
  const u = state.players[ref.side || side].board.find((x) => x.uid === ref.uid);
  return u ? normId(u.cardId) : null;
}

function boardObs(sideState) {
  return (sideState.board || []).map((u) => ({
    id: normId(u.cardId), atk: u.atk || 0, hp: u.hp || 0,
    frozen: !!u.frozen,
    taunt: !!(u.kw && u.kw.taunt), charge: !!(u.kw && u.kw.charge), rush: !!(u.kw && u.kw.rush),
    divineShield: !!(u.kw && u.kw.divineShield), lifesteal: !!(u.kw && u.kw.lifesteal),
    windfury: !!(u.kw && u.kw.windfury), stealth: !!(u.kw && u.kw.stealth),
  }));
}

function actionToObs(state, side, act) {
  const p = state.players[side];
  const t = String(act.type || '');
  if (t === 'end') return { type: 'END_TURN', sourceId: null, targetId: null };
  if (t === 'heroPower') return { type: 'HERO_POWER', sourceId: 'HERO', targetId: refCardId(state, act.target, side) };
  if (t === 'attack') {
    const srcIsHero = act.attacker && act.attacker.type === 'hero';
    return {
      type: srcIsHero ? 'HERO_ATTACK' : 'MINION_ATTACK',
      sourceId: srcIsHero ? 'HERO' : refCardId(state, act.attacker, side),
      targetId: refCardId(state, act.target, side),
    };
  }
  if (t === 'location') return { type: 'CHOOSE', sourceId: p.location ? normId(p.location.cardId) : null, targetId: refCardId(state, act.target, side) };
  if (t === 'trade') return { type: 'TRADE_CARD', sourceId: p.hand[act.handIndex] ? normId(p.hand[act.handIndex].cardId) : null, targetId: null };
  const c = p.hand[act.handIndex];
  return { type: 'PLAY_CARD', sourceId: c ? normId(c.cardId) : null, targetId: refCardId(state, act.target, side) };
}

function buildObs(state, side) {
  const me = state.players[side];
  const foe = state.players[side === 'player' ? 'enemy' : 'player'];
  const hand = (me.hand || []).map((c) => ({ id: normId(c.cardId), cost: c.cost || 0, type: 'OTHER', atk: c.atk || 0, health: c.hp || 0 }));
  return {
    self: {
      hp: me.hp, armor: me.armor || 0, mana: me.mana || 0, baseMana: me.maxMana || 0,
      fatigue: me.fatigue || 0, handCount: me.hand.length, deckCount: me.deck.length,
      secretCount: (me.secrets || []).length,
      wAtk: me.weapon ? me.weapon.atk || 0 : 0, wDur: me.weapon ? me.weapon.dur || 0 : 0,
      board: boardObs(me), hand, played: (me.cardsPlayed || []).map(normId).slice(-24),
    },
    foe: {
      hp: foe.hp, armor: foe.armor || 0, mana: foe.mana || 0, baseMana: foe.maxMana || 0,
      handCount: foe.hand.length, deckCount: foe.deck.length, secretCount: (foe.secrets || []).length,
      wAtk: foe.weapon ? foe.weapon.atk || 0 : 0, wDur: foe.weapon ? foe.weapon.dur || 0 : 0,
      board: boardObs(foe),
    },
  };
}

// ---------------------------------------------------------------- 14M 侧车（CPU，避让 10M Reanalysis）

class SidecarClient {
  constructor(device) {
    this.seq = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => { this._resolve = resolve; this._reject = reject; });
    if (!fs.existsSync(WEIGHTS)) throw new Error(`权重不存在: ${WEIGHTS}`);
    this.proc = spawn(PY, [
      path.join(ROOT, 'training', 'v75', 'l1', 'net_sidecar.py'), '--weights', WEIGHTS,
      '--tag', '14m-v3best', '--device', device || 'cpu', '--vram-frac', '0.15',
    ], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, TEMP: path.join(ROOT, '.tmp'), TMP: path.join(ROOT, '.tmp') },
    });
    let buf = '';
    this.proc.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.ready) { this._resolve(msg); continue; }
        const p = this.pending.get(msg.id);
        if (p) { this.pending.delete(msg.id); p.resolve(msg); }
      }
    });
    this.proc.stderr.on('data', (d) => { const s = d.toString(); if (s.trim()) process.stderr.write(`[sidecar] ${s}`); });
    this.proc.on('exit', (code) => { for (const p of this.pending.values()) p.reject(new Error(`sidecar 退出 code=${code}`)); this.pending.clear(); });
  }

  decide(req) {
    const id = `d${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('sidecar 决策超时')); }, 30000);
      this.pending.set(id, {
        resolve: (msg) => { clearTimeout(timer); resolve(msg); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.proc.stdin.write(JSON.stringify({ id, ...req }) + '\n');
    });
  }

  stop() { try { this.proc.stdin.end(); } catch { /* noop */ } }
}

// ---------------------------------------------------------------- 对局（受测方 player，侧车；对手内建策略）

async function playOne(deckA, deckB, client, opponentPol, seed) {
  let st;
  try {
    st = createBattle({ heroId: deckA.heroId, enemyHeroId: deckB.heroId, playerDeck: deckA.cards, enemyDeck: deckB.cards, seed });
  } catch (e) {
    return { winner: 'draw', turns: 0, failure: String((e && e.message) || e), decisions: 0 };
  }
  const ra = C.mkRng(seed * 3 + 1);
  const rb = C.mkRng(seed * 5 + 3);
  let steps = 0, outer = 0, decisions = 0;
  try {
    while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
      const now = st.active, t0 = st.turn;
      let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
        let act;
        try {
          if (now === 'player') {
            const obs = buildObs(st, now);
            const acts = enumerateActions(st, now, { positions: false });
            const obsActs = acts.map((a) => actionToObs(st, now, a));
            const resp = await client.decide({
              turn: st.turn, side: now, ourClass: st.players[now].heroId,
              oppClass: st.players[now === 'player' ? 'enemy' : 'player'].heroId,
              ...obs, actions: obsActs,
            });
            if (resp.error || resp.actionIndex == null) throw new Error(resp.error || 'no actionIndex');
            act = acts[Math.min(resp.actionIndex, acts.length - 1)];
          } else {
            act = opponentPol(st, now, rb);
          }
        } catch { act = { type: 'end' }; }
        decisions++;
        try { applyAction(st, now, act, []); }
        catch {
          try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; }
          break;
        }
        steps++;
        if (act.type === 'end') break;
      }
      if (!st.winner && st.active === now && st.turn === t0) {
        try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; break; }
      }
      if (st.active === now && st.turn === t0 && !st.winner) break;
    }
  } catch (e) {
    return { winner: 'draw', turns: st?.turn || 0, failure: String((e && e.message) || e), decisions };
  }
  return { winner: st.winner || 'draw', turns: st.turn, failure: null, decisions };
}

// ---------------------------------------------------------------- 主流程

async function main() {
  const args = parseArgs(process.argv);
  const episodes = Number(args.episodes || 24);
  const stage = args.stage || 'C-后期';
  const seedBase = Number(args['seed-base'] || 771201);
  const device = args.device || 'cpu';
  const deckCap = Number(args.decks || 16);

  const pool = C.loadDeckPoolSync();
  const { decks } = C.selectEvalDecks(pool.decks, { minDecks: deckCap, perHero: 2 });

  const cfg = loadCurriculum();
  const ctrl = new CurriculumController(cfg, { stage, seed: seedBase });

  const client = new SidecarClient(device);
  const oppCache = {};
  const perOpp = {};

  for (let i = 0; i < episodes; i++) {
    const pick = ctrl.sampleOpponent();
    const deckA = decks[i % decks.length];
    const deckB = decks[(i + 7) % decks.length];
    let opponentPol;
    if (pick.opponent) {
      oppCache[pick.opponent] ||= C.getPolicy(pick.opponent, { mctsPlayouts: 16 });
      opponentPol = oppCache[pick.opponent];
    } else {
      // 自对弈：对手席位同样走侧车（同一 client，逐局独立决策）
      opponentPol = async (st, side, r) => {
        const obs = buildObs(st, side);
        const acts = enumerateActions(st, side, { positions: false });
        const obsActs = acts.map((a) => actionToObs(st, side, a));
        const resp = await client.decide({
          turn: st.turn, side, ourClass: st.players[side].heroId,
          oppClass: st.players[side === 'player' ? 'enemy' : 'player'].heroId,
          ...obs, actions: obsActs,
        });
        if (resp.error || resp.actionIndex == null) throw new Error(resp.error || 'no actionIndex');
        return acts[Math.min(resp.actionIndex, acts.length - 1)];
      };
    }
    const seed = seedBase + i;
    const res = await playOne(deckA, deckB, client, opponentPol, seed);
    const reward = ctrl.shapeReward(pick.opponent, res.winner, 'player');
    ctrl.logEpisode({
      ...pick, deckA: deckA.id, deckB: deckB.id, seed,
      outcome: reward.outcome, reward: reward.reward, base: reward.base, bonus: reward.bonus,
      decisions: res.decisions, turns: res.turns, failure: res.failure,
    });
    const key = pick.opponent || 'selfPlay';
    perOpp[key] = perOpp[key] || { n: 0, wins: 0, losses: 0, draws: 0, failures: 0 };
    perOpp[key].n += 1;
    if (res.failure) perOpp[key].failures += 1;
    if (reward.outcome === 'win') perOpp[key].wins += 1;
    else if (reward.outcome === 'loss') perOpp[key].losses += 1;
    else perOpp[key].draws += 1;
  }

  client.stop();
  ctrl.writeConsumedConfig();

  fs.mkdirSync(CKPT_DIR, { recursive: true });
  const ckpt = {
    schema: 'v78-curve-checkpoint/1',
    generatedAt: new Date().toISOString(),
    tag: args.tag || `train-${stage}`,
    stage,
    device,
    seedBase,
    episodes,
    note: '课程控制器接线检查点；本进程未做权重更新，胜负只反映当前权重在课程采样下的表现，不代表训练提升。',
    perOpponent: Object.fromEntries(Object.entries(perOpp).map(([k, v]) => [k, { ...v, ci: C.wilsonCI(v.wins, v.n) }])),
  };
  const ckptPath = path.join(CKPT_DIR, `${ckpt.tag}.json`);
  C.atomicWrite(ckptPath, ckpt);
  console.log(JSON.stringify({ ok: true, episodes, stage, perOpponent: ckpt.perOpponent, checkpoint: ckptPath, consumed: EPISODE_LOG_PATH }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
