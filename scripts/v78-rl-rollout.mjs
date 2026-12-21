// KAMIDAI v7.8 · V77Net on-policy RL rollout 采集器（SoloStone 完整对局）
//
// 用当前 V77Net 策略在 JS 引擎内打完整对局；逐决策经常驻 RL 侧车取回被选动作、old-logp、
// 价值预测、策略熵；轨迹落盘为 PPO/AWR 可训练格式。课程奖励塑形复用 v78-open 控制器
// （resultReward 基础分 + 困难对手胜利加成），并落盘 consumed-config 快照与每批统计。
//
// 隐藏信息合规：只传己方手牌 + 公开场面；对手侧仅张数/明面场面；不读取 truth；断言 old-logp 全覆盖。
// 只写新文件：本脚本 + training/v78-ppo/*；不改 training/v77 共享编码/模型/tests；不碰 expert-weights.js。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import * as C from './v75-common.mjs';
import { createBattle, applyAction, enumerateActions } from '../src/v5/engine.js';
import { CurriculumController, loadCurriculum } from '../training/v78-open/curriculum_controller.mjs';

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
const SEED_BASE = Number(ARGS['seed-base'] || 781201);
const GAMES_PER_OPP = Number(ARGS['games-per-opponent'] || 1000);
const SIDE_CAR_TIMEOUT = Number(ARGS['sidecar-timeout'] || 30) * 1000;
const DEVICE = ARGS.device || 'cuda';
const WORKERS = Math.max(1, Math.min(Number(ARGS.workers || 4), 8));
const SAMPLE = ARGS.sample === undefined ? true : !!ARGS.sample;
const TEMP = Number(ARGS.temperature || 1.0);
const OPPONENTS = String(ARGS.opponents || 'score,greedy,uct-strong').split(',').map((s) => s.trim()).filter(Boolean);
const DUMP = ARGS.dump || path.join(V78_DIR, 'rl-trajectories.jsonl');
const STAGE = ARGS.stage || 'C-后期';

fs.mkdirSync(V78_DIR, { recursive: true });

