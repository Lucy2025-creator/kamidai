// KAMIDAI v7.8 · V77Net(11.1M) 接管 SoloStone 在线对局评测（侧车协议）
//
// 路径（任务第⑥项 PPO 换道）：复用 v77 `l1_sidecar.py`（只读共享）作为常驻策略服务，
// 本编排器在 JS 引擎内逐决策把公开观测 + 合法动作列表经 stdin 发给侧车，取回 actionIndex，
// 走完整对局（非单步 sanity），对 score/greedy/uct-strong 出 Wilson 95% + 配对 bootstrap 95% CI。
//
// 隐藏信息合规：只传己方手牌 + 公开场面；对手侧仅张数/明面场面，不传对手手牌内容；
// 不读取任何 truth。轨迹落盘为 v78 可训练格式（供 finetune_check.py 重编码进 V77Net）。
//
// 只写新文件：本脚本 + training/v78-ppo/*；不改动 training/v77/model_v77.py、encoding.py、
// train_v77.py、tests；不碰 expert-weights.js；不 bump/push；不停 100M。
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
const SIDECAR = path.join(V78_DIR, 'v77_sidecar.py');
const SEED_BASE = Number(ARGS['seed-base'] || 781101);
const GAMES_PER_DECK = Number(ARGS['games-per-deck'] || 3);
const SIDE_CAR_TIMEOUT = Number(ARGS['sidecar-timeout'] || 30) * 1000;
const DEVICE = ARGS.device || 'cpu';
const WORKERS = Math.max(1, Math.min(Number(ARGS.workers || 2), 4));
const DEBUG = !!ARGS.debug;
const OPPONENTS = String(ARGS.opponents || 'score,greedy,uct-strong').split(',').map((s) => s.trim()).filter(Boolean);
const DUMP = ARGS.dump || path.join(V78_DIR, 'trajectories.jsonl');

fs.mkdirSync(V78_DIR, { recursive: true });

// ---------------------------------------------------------------- 权重选择

function resolveWeights() {
  if (ARGS.weights && fs.existsSync(ARGS.weights)) {
    return { file: ARGS.weights, tag: ARGS.tag || path.basename(ARGS.weights, '.pt') };
  }
  const best = path.join(V77_DIR, 'weights-v77-full-best.pt');
  const latest = path.join(V77_DIR, 'weights-v77-full.pt');
  if (fs.existsSync(best)) return { file: best, tag: 'v77-full-best' };
  if (fs.existsSync(latest)) return { file: latest, tag: 'v77-full-latest' };
  throw new Error('未找到 V77 权重（weights-v77-full-best.pt / weights-v77-full.pt）');
}

