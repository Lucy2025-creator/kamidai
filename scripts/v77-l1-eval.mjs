// KAMIDAI v7.7 · L1 头对头评测编排（V77Net vs v6.5 锚点）
//
// 口径（对齐 v76-l1-eval.mjs / 任务 L1）：
//   · 固定 ≥57 套牌（复用 eval-set.json 69 套；--decks 可截取明确子集）
//   · 隐藏信息：网络侧只收己方手牌 + 公开场面；对手手牌仅张数
//   · 双向换边：每套牌双方各执一次（g1 网络先手 / g2 网络后手）
//   · 总有效对局 ≥1000 局；配对 bootstrap 95% CI；Wilson 95% CI；符号检验
//   · 门禁：胜率 ≥0.55 且 Wilson 下界 >0.50 判 pass
//
// 合规：不修改 src/、expert-weights.js、v74-fast-pipeline、training/v75/scaling、v75/net；
//       侧车只推理不训练；不 push。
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
const L1_DIR = path.join(V77_DIR, 'l1');
const SIDECAR = path.join(V77_DIR, 'l1_sidecar.py');
const SEED_BASE = Number(ARGS['seed-base'] || 771101);
const GAMES_PER_DECK = Number(ARGS['games-per-deck'] || 8);
const SIDE_CAR_TIMEOUT = Number(ARGS['sidecar-timeout'] || 30) * 1000;
const DEBUG = !!ARGS.debug;
const DEVICE = ARGS.device || 'auto';
const VRAM_FRAC = ARGS['vram-frac'] ? Number(ARGS['vram-frac']) : 0.22;
const debugLog = [];
// 可选：把每个网络决策的公开观测落盘到 jsonl（供 on-policy 分布漂移分析）。
const DUMP_OBS = ARGS['dump-obs'] || '';
const dumpWriter = DUMP_OBS ? fs.createWriteStream(DUMP_OBS, { flags: 'w' }) : null;

// ---------------------------------------------------------------- 权重选择

function resolveWeights() {
  if (ARGS.weights && fs.existsSync(ARGS.weights)) {
    return { file: ARGS.weights, tag: ARGS.tag || path.basename(ARGS.weights, '.pt'), source: '命令行 --weights 指定' };
  }
  const best = path.join(V77_DIR, 'weights-v77-full-best.pt');
  const latest = path.join(V77_DIR, 'weights-v77-full.pt');
  if (fs.existsSync(best)) return { file: best, tag: 'v77-full-best', source: 'V77 best 权重（验证分最优）' };
  if (fs.existsSync(latest)) return { file: latest, tag: 'v77-full-latest', source: 'V77 最近 checkpoint' };
  throw new Error('未找到 V77 权重（weights-v77-full-best.pt / weights-v77-full.pt）');
}

// ---------------------------------------------------------------- 状态 → 公开观测

function normId(cid) {
  if (!cid) return null;
  return cid.startsWith('hs_') ? cid.slice(3).toUpperCase() : cid;
}
function normType(t) { return t ? t.toUpperCase() : 'OTHER'; }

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
  // 英雄技能/英雄攻击的源在训练 raw 中 sourceId 缺省（PAD=0, SIDE_NONE）；桥接侧同样置 null，
  // 保持 train/serve 动作源指针一致（类型头 HERO_POWER/HERO_ATTACK 已区分英雄来源）。
  if (t === 'heroPower') return { type: 'HERO_POWER', sourceId: null, targetId: refCardId(state, act.target, side) };
  if (t === 'attack') {
    const srcIsHero = act.attacker && act.attacker.type === 'hero';
    return {
      type: srcIsHero ? 'HERO_ATTACK' : 'MINION_ATTACK',
      sourceId: srcIsHero ? null : refCardId(state, act.attacker, side),
      targetId: refCardId(state, act.target, side),
    };
  }
  if (t === 'location') {
    return { type: 'ACTIVATE_LOCATION', sourceId: p.location ? normId(p.location.cardId) : null, targetId: refCardId(state, act.target, side) };
  }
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
      heroClass: me.heroId,
      hp: me.hp, armor: me.armor || 0, mana: me.mana || 0, baseMana: me.maxMana || 0,
      fatigue: me.fatigue || 0, handCount: me.hand.length, deckCount: me.deck.length,
      secretCount: (me.secrets || []).length, secretsFired: me.secretsFired || 0,
      wAtk: me.weapon ? me.weapon.atk || 0 : 0, wDur: me.weapon ? me.weapon.dur || 0 : 0,
      board: boardObs(me), hand, played: (me.cardsPlayed || []).map(normId).slice(-24),
    },
    foe: {
      heroClass: foe.heroId,
      hp: foe.hp, armor: foe.armor || 0, mana: foe.mana || 0, baseMana: foe.maxMana || 0,
      handCount: foe.hand.length, deckCount: foe.deck.length, secretCount: (foe.secrets || []).length,
      secretsFired: foe.secretsFired || 0,
      wAtk: foe.weapon ? foe.weapon.atk || 0 : 0, wDur: foe.weapon ? foe.weapon.dur || 0 : 0,
      board: boardObs(foe),
    },
  };
}