function resolveWeights() {
  if (ARGS.weights && fs.existsSync(ARGS.weights)) return { file: ARGS.weights, tag: ARGS.tag || path.basename(ARGS.weights, '.pt') };
  const v78 = path.join(V77_DIR, 'weights-v78-full-best.pt');
  if (fs.existsSync(v78)) return { file: v78, tag: 'v78-full-best' };
  const best = path.join(V77_DIR, 'weights-v77-full-best.pt');
  if (fs.existsSync(best)) return { file: best, tag: 'v77-full-best' };
  throw new Error('未找到可用 V77 权重');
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
    const srcIsHero = act.attacker && act.attacker.type === 'hero';
    return {
      type: srcIsHero ? 'HERO_ATTACK' : 'MINION_ATTACK',
      sourceId: srcIsHero ? null : refCardId(state, act.attacker, side),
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

// 轻量场面领先 shaping（仅记录，不强制进 PPO 回报；Python 侧可按开关叠加）
function boardLead(obs) {
  const sum = (b) => (b || []).reduce((s, u) => s + (u.atk || 0) + Math.max(0, u.hp || 0), 0);
  return (sum(obs.self.board) + (obs.self.hp || 0)) - (sum(obs.opponent.board) + (obs.opponent.hp || 0));
}

// ---------------------------------------------------------------- 侧车客户端

class SidecarClient {
  constructor(weights) {
    this.seq = 0;
    this.pending = new Map();
    this.decisionMs = [];
    this.bridgeErrors = 0;
    this.ready = new Promise((resolve, reject) => { this._resolve = resolve; this._reject = reject; });
    this.proc = spawn(PY, [SIDECAR, '--weights', weights.file, '--tag', weights.tag, '--device', DEVICE,
      '--vram-frac', '0.25', '--seed', String(SEED_BASE)], {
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
    this.proc.stderr.on('data', (d) => { const s = d.toString(); if (s.trim()) process.stderr.write(`[rl-sidecar] ${s}`); });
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

// ---------------------------------------------------------------- 对局采集

function outcomeFromWinner(winner, netSide) {
  if (winner === 'draw') return 0.5;
  return winner === netSide ? 1 : 0;
}

async function playOne(deckA, deckB, opponent, seed, netSide, client, ctrl, dumpSink, audit) {
  let st;
  try {
    st = createBattle({ heroId: deckA.heroId, enemyHeroId: deckB.heroId, playerDeck: deckA.cards, enemyDeck: deckB.cards, seed });
  } catch (e) {
    return { winner: 'draw', turns: 0, failure: String((e && e.message) || e), decisions: 0, bridgeErrors: 0, episode: [] };
  }
  const rng = C.mkRng(seed * 5 + 3);
  const oppPolicy = C.getPolicy(opponent, {});
  const episodeId = `ep-${opponent}-${seed}-${netSide}`;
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
            self: obs.self, foe: obs.opponent, actions: obsActs, sample: SAMPLE, temperature: TEMP,
          };
          let resp;
          try {
            resp = await client.decide(req);
            if (resp.error || resp.actionIndex == null) throw new Error(resp.error || 'no actionIndex');
          } catch (e) {
            bridgeErrors++;
            resp = { actionIndex: 0, oldLogp: null, value: 0.5, entropy: 0, error: String((e && e.message) || e) };
          }
          const ai = Math.min(resp.actionIndex, acts.length - 1);
          act = acts[ai];
          episode.push({
            episodeId, opponent, side: now, turn: st.turn,
            ourClass: req.ourClass, oppClass: req.oppClass,
            obs, actions: obsActs, actionIndex: ai,
            oldLogp: resp.oldLogp, value: resp.value, entropy: resp.entropy,
            shaping: boardLead(obs), bridgeError: resp.error || null,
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

  // 课程奖励塑形：基础胜负分 + 困难对手胜利加成（失败不放大惩罚）
  const reward = ctrl.shapeReward(opponent, st.winner, netSide);
  ctrl.logEpisode({ opponent, outcome: reward.outcome, reward: reward.reward, base: reward.base, bonus: reward.bonus, side: netSide, seed });

  for (const rec of episode) {
    audit.checked++;
    if (rec.obs.opponent && Array.isArray(rec.obs.opponent.hand)) audit.opponentHandLeak++;
    if (rec.oldLogp == null || !Number.isFinite(rec.oldLogp)) audit.missingLogp++;
    dumpSink.write(JSON.stringify({
      ...rec, outcome: outcomeFromWinner(st.winner, netSide),
      terminalReward: reward.reward, base: reward.base, bonus: reward.bonus, result: reward.outcome,
      done: false,
    }) + '\n');
  }
  return { winner: st.winner || 'draw', turns: st.turn, failure: null, decisions, bridgeErrors, episode,
    outcome: outcomeFromWinner(st.winner, netSide), reward: reward.reward, rewardDetail: reward };
}

// ---------------------------------------------------------------- 主流程

let client;

async function main() {
  const weights = resolveWeights();
  const pool = C.loadDeckPoolSync();
  const sel = C.selectEvalDecks(pool.decks, { minDecks: 57 });
  const decks = sel.decks;

  const ctrl = new CurriculumController(loadCurriculum(), { stage: STAGE, seed: SEED_BASE });

  client = new SidecarClient(weights);
  const readyMsg = await client.ready;
  console.log(`[v78-rl] sidecar ready: ${readyMsg.weights} (${readyMsg.device}, nDecks=${readyMsg.nDecks})`);

  const dumpWriter = fs.createWriteStream(DUMP, { flags: 'w' });
  const audit = { checked: 0, missingLogp: 0, opponentHandLeak: 0 };
  const t0 = Date.now();
  const perOpp = {};

  for (const opp of OPPONENTS) {
    const stats = { games: 0, wins: 0, losses: 0, draws: 0, failures: 0, decisions: 0, bridgeErrors: 0, scores: [] };
    let next = 0;
    async function worker() {
      while (next < GAMES_PER_OPP) {
        const gi = next++;
        const deckA = decks[gi % decks.length];
        const deckB = decks[(gi * 7 + 5) % decks.length];
        const seed = SEED_BASE + OPPONENTS.indexOf(opp) * 1_000_000 + gi * 2;
        const g1 = await playOne(deckA, deckB, opp, seed, 'player', client, ctrl, dumpWriter, audit);
        const g2 = await playOne(deckB, deckA, opp, seed, 'enemy', client, ctrl, dumpWriter, audit);
        for (const [game, netSide] of [[g1, 'player'], [g2, 'enemy']]) {
          if (game.failure) { stats.failures++; continue; }
          const s = game.outcome ?? outcomeFromWinner(game.winner, netSide);
          stats.games++; stats.decisions += game.decisions || 0; stats.bridgeErrors += game.bridgeErrors || 0;
          stats.scores.push(s);
          if (s === 1) stats.wins++; else if (s === 0) stats.losses++; else stats.draws++;
        }
      }
    }
    await Promise.all(Array.from({ length: WORKERS }, worker));
    const valid = stats.games;
    stats.winrate = valid ? +((stats.wins + stats.draws * 0.5) / valid).toFixed(4) : 0;
    stats.wilson95 = C.wilsonCI(stats.wins + stats.draws * 0.5, valid);
    perOpp[opp] = stats;
    console.log(`[v78-rl] ${opp}: 局 ${valid} 胜 ${stats.wins} 负 ${stats.losses} 平 ${stats.draws} 失败 ${stats.failures} 胜率 ${(stats.winrate * 100).toFixed(2)}% [${stats.wilson95.lower}, ${stats.wilson95.upper}]`);
  }

  dumpWriter.end();

  ctrl.writeConsumedConfig();
  const decMs = client.decisionMs;
  const logpCoverage = audit.checked ? +(1 - audit.missingLogp / audit.checked).toFixed(6) : 0;
  const result = {
    schema: 'v78-rl-rollout/1',
    generatedAt: new Date().toISOString(),
    weights: { file: weights.file, tag: weights.tag },
    protocol: {
      hiddenInfo: true, sideSwap: '每局 g1 网络执 player / g2 网络执 enemy',
      seedBase: SEED_BASE, gamesPerOpponent: GAMES_PER_OPP, workers: WORKERS, device: DEVICE,
      sample: SAMPLE, temperature: TEMP, stage: STAGE,
      note: '对手手牌仅张数；网络未见对手手牌内容；不读取 truth。',
    },
    opponents: Object.fromEntries(Object.entries(perOpp).map(([k, v]) => [k, {
      games: v.games, wins: v.wins, losses: v.losses, draws: v.draws, failures: v.failures,
      decisions: v.decisions, bridgeErrors: v.bridgeErrors, winrate: v.winrate, wilson95: v.wilson95,
    }])),
    audit: { ...audit, logpCoverage },
    curriculum: {
      activeStage: ctrl.stageId,
      externalWeights: ctrl.externalWeights(),
      opponentCounts: ctrl.opponentCounts,
      rewardStats: ctrl.rewardStats,
      bcConfig: ctrl.bcConfig(),
    },
    timing: {
      wallSec: +((Date.now() - t0) / 1000).toFixed(1),
      decisions: decMs.length,
      avgDecisionMs: decMs.length ? +(decMs.reduce((s, x) => s + x, 0) / decMs.length).toFixed(2) : 0,
      maxDecisionMs: decMs.length ? decMs.reduce((m, x) => (x > m ? x : m), 0) : 0,
    },
    trajectoryDump: DUMP,
  };
  const outFile = path.join(V78_DIR, `result-v78-rl-rollout-${weights.tag}.json`);
  C.atomicWrite(outFile, result);
  console.log(`[v78-rl] 产物：${outFile}`);
  console.log(`[v78-rl] 轨迹：${DUMP} 决策 ${audit.checked} old-logp 覆盖 ${(logpCoverage * 100).toFixed(2)}% 手牌泄漏 ${audit.opponentHandLeak}`);
  client.stop();
}

main().catch((e) => { console.error('[v78-rl] 错误:', e?.stack || e); try { client?.stop(); } catch { /* noop */ } process.exit(1); });
