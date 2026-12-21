// KAMIDAI v7.7 · 开源/内建策略对照评测（隐藏信息 + 双向换边）
//
// 口径：
//   · 受测侧：v6.5 部署锚点（expert.quickPolicyAction，进程内）；14M v3 最新 best（Python 侧车前向）
//   · 对手池：random / greedy / score / mcts / lookahead / uct-strong（v75-common 注册表）
//   · 隐藏信息：策略只读公开场面 + 己方手牌；对手手牌仅张数
//   · 双向换边：每套牌 g1 受测方先手 / g2 受测方后手，同种子
//   · 每对手给局数/胜率/Wilson 95%CI/先后手/失败数；样本不足如实标注
//
// 合规：不修改 src/、expert-weights.js、v74-fast-pipeline、training/v75/scaling、v75/net；
//       侧车只推理不训练；不停 v3 / fast / monitor；不 push。
//
// 用法：
//   node scripts/v77-open-eval.mjs --games-per-pair 8 --decks 24
//   node scripts/v77-open-eval.mjs --subjects v65-anchor --opponents greedy,score,random

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as C from './v75-common.mjs';
import * as bots from '../src/v5/v70-bots.js';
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
const OUT_DIR = path.join(ROOT, 'training', 'v77', 'open-eval');
const OUT_FILE = ARGS.out || 'summary.json';
const OUT_PATH = path.join(OUT_DIR, OUT_FILE);
const SCALING = path.join(ROOT, 'training', 'v75', 'scaling');

const GAMES_PER_PAIR = Number(ARGS['games-per-pair'] || 8);
const DECK_CAP = Number(ARGS.decks || 24);
const SEED_BASE = Number(ARGS['seed-base'] || 771101);
const DEVICE = ARGS.device || 'cuda';
const VRAM_FRAC = ARGS['vram-frac'] ? Number(ARGS['vram-frac']) : 0.22;
const MCTS_PLAYOUTS = Number(ARGS['mcts-playouts'] || 16);
const SUBJECTS = String(ARGS.subjects || 'v65-anchor,14m-v3best').split(',').map((s) => s.trim()).filter(Boolean);
const OPPONENTS = String(ARGS.opponents || 'random,greedy,score,mcts,lookahead,uct-strong')
  .split(',').map((s) => s.trim()).filter(Boolean);

const WEIGHTS = {
  '14m-v3best': path.join(SCALING, 'weights-14m-full-v3-best.pt'),
  '14m-full-best': path.join(SCALING, 'weights-14m-full-best.pt'),
  'v78-best': path.join(ROOT, 'training', 'v77', 'weights-v78-full-best.pt'),
};

// 侧车脚本分流：v78/v77 权重走 V77Net 侧车（l1_sidecar.py），14M 走旧架构侧车。
function sidecarScript(weightsTag) {
  if (weightsTag === 'v78-best') return path.join(ROOT, 'training', 'v77', 'l1_sidecar.py');
  return path.join(ROOT, 'training', 'v75', 'l1', 'net_sidecar.py');
}

const CURRICULUM = {
  note: '分阶段课程配比；random 在后期占比为 0；后期 50% 自对弈 + 50% 对外挑战。',
  stages: [
    {
      id: 'A-基础期', goal: '规则/场面基础，建立合法动作与交换直觉',
      mix: { random: 0.25, greedy: 0.5, score: 0.25 },
      excluded: ['mcts', 'lookahead', 'uct-strong'],
      note: '冷启动阶段不启用强搜索；random 仅用于早期兜底。',
    },
    {
      id: 'B-中期', goal: '引入外部强对手与自对弈，提升局面判断',
      mix: { selfPlay: 0.3, greedy: 0.2, score: 0.2, mcts: 0.15, lookahead: 0.125, 'uct-strong': 0.125 },
      excluded: ['random'],
      note: 'random 占比 0；自对弈与外部挑战并行，弱项牌组定向加权。',
    },
    {
      id: 'C-后期', goal: '对外挑战为主，压测稳健性与终局处理',
      mix: { selfPlay: 0.5, external: { greedy: 0.15, score: 0.2, mcts: 0.2, lookahead: 0.225, 'uct-strong': 0.225 } },
      excluded: ['random'],
      note: '50% 自对弈 + 50% 外部对手；random=0；外部对手按本批 Elo 与弱项覆盖度加权。',
    },
  ],
  inclusionRule: '对手须通过保真验证（合法动作/隐藏信息/结算一致）并在本评测有对局记录后纳入课程；未验证候选不进配比。',
};