// ---------------------------------------------------------------- 状态 → 公开观测（沿用 l1-eval 已对齐口径）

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
    return { type: 'CHOOSE', sourceId: p.location ? normId(p.location.cardId) : null, targetId: refCardId(state, act.target, side) };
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
    opponent: {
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
    this.bridgeErrors = 0;
    this.ready = new Promise((resolve, reject) => { this._resolve = resolve; this._reject = reject; });
    this.proc = spawn(PY, [SIDECAR, '--weights', weights.file, '--tag', weights.tag, '--device', DEVICE, '--vram-frac', '0'], {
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
        let msg; try { msg = JSON.parse(line); } catch { continue; }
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

// ---------------------------------------------------------------- 对局

function outcomeFromWinner(winner, netSide) {
  if (winner === 'draw') return 0.5;
  return winner === netSide ? 1 : 0;
}

async function playOne(deckA, deckB, opponent, seed, netSide, client, dumpSink) {
  let st;
  try {
    st = createBattle({ heroId: deckA.heroId, enemyHeroId: deckB.heroId, playerDeck: deckA.cards, enemyDeck: deckB.cards, seed });
  } catch (e) {
    return { winner: 'draw', turns: 0, failure: String((e && e.message) || e), decisions: 0, bridgeErrors: 0 };
  }
  const rng = C.mkRng(seed * 5 + 3);
  const oppPolicy = C.getPolicy(opponent, {});
  const gameId = `${opponent}-${seed}-${netSide}`;
  const episode = [];
  let steps = 0, outer = 0, decisions = 0, bridgeErrors = 0;
  try {
    while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
      const now = st.active, t0 = st.turn;
      let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
        const netThisSide = now === netSide;
        let act;
        if (netThisSide) {
          const obs = buildObs(st, now);
          const acts = enumerateActions(st, now, { positions: false });
          const obsActs = acts.map((a) => actionToObs(st, now, a));
          const req = {
            turn: st.turn, side: now, ourClass: st.players[now].heroId,
            oppClass: st.players[now === 'player' ? 'enemy' : 'player'].heroId,
            self: obs.self, foe: obs.opponent, actions: obsActs,
          };
          let resp;
          try {
            resp = await client.decide(req);
            if (resp.error || resp.actionIndex == null) throw new Error(resp.error || 'no actionIndex');
          } catch (e) {
            bridgeErrors++;
            resp = { actionIndex: 0, value: 0.5, error: String(e && e.message || e) };
          }
          const ai = Math.min(resp.actionIndex, acts.length - 1);
          act = acts[ai];
          episode.push({
            gameId, opponent, side: now, turn: st.turn,
            ourClass: req.ourClass, oppClass: req.oppClass,
            obs, actions: obsActs, actionIndex: ai, value: resp.value ?? 0.5,
            bridgeError: resp.error || null,
          });
        } else {
          act = oppPolicy(st, now, rng);
        }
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
    return { winner: st.winner || 'draw', turns: st?.turn || 0, failure: String((e && e.message) || e), decisions, bridgeErrors, episode };
  }
  const outcome = outcomeFromWinner(st.winner, netSide);
  for (const rec of episode) {
    dumpSink.write(JSON.stringify({ ...rec, outcome, done: false }) + '\n');
  }
  return { winner: st.winner || 'draw', turns: st.turn, failure: null, decisions, bridgeErrors, episode, outcome };
}

// ---------------------------------------------------------------- 主流程

let client;

async function main() {
  const weights = resolveWeights();
  const pool = C.loadDeckPoolSync();
  const sel = C.selectEvalDecks(pool.decks, { minDecks: 57 });
  let decks = sel.decks;
  const deckCap = Number(ARGS.decks || decks.length);
  decks = decks.slice(0, deckCap);

  client = new SidecarClient(weights);
  const readyMsg = await client.ready;
  console.log(`[v78] sidecar ready: ${readyMsg.weights} (${readyMsg.device}, nDecks=${readyMsg.nDecks})`);

  const dumpWriter = fs.createWriteStream(DUMP, { flags: 'w' });
  const audit = { opponentHandLeak: 0, decisions: 0, checked: 0 };

  const perOpp = {};
  const t0 = Date.now();

  for (const opp of OPPONENTS) {
    const wins = { n: 0, score: 0, losses: 0, draws: 0, failures: 0, decisions: 0, bridgeErrors: 0 };
    const scoresNet = [], scoresOpp = [];
    const byDeck = [];
    const N = decks.length;

    let nextDi = 0;
    async function worker() {
      while (nextDi < N) {
        const di = nextDi++;
        const deckA = decks[di];
        const deckB = decks[(di * 7 + 5) % N];
        const entry = { id: deckA.id, heroId: deckA.heroId, n: 0, score: 0, winrate: 0 };
        for (let g = 0; g < GAMES_PER_DECK; g++) {
          const seed = SEED_BASE + di * 1000 + g;
          // g1 网络执 player，g2 网络执 enemy（双向换边）
          const g1 = await playOne(deckA, deckB, opp, seed, 'player', client, dumpWriter);
          const g2 = await playOne(deckB, deckA, opp, seed, 'enemy', client, dumpWriter);
          for (const [game, netSide] of [[g1, 'player'], [g2, 'enemy']]) {
            if (game.failure) { wins.failures++; continue; }
            const s = game.outcome ?? outcomeFromWinner(game.winner, netSide);
            entry.n++; entry.score += s;
            wins.decisions += game.decisions || 0;
            wins.bridgeErrors += game.bridgeErrors || 0;
            scoresNet.push(s); scoresOpp.push(1 - s);
            if (s === 1) wins.n++;
            else if (s === 0) wins.losses++;
            else wins.draws++;
            // 隐藏信息审计：对手侧不得出现手牌内容
            for (const rec of game.episode || []) {
              audit.checked++;
              if (rec.obs.opponent && Array.isArray(rec.obs.opponent.hand)) audit.opponentHandLeak++;
            }
          }
        }
        entry.winrate = entry.n ? +(entry.score / entry.n).toFixed(4) : 0;
        byDeck.push(entry);
      }
    }
    await Promise.all(Array.from({ length: WORKERS }, worker));

    const valid = wins.n + wins.losses + wins.draws;
    const winrate = valid ? (wins.n + wins.draws * 0.5) / valid : 0;
    const wilson = C.wilsonCI(wins.n + wins.draws * 0.5, valid);
    const boot = C.pairedBootstrap(scoresNet, scoresOpp, 2000, SEED_BASE + 77 + opp.length);
    const sign = C.signTest(scoresNet, scoresOpp);
    perOpp[opp] = {
      games: valid, wins: wins.n, losses: wins.losses, draws: wins.draws, failures: wins.failures,
      decisions: wins.decisions, bridgeErrors: wins.bridgeErrors,
      winrate: +winrate.toFixed(4), wilson95: wilson,
      pairedBootstrap95: { meanDelta: boot.meanDelta, ci95: boot.ci95, n: boot.n, B: boot.B },
      signTest: sign, byDeck,
    };
    console.log(`[v78] ${opp}: 有效 ${valid}（胜 ${wins.n} / 负 ${wins.losses} / 平 ${wins.draws} / 失败 ${wins.failures}）胜率 ${(winrate * 100).toFixed(2)}% Wilson [${wilson.lower}, ${wilson.upper}]`);
  }

  dumpWriter.end();

  const decMs = client.decisionMs;
  const result = {
    schema: 'v78-v77net-result/1',
    generatedAt: new Date().toISOString(),
    weights: { file: weights.file, tag: weights.tag, source: 'V77Net best 权重（侧车只读推理）' },
    protocol: {
      hiddenInfo: true, sideSwap: '每套牌 g1 网络执 player / g2 网络执 enemy',
      seedBase: SEED_BASE, gamesPerDeck: GAMES_PER_DECK, workers: WORKERS, device: DEVICE,
      sidecar: 'training/v78-ppo/v77_sidecar.py（只读复用 v77 模型/编码）',
      note: '对手手牌仅张数；网络未见对手手牌内容；不读取 truth。',
    },
    opponents: perOpp,
    audit,
    timing: {
      wallSec: +((Date.now() - t0) / 1000).toFixed(1),
      decisions: decMs.length,
      avgDecisionMs: decMs.length ? +(decMs.reduce((s, x) => s + x, 0) / decMs.length).toFixed(2) : 0,
      maxDecisionMs: decMs.length ? Math.max(...decMs) : 0,
    },
    trajectoryDump: DUMP,
    knownLimitations: [
      'V77 权重训练于 HsSim hidden greedy 观测；本评测在 JS 引擎内对局，规则实现存在口径差，卡 ID/特征尽量对齐，残余分布差需在报告标注。',
      '侧车只推理不训练；本轮未改写任何 V77 权重。',
    ],
  };

  const outFile = path.join(V78_DIR, `result-${weights.tag}.json`);
  C.atomicWrite(outFile, result);
  C.atomicWrite(path.join(V78_DIR, 'summary.json'), {
    latest: { file: outFile, tag: weights.tag, opponents: Object.fromEntries(Object.entries(perOpp).map(([k, v]) => [k, { winrate: v.winrate, games: v.games, wilson95: v.wilson95, pairedBootstrap95: v.pairedBootstrap95 }])) },
    updatedAt: result.generatedAt,
  });

  client.stop();
  console.log(`[v78] 产物：${outFile}`);
  console.log(`[v78] 轨迹：${DUMP}（决策 ${audit.checked}，对手手牌泄漏 ${audit.opponentHandLeak}）`);
}

main().catch((e) => { console.error('[v78] 错误:', e?.stack || e); try { client?.stop(); } catch { /* noop */ } process.exit(1); });