// ---------------------------------------------------------------- 侧车进程

class SidecarClient {
  constructor(weights) {
    this.seq = 0;
    this.pending = new Map();
    this.decisionMs = [];
    this.ready = new Promise((resolve, reject) => {
      this._resolve = resolve; this._reject = reject;
    });
    this.proc = spawn(PY, [SIDECAR, '--weights', weights.file, '--tag', weights.tag, '--device', DEVICE, '--vram-frac', String(VRAM_FRAC)], {
      stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, TEMP: path.join(ROOT, '.tmp'), TMP: path.join(ROOT, '.tmp') },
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
    const t0 = Date.now();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('sidecar 决策超时')); }, SIDE_CAR_TIMEOUT);
      this.pending.set(id, {
        resolve: (msg) => { clearTimeout(timer); this.decisionMs.push(Date.now() - t0); resolve(msg); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.proc.stdin.write(JSON.stringify({ id, ...req }) + '\n');
    });
  }

  stop() { try { this.proc.stdin.end(); } catch { /* noop */ } }
}

// ---------------------------------------------------------------- 异步对局

async function playGameAsync(deckA, deckB, polNet, polAnchor, seed, netIsPlayer) {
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
        const netThisSide = (now === 'player') === netIsPlayer;
        let act;
        try {
          if (netThisSide) {
            const obs = buildObs(st, now);
            const acts = enumerateActions(st, now, { positions: false });
            const obsActs = acts.map((a) => actionToObs(st, now, a));
            const req = {
              turn: st.turn, side: now, ourClass: st.players[now].heroId,
              oppClass: st.players[now === 'player' ? 'enemy' : 'player'].heroId,
              ...obs, actions: obsActs,
            };
            if (dumpWriter) dumpWriter.write(JSON.stringify(req) + '\n');
            const resp = await client.decide(req);
            if (DEBUG) debugLog.push({ turn: st.turn, side: now, selfHp: obs.self.hp, foeHp: obs.foe.hp,
              hand: obs.self.hand.map((h) => h.id), board: obs.self.board.map((b) => `${b.id}:${b.atk}/${b.hp}`),
              nActs: obsActs.length, resp });
            if (resp.error || resp.actionIndex == null) throw new Error(resp.error || 'no actionIndex');
            act = acts[Math.min(resp.actionIndex, acts.length - 1)];
          } else {
            act = polAnchor(st, now, rb);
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
    return { winner: st.winner || 'draw', turns: st?.turn || 0, failure: String((e && e.message) || e), decisions };
  }
  return { winner: st.winner || 'draw', turns: st.turn, failure: null, decisions };
}

// ---------------------------------------------------------------- 主流程

let client;

async function main() {
  const weights = resolveWeights();
  fs.mkdirSync(L1_DIR, { recursive: true });

  const pool = C.loadDeckPoolSync();
  const sel = C.selectEvalDecks(pool.decks, { minDecks: 57 });
  let decks = sel.decks;
  const deckCap = Number(ARGS.decks || decks.length);
  const subsetIdx = Number(ARGS['subset-index'] || 0);
  const subsetSize = Number(ARGS['subset-size'] || 0);
  if (subsetSize > 0) decks = decks.slice(subsetIdx * subsetSize, subsetIdx * subsetSize + subsetSize);
  decks = decks.slice(0, deckCap);

  client = new SidecarClient(weights);
  const readyMsg = await client.ready;
  console.log(`[l1] sidecar ready: ${readyMsg.weights} (${readyMsg.device}, nDecks=${readyMsg.nDecks})`);

  const anchor = C.getPolicy('v65-anchor');
  const N = decks.length;
  const CONC = Math.max(1, Number(ARGS.workers || 4));

  let wins = 0, losses = 0, draws = 0, failures = 0, totalDecisions = 0;
  const scoresNet = [], scoresAnchor = [];
  const byDeck = [];
  const byHero = {};
  const sideSplit = { first: { n: 0, score: 0 }, second: { n: 0, score: 0 } };
  const t0 = Date.now();

  let nextDi = 0;
  async function worker() {
    while (nextDi < N) {
      const di = nextDi++;
      const deckA = decks[di];
      const deckB = decks[(di * 7 + 5) % N];
      const entry = { id: deckA.id, heroId: deckA.heroId, n: 0, score: 0, winrate: 0 };
      for (let g = 0; g < GAMES_PER_DECK; g++) {
        const seed = SEED_BASE + di * 1000 + g;
        const g1 = await playGameAsync(deckA, deckB, null, anchor, seed, true);
        const g2 = await playGameAsync(deckB, deckA, null, anchor, seed, false);
        for (const [game, netSide, sideKey] of [[g1, 'player', 'first'], [g2, 'enemy', 'second']]) {
          if (game.failure) { failures++; continue; }
          let s;
          if (game.winner === 'draw') { draws++; s = 0.5; }
          else if (game.winner === netSide) { wins++; s = 1; }
          else { losses++; s = 0; }
          entry.n++; entry.score += s;
          totalDecisions += game.decisions || 0;
          scoresNet.push(s); scoresAnchor.push(1 - s);
          sideSplit[sideKey].n++; sideSplit[sideKey].score += s;
          const h = (byHero[deckA.heroId] = byHero[deckA.heroId] || { n: 0, score: 0 });
          h.n++; h.score += s;
        }
      }
      entry.winrate = entry.n ? +(entry.score / entry.n).toFixed(4) : 0;
      byDeck.push(entry);
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));

  const valid = wins + losses + draws;
  const winrate = valid ? (wins + draws * 0.5) / valid : 0;
  const wilson = C.wilsonCI(wins + draws * 0.5, valid);
  const boot = C.pairedBootstrap(scoresNet, scoresAnchor, 2000, SEED_BASE + 77);
  const sign = C.signTest(scoresNet, scoresAnchor);
  for (const h of Object.values(byHero)) h.winrate = h.n ? +(h.score / h.n).toFixed(4) : 0;
  sideSplit.first.winrate = sideSplit.first.n ? +(sideSplit.first.score / sideSplit.first.n).toFixed(4) : 0;
  sideSplit.second.winrate = sideSplit.second.n ? +(sideSplit.second.score / sideSplit.second.n).toFixed(4) : 0;

  const passPoint = 0.55, passLower = 0.50;
  let decision, reason;
  if (winrate >= passPoint && wilson.lower > passLower) { decision = 'pass'; reason = `胜率 ${(winrate * 100).toFixed(2)}% ≥ ${passPoint} 且 Wilson 下界 ${wilson.lower} > ${passLower}`; }
  else if (winrate < passLower) { decision = 'reject'; reason = `胜率 ${(winrate * 100).toFixed(2)}% < ${passLower}`; }
  else { decision = 'hold'; reason = `CI 跨阈值：胜率 ${(winrate * 100).toFixed(2)}%，Wilson [${wilson.lower}, ${wilson.upper}]，样本不足或优势不显著`; }

  const decMs = client.decisionMs;
  const result = {
    schema: 'v77-l1-result/1',
    generatedAt: new Date().toISOString(),
    weights: { file: weights.file, tag: weights.tag, source: weights.source },
    protocol: {
      hiddenInfo: true, sideSwap: '每套牌 g1 网络先手 / g2 网络后手',
      seedBase: SEED_BASE, gamesPerDeck: GAMES_PER_DECK,
      opponents: { net: weights.tag, anchor: 'v65-anchor (expert.quickPolicyAction)' },
    },
    decks: { total: N, subsetIndex: subsetIdx, subsetSize: subsetSize, deckIds: decks.map((d) => d.id) },
    games: {
      valid, wins, losses, draws, failures, decisions: totalDecisions,
      netFirst: sideSplit.first.n, netSecond: sideSplit.second.n,
    },
    winrate: +winrate.toFixed(4),
    wilson95: wilson,
    pairedBootstrap95: { meanDelta: boot.meanDelta, ci95: boot.ci95, n: boot.n, B: boot.B },
    signTest: sign,
    sideSplit,
    byHero,
    byDeck,
    gate: { passPoint, passLower, decision, reason, thresholds: { targetWinrate: passPoint, wilsonLower: passLower } },
    timing: {
      wallSec: +((Date.now() - t0) / 1000).toFixed(1),
      concurrency: CONC,
      decisions: decMs.length,
      avgDecisionMs: decMs.length ? +(decMs.reduce((s, x) => s + x, 0) / decMs.length).toFixed(2) : 0,
      maxDecisionMs: decMs.length ? Math.max(...decMs) : 0,
      note: 'L1 对手为锚点启发式，未调用 mcts/强搜索；不存在 15 分钟搜索卡死路径。',
    },
    knownLimitations: [
      'V77 权重训练于 HsSim(SabberStone) hidden greedy 观测；本评测在 JS 引擎内对局，规则实现存在口径差，卡 ID/特征尽量对齐，残余分布差需在报告标注。',
      '对手手牌仅张数；网络未见对手手牌内容（隐藏信息合规）。',
    ],
  };

  const outFile = path.join(L1_DIR, `result-${weights.tag}.json`);
  C.atomicWrite(outFile, result);
  if (DEBUG) C.atomicWrite(path.join(L1_DIR, 'debug-decisions.jsonl'), debugLog);

  const curvePath = path.join(L1_DIR, 'curve.json');
  let curve = [];
  if (fs.existsSync(curvePath)) curve = C.loadJson(curvePath, []);
  curve.push({
    at: result.generatedAt, weights: weights.tag, valid, wins, losses, draws, failures,
    winrate: result.winrate, wilson95: wilson, pairedBootstrap95: result.pairedBootstrap95,
    gate: result.gate, avgDecisionMs: result.timing.avgDecisionMs,
  });
  C.atomicWrite(curvePath, curve);

  C.atomicWrite(path.join(L1_DIR, 'l1-summary.json'), {
    latest: { file: outFile, tag: weights.tag, winrate: result.winrate, valid, decision, wilson95: wilson,
      pairedBootstrap95: result.pairedBootstrap95, signTest: sign },
    updatedAt: result.generatedAt,
  });

  client.stop();
  console.log(`[l1] 有效对局 ${valid}（胜 ${wins} / 负 ${losses} / 平 ${draws} / 失败 ${failures}）胜率 ${(winrate * 100).toFixed(2)}%`);
  console.log(`[l1] Wilson [${wilson.lower}, ${wilson.upper}] 配对 Δ ${boot.meanDelta} [${boot.ci95[0]}, ${boot.ci95[1]}] 门禁=${decision}`);
  console.log(`[l1] 产物：${outFile}`);
}

main().catch((e) => { console.error('[l1] 错误:', e?.stack || e); try { client?.stop(); } catch { /* noop */ } process.exit(1); });