const OPEN_SOURCE = [
  {
    id: 'SabberStone-Modern',
    url: 'https://github.com/SabOrg228/SabberStone-Modern',
    commit: '60d3d0ba38f1e3aedc92ae9f2aa4263c2ddb2b0f',
    license: 'AGPL-3.0',
    status: 'blocked-connector-gap',
    entry: 'Releases v1.0 便携控制台 SabberStone-Modern-v1.0-win-x64.exe（95.4MB）已下载；本机 --help 与 --headless --seed 42 均可运行、对局退出码 0；策略仅 random/basic-aggro/silverfish，无随仓 NN 权重。',
    gaps: [
      'Modern CLI 无 oracle/stdin 逐决策桥接：无法把 KAMIDAI 模型决策喂入该引擎，需补局面/动作适配层。',
      '需在 Modern 引擎与 SoloStone/HsSim 之间逐张校准触发规则（奥秘/亡语/buff/复制/光环）。',
      'AGPL 隔离：克隆/编译产物仅留 .tmp，不并入 Web/APK 发布树。',
    ],
    evidence: '本批浅克隆 .tmp/opensource-v77/SabberStone-Modern（1527 文件）；便携 exe 本机跑通 --help 与 headless random（exit 0）；Releases API 返回 exe 与 SHA256SUMS；仓库无 .pt/.onnx/.h5 权重。',
  },
  {
    id: 'TavernLab-HSsim',
    url: 'https://github.com/Hanqi-b/TavernLab-HSsim',
    commit: 'd6ca7dcc6554c143858a9dba4c01592e55a317fa',
    license: 'AGPL-3.0-or-later',
    status: 'smoke-pass-blocked-adapter',
    entry: 'fireplace/ 内置 heuristic_agent / mcts_agent / radical_agent / codex_agent / agent_factory / agent_api；无随仓 NN 权重。',
    gaps: [
      '需做 Fireplace 局面/动作 ↔ SoloStone 公开观测适配（隐藏信息合法动作全集映射）后才能上桌。',
      '两套规则覆盖需抽样核对（奥秘/亡语/buff/复制/光环），差异未校准前不能作为 KAMIDAI 跨引擎对手。',
      'codex 策略仅经 transport 接入；heuristic/radical/mcts 为内建策略，非第三方权重模型。',
    ],
    evidence: '隔离 venv .tmp/opensource-v77/tavern-venv（py3.12，--system-site-packages）；hearthstone-data 251952.1，hearthstone 9.23.0（仓库 pin 9.21.1，版本偏差已记录）；Scholomance.xml 因 autocrlf CRLF→LF 修正后 sha256 对齐 28de30…9998；无头冒烟：cards.db.initialize() + 一局 play_full_game(seed=771201) 正常 GameOver，heuristic/radical/mcts 工厂构造 PASS（.tmp/opensource-v77/tavern_smoke.py）。',
  },
];

const LIMITATIONS = [
  '本批对局在自研 JS 引擎内进行；规则实现与 HsSim(SabberStone) 存在口径差，胜率只反映本桥接工程口径。',
  '对局样本量以命令行参数为准；未达 1000 局的对手已在 matchups.sampleSufficient 标 false，不做显著压制结论。',
  '对手池为内建启发式/搜索策略，非第三方开源权重模型；第三方候选见 openSourceCandidates（未上桌）。',
  '隐藏信息合规：对手手牌仅张数，不传手牌内容/牌库顺序/奥秘 cardId。',
  '未跑对手-对手全矩阵（heuristic-heuristic 仅经 H2H 间接进入 Elo）；控制批公平性未单独验证。',
  'v3 训练、fast pipeline、monitor 未停未改；侧车只推理不训练。',
];

// ---------------------------------------------------------------- 观测翻译（对齐 v76 L1）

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
  if (t === 'heroPower') return { type: 'HERO_POWER', sourceId: 'HERO', targetId: refCardId(state, act.target, side) };
  if (t === 'attack') {
    const srcIsHero = act.attacker && act.attacker.type === 'hero';
    return {
      type: srcIsHero ? 'HERO_ATTACK' : 'MINION_ATTACK',
      sourceId: srcIsHero ? 'HERO' : refCardId(state, act.attacker, side),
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

// ---------------------------------------------------------------- 14M 侧车

class SidecarClient {
  constructor(weightsTag) {
    this.seq = 0;
    this.pending = new Map();
    this.decisionMs = [];
    this.ready = new Promise((resolve, reject) => { this._resolve = resolve; this._reject = reject; });
    this.weightsFile = WEIGHTS[weightsTag];
    if (!fs.existsSync(this.weightsFile)) throw new Error(`权重不存在: ${this.weightsFile}`);
    this.proc = spawn(PY, [sidecarScript(weightsTag), '--weights', this.weightsFile, '--tag', weightsTag, '--device', DEVICE, '--vram-frac', String(VRAM_FRAC)], {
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
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('sidecar 决策超时')); }, 30000);
      this.pending.set(id, {
        resolve: (msg) => { clearTimeout(timer); this.decisionMs.push(Date.now() - t0); resolve(msg); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.proc.stdin.write(JSON.stringify({ id, ...req }) + '\n');
    });
  }

  stop() { try { this.proc.stdin.end(); } catch { /* noop */ } }
}

// ---------------------------------------------------------------- 对局（异步，受测方可换边）

async function playOne(deckA, deckB, subjectSide, subjectPol, opponentPol, seed) {
  let st;
  try {
    st = createBattle({ heroId: deckA.heroId, enemyHeroId: deckB.heroId, playerDeck: deckA.cards, enemyDeck: deckB.cards, seed });
  } catch (e) {
    return { winner: 'draw', turns: 0, failure: String((e && e.message) || e), decisions: 0, decisionMs: [] };
  }
  const ra = C.mkRng(seed * 3 + 1);
  const rb = C.mkRng(seed * 5 + 3);
  let steps = 0, outer = 0, decisions = 0;
  const decisionMs = [];
  try {
    while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
      const now = st.active, t0 = st.turn;
      let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
        const isSubject = now === subjectSide;
        let act;
        try {
          if (isSubject) {
            if (subjectPol.kind === 'sidecar') {
              const obs = buildObs(st, now);
              const acts = enumerateActions(st, now, { positions: false });
              const obsActs = acts.map((a) => actionToObs(st, now, a));
              const t = Date.now();
              const resp = await subjectPol.client.decide({
                turn: st.turn, side: now, ourClass: st.players[now].heroId,
                oppClass: st.players[now === 'player' ? 'enemy' : 'player'].heroId,
                ...obs, actions: obsActs,
              });
              decisionMs.push(Date.now() - t);
              if (resp.error || resp.actionIndex == null) throw new Error(resp.error || 'no actionIndex');
              act = acts[Math.min(resp.actionIndex, acts.length - 1)];
            } else {
              act = subjectPol.fn(st, now, ra);
            }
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
    return { winner: 'draw', turns: st?.turn || 0, failure: String((e && e.message) || e), decisions, decisionMs };
  }
  return { winner: st.winner || 'draw', turns: st.turn, failure: null, decisions, decisionMs };
}

// ---------------------------------------------------------------- Elo 重锚

function eloMatrix(participants, h2h) {
  const R = Object.fromEntries(participants.map((p) => [p, 1000]));
  const K = 32;
  for (let iter = 0; iter < 200; iter++) {
    let maxDelta = 0;
    for (const [key, row] of Object.entries(h2h)) {
      const [subj, opp] = key.split('::');
      const games = row.games, wins = row.wins, draws = row.draws;
      if (!games) continue;
      const s = (wins + 0.5 * draws) / games;
      const eA = 1 / (1 + Math.pow(10, (R[opp] - R[subj]) / 400));
      const dA = K * (s - eA);
      R[subj] += dA; R[opp] -= dA;
      maxDelta = Math.max(maxDelta, Math.abs(dA));
    }
    if (maxDelta < 1e-4) break;
  }
  // 对齐 round-1 约定：以 random=1000 为锚，其余按差值平移
  const offset = 1000 - R['random'];
  const anchored = Object.fromEntries(participants.map((p) => [p, Math.round(R[p] + offset)]));
  return { raw: R, anchored, anchor: 'random=1000' };
}

// ---------------------------------------------------------------- 主流程

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const pool = C.loadDeckPoolSync();
  const sel = C.selectEvalDecks(pool.decks, { minDecks: 12, perHero: 2 });
  const decks = sel.decks.slice(0, DECK_CAP);
  const N = decks.length;

  const sidecars = {};
  const subjectPol = {};
  for (const s of SUBJECTS) {
    if (s === 'v65-anchor') subjectPol[s] = { kind: 'inproc', fn: C.getPolicy('v65-anchor') };
    else {
      const client = new SidecarClient(s);
      await client.ready;
      sidecars[s] = client;
      subjectPol[s] = { kind: 'sidecar', client };
    }
  }

  const opponentPol = Object.fromEntries(OPPONENTS.map((o) => [
    o,
    o === 'random'
      ? (st, side, r) => bots.randomBotAction(st, side, r)
      : C.getPolicy(o, { mctsPlayouts: MCTS_PLAYOUTS }),
  ]));

  // 断点续跑：读入已落盘 matchup，跳过已完成的 subject::opponent
  const matchups = [];
  const h2h = {};
  const done = new Set();
  if (fs.existsSync(OUT_PATH)) {
    try {
      const prior = JSON.parse(fs.readFileSync(OUT_PATH, 'utf-8'));
      for (const m of prior.matchups || []) {
        matchups.push(m);
        h2h[`${m.subject}::${m.opponent}`] = m;
        done.add(`${m.subject}::${m.opponent}`);
      }
    } catch (e) { console.error('[open-eval] 续跑读取失败，按空批次处理:', e?.message); }
  }
  const t0 = Date.now();

  const flushSummary = () => {
    const participants = [...SUBJECTS, ...OPPONENTS];
    const elo = eloMatrix(participants, h2h);
    const partial = {
      schema: 'v77-open-eval/1',
      generatedAt: new Date().toISOString(),
      protocol: {
        hiddenInfo: true, sideSwap: '每牌组 g1 受测方先手 / g2 受测方后手（同种子）',
        seedBase: SEED_BASE, gamesPerPair: GAMES_PER_PAIR, decks: N, deckPoolSource: pool.source,
        opponents: OPPONENTS, subjects: SUBJECTS, mctsPlayouts: MCTS_PLAYOUTS,
        device: DEVICE, vramFrac: VRAM_FRAC, outFile: OUT_FILE,
      },
      matchups,
      elo: {
        anchored: elo.anchored,
        raw: Object.fromEntries(Object.entries(elo.raw).map(([k, v]) => [k, +v.toFixed(2)])),
        anchor: elo.anchor,
        source: '基于本批 H2H 对局迭代 Elo（K=32），以 random=1000 为锚平移；样本小，仅作相对强弱参考。',
      },
      curriculum: CURRICULUM,
      openSourceCandidates: OPEN_SOURCE,
      limitations: LIMITATIONS,
      timing: { wallSec: +((Date.now() - t0) / 1000).toFixed(1) },
    };
    C.atomicWrite(OUT_PATH, partial);
  };

  for (const subj of SUBJECTS) {
    for (const opp of OPPONENTS) {
      if (done.has(`${subj}::${opp}`)) { console.log(`[open-eval] 跳过已完成 ${subj} vs ${opp}`); continue; }
      const games = [];
      for (let di = 0; di < N; di++) {
        const dA = decks[di];
        const dB = decks[(di * 7 + 5) % N];
        for (let g = 0; g < GAMES_PER_PAIR; g++) {
          const seed = SEED_BASE + di * 1000 + g;
          // g1：受测方先手（player）
          const g1 = await playOne(dA, dB, 'player', subjectPol[subj], opponentPol[opp], seed);
          games.push({ id: `g1-${di}-${g}`, side: 'player', ...g1 });
          // g2：受测方后手（enemy），换边
          const g2 = await playOne(dB, dA, 'enemy', subjectPol[subj], opponentPol[opp], seed);
          games.push({ id: `g2-${di}-${g}`, side: 'enemy', ...g2 });
        }
      }
      // subjectWon：g1 受测方执 player，g2 受测方执 enemy；胜负按所在侧判定
      const gamesFixed = games.map((gm) => ({ ...gm, subjectWon: gm.failure ? null : gm.winner === gm.side }));
      let wins = 0, losses = 0, draws = 0, failures = 0;
      for (const gm of gamesFixed) {
        if (gm.failure) { failures++; continue; }
        if (gm.winner === 'draw') draws++;
        else if (gm.subjectWon) wins++;
        else losses++;
      }
      const n = wins + losses + draws;
      const score = wins + draws * 0.5;
      const wilson = C.wilsonCI(score, n);
      const first = gamesFixed.filter((gm) => gm.side === 'player');
      const second = gamesFixed.filter((gm) => gm.side === 'enemy');
      const slot = (arr) => {
        const valid = arr.filter((x) => !x.failure);
        const w = valid.filter((x) => x.subjectWon).length;
        const d = valid.filter((x) => x.winner === 'draw').length;
        return { n: valid.length, wins: w, draws: d, winrate: valid.length ? +((w + 0.5 * d) / valid.length).toFixed(4) : 0 };
      };
      const entry = {
        subject: subj, opponent: opp,
        games: n, wins, losses, draws, failures,
        decisions: gamesFixed.reduce((s, x) => s + (x.decisions || 0), 0),
        winrate: n ? +(score / n).toFixed(4) : 0,
        wilson95: wilson,
        first: slot(first), second: slot(second),
        avgDecisionMs: gamesFixed.flatMap((x) => x.decisionMs || []).length
          ? +(gamesFixed.flatMap((x) => x.decisionMs || []).reduce((s, x) => s + x, 0) / gamesFixed.flatMap((x) => x.decisionMs || []).length).toFixed(2) : 0,
        sampleSufficient: n >= 1000,
      };
      matchups.push(entry);
      h2h[`${subj}::${opp}`] = entry;
      flushSummary(); // 增量落盘：中断不丢已完成 matchup
      console.log(`[open-eval] ${subj} vs ${opp}: games=${n} wr=${entry.winrate} CI=[${wilson.lower},${wilson.upper}] first=${entry.first.winrate} second=${entry.second.winrate} fails=${failures}`);
    }
  }

  flushSummary();
  for (const c of Object.values(sidecars)) c.stop();
  console.log(`[open-eval] DONE matchups=${matchups.length} wall=${((Date.now() - t0) / 1000).toFixed(1)}s -> ${OUT_PATH}`);
}

main().catch((e) => { console.error('[open-eval] 错误:', e?.stack || e); process.exit(1); });
