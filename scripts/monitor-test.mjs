// KAMIDAI 监控面板自测（Node 内置 fetch / SSE，零依赖）
// 运行：node scripts/monitor-test.mjs
// 覆盖：静态面板、/api/status、/ingest 事件、回放列表与单局 JSONL、SSE 推送。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scoreRequest } from './monitor-model.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 5191;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = path.join(ROOT, 'monitor-data-test');

let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; console.log('  ok  ' + msg); } else { fail++; console.log('  FAIL ' + msg); } };

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitHealthy(timeoutMs = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/healthz`);
      if (res.ok) return true;
    } catch { /* retry */ }
    await sleep(150);
  }
  return false;
}

async function readSse(ms = 1500) {
  const res = await fetch(`${BASE}/events`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  const messages = [];
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const { value, done } = await reader.read();
    if (done) break;
    const chunk = dec.decode(value, { stream: true });
    for (const line of chunk.split('\n')) {
      if (line.startsWith('data: ')) {
        try { messages.push(JSON.parse(line.slice(6))); } catch { /* ignore */ }
      }
    }
    if (messages.length >= 8) break;
  }
  try { reader.releaseLock(); } catch { /* ignore */ }
  return messages;
}

async function main() {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });

  const child = spawn(process.execPath, [
    path.join(ROOT, 'scripts', 'monitor-server.mjs'),
    '--port', String(PORT),
    '--data-dir', TMP,
  ], {
    stdio: 'pipe',
    env: {
      ...process.env,
      KAMIDAI_LIVE_POLICY_DIR: path.join(TMP, 'live-policy'),
      KAMIDAI_REANALYSIS_DIR: path.join(TMP, 'reanalysis'),
      KAMIDAI_GPU_FILE: path.join(TMP, 'env', 'gpu-accel.json'),
    },
  });

  child.stdout.on('data', (d) => process.stdout.write('[server] ' + d));
  child.stderr.on('data', (d) => process.stderr.write('[server-err] ' + d));

  try {
    const healthy = await waitHealthy();
    ok(healthy, 'monitor-server 在 5191 启动并响应 /healthz');

    // 1) 静态面板
    const page = await fetch(`${BASE}/`);
    const pageText = await page.text();
    ok(page.status === 200 && pageText.includes('KAMIDAI 监控面板'), 'GET / 返回监控面板 HTML（默认精选回放页）');
    const appJs = await fetch(`${BASE}/app.js`);
    ok(appJs.status === 200 && (await appJs.text()).includes('applyEvent'), 'GET /app.js 可访问');

    // 2) 训练状态
    const status = await fetch(`${BASE}/api/status`);
    const statusJson = await status.json();
    ok(status.status === 200 && statusJson && Array.isArray(statusJson.rl.history), 'GET /api/status 返回 rl.history 账本');
    ok(statusJson.parityCoverage == null || typeof statusJson.parityCoverage === 'number', 'parityCoverage 为数值或 null');

    // 3) ingest 事件 + 回放落盘
    const gameId = 'test-game-001';
    const ev1 = {
      kind: 'snapshot', gameId, side: 'player',
      snapshot: { turn: 3, active: 'player', winner: null, players: { player: { heroName: '战士' }, enemy: { heroName: '法师' } } },
      decision: { bestText: '出随从', candidates: [{ text: '出随从', stat: 0.6, rollout: 0.55, value: 0.58, stochastic: 0 }], winrate: 0.55, staticWinrate: 0.6, baseProb: 0.6, lethal: false, desperation: false, alpha: 0.5, elapsedMs: 12 },
      intel: { candidates: [], summary: '无', keyThreats: [] },
      metrics: { games: 1, samples: 1, iteration: 1, gamesPerSec: 2 },
    };
    const post1 = await fetch(`${BASE}/ingest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ev1) });
    ok(post1.status === 200, 'POST /ingest 接收 snapshot 事件');

    const evEnd = { kind: 'gameend', gameId, winner: 'player', turn: 5, steps: 8, decisions: 8, seed: 12345, gameIndex: 0, playerDeck: 'mage', enemyDeck: 'warrior', metrics: { games: 1, samples: 8, iteration: 1, gamesPerSec: 3 } };
    const post2 = await fetch(`${BASE}/ingest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(evEnd) });
    ok(post2.status === 200, 'POST /ingest 接收 gameend 事件并落盘回放');

    const replays = await fetch(`${BASE}/api/replays`);
    const replayList = await replays.json();
    ok(Array.isArray(replayList) && replayList.some((r) => r.id === gameId), '/api/replays 列出刚结束的对局');
    const endedMeta = replayList.find((r) => r.id === gameId) || {};
    ok(endedMeta.winner === 'player' && endedMeta.seed === 12345 && endedMeta.playerDeck === 'mage' && endedMeta.enemyDeck === 'warrior', '回放列表元信息含胜负 / seed / 双方牌组');
    ok(String(endedMeta.label || '').includes('seed 12345') && String(endedMeta.label || '').includes('我方胜'), '回放标签展示牌组、seed 与胜负');

    const replay = await fetch(`${BASE}/api/replay/${gameId}`);
    const replayJson = await replay.json();
    ok(replay.status === 200 && Array.isArray(replayJson.lines) && replayJson.lines.length >= 2, '/api/replay/:id 返回完整 JSONL 事件序列');
    ok(replayJson.lines.some((l) => l.kind === 'gameend' && l.winner === 'player'), '回放末帧为 gameend 且胜负正确');

    // 4) SSE 通道
    const messages = await readSse(1500);
    ok(messages.some((m) => m.type === 'replays'), 'SSE 首条消息携带回放列表');
    ok(messages.some((m) => m.kind === 'snapshot'), 'SSE 推送 snapshot 事件');

    // 5) 隐藏信息掩码：默认事件不得包含对手手牌/牌库/奥秘身份/英雄牌/任务与 truth
    const leakGame = 'test-leak-001';
    const leakEv = {
      kind: 'snapshot', gameId: leakGame,
      snapshot: {
        turn: 1, active: 'player', players: {
          player: { heroName: '战士', hand: [{ cardId: 'hs_at_001', name: '怒火中烧', cost: 1, text: '+2攻' }] },
          enemy: {
            heroName: '法师',
            hand: [{ cardId: 'hs_ex1_619', name: '火球术', cost: 4, text: '造成6点伤害' }],
            deck: [{ cardId: 'hs_ex1_277', name: '寒冰箭', cost: 2, text: '打3冰冻' }],
            secrets: [{ cardId: 'hs_ex1_289', name: '寒冰屏障', cost: 3 }],
            heroCard: { cardId: 'hs_ex1_304', name: '奥术智慧' },
            quests: [{ cardId: 'hs_new1', name: '任务：成长' }],
          },
        },
      },
      truth: { opponentDeck: ['hs_ex1_619'], opponentHand: ['hs_ex1_619'], opponentDeckRemaining: ['hs_x'] },
    };
    const leakPost = await fetch(`${BASE}/ingest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(leakEv) });
    ok(leakPost.status === 200, 'POST /ingest 接收含隐藏字段的事件（默认掩码）');

    const leakReplay = await fetch(`${BASE}/api/replay/${leakGame}`);
    const leakJson = await leakReplay.json();
    const leakText = JSON.stringify(leakJson.lines);
    const forbidden = ['火球术', 'hs_ex1_619', '寒冰箭', 'hs_ex1_277', '寒冰屏障', 'hs_ex1_289', '奥术智慧', 'hs_ex1_304', '任务：成长', 'hs_new1', 'opponentDeck', 'opponentHand', 'opponentDeckRemaining'];
    ok(!forbidden.some((s) => leakText.includes(s)), '回放/持久化事件中不含对手手牌/牌库/奥秘身份/英雄牌/任务或 truth');
    const leakEnemy = leakJson.lines.map((l) => l.snapshot?.players?.enemy).filter(Boolean)[0];
    ok(leakEnemy && leakEnemy.handCount === 1 && Array.isArray(leakEnemy.hand) && leakEnemy.hand.length === 0, '对手手牌只保留张数（hand 为空）');
    ok(leakEnemy.deckCount === 1 && !('deck' in leakEnemy), '对手牌库只保留张数（无牌库内容）');
    ok(leakEnemy.secretCount === 1 && (!leakEnemy.secrets || leakEnemy.secrets.length === 0), '对手奥秘只保留数量（无身份）');

    // 6) 上帝视角开关：显式 godView=true 才允许出现对手完整手牌
    const godGame = 'test-god-001';
    const godEv = {
      kind: 'snapshot', gameId: godGame, godView: true,
      snapshot: {
        turn: 1, active: 'player', players: {
          player: { heroName: '战士' },
          enemy: { heroName: '法师', hand: [{ cardId: 'hs_at_001', name: '炎枪术', cost: 1, text: '造成2点伤害' }] },
        },
      },
    };
    const godPost = await fetch(`${BASE}/ingest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(godEv) });
    ok(godPost.status === 200, 'POST /ingest 接收 godView 事件');
    const godReplay = await fetch(`${BASE}/api/replay/${godGame}`);
    const godJson = await godReplay.json();
    const godText = JSON.stringify(godJson.lines);
    ok(godText.includes('hs_at_001') && godText.includes('炎枪术'), 'godView=true 时回放保留对手完整手牌（显式开关生效）');

    // 7) 权重元信息与卡面静态托管
    const weights = await fetch(`${BASE}/api/weights`);
    const weightsJson = await weights.json();
    ok(weights.status === 200 && weightsJson && typeof weightsJson.available === 'boolean', '/api/weights 返回权重元信息结构');

    const art = await fetch(`${BASE}/v5/cardart-hd/hs_at_001.webp`);
    ok(art.status === 200 && (art.headers.get('content-type') || '').includes('webp'), '卡面 HD 资源可访问（回退 128 目录）');
    const artMiss = await fetch(`${BASE}/v5/cardart-hd/hs_nonexistent_card.webp`);
    ok(artMiss.status === 200 && (artMiss.headers.get('content-type') || '').includes('svg'), '缺失卡面返回 SVG 占位图');

    // 8) 404 兜底
    const miss = await fetch(`${BASE}/nope-404`);
    ok(miss.status === 404, '未知静态路径返回 404');

    // 9) SoloStone 模型决策桥接：真实候选动作 / 评分 / 胜率 / 深度 / 宽度 / 推演数 / 耗时 / 理由
    const bridgeReq = {
      acting: 'player',
      turn: 3,
      step: 4,
      obs: {
        self: {
          heroClass: 'MAGE', hp: 28, armor: 0, mana: 3, baseMana: 3, handCount: 2, deckCount: 25, secretCount: 0,
          board: [], hand: [{ id: 'CS2_179', name: "Sen'jin Shieldmasta", cost: 4, type: 'MINION', atk: 3, health: 5 }],
        },
        opponent: {
          heroClass: 'WARRIOR', hp: 30, armor: 0, mana: 0, baseMana: 0, handCount: 4, deckCount: 26, secretCount: 0, board: [],
        },
      },
      legal: [
        { type: 'PLAY_CARD', sourceId: 'CS2_179', sourceName: "Sen'jin Shieldmasta", targetId: null, targetName: null },
        { type: 'END_TURN', sourceId: null, sourceName: null, targetId: null, targetName: null },
      ],
    };
    const bridge = scoreRequest(bridgeReq);
    const bd = bridge.decision;
    ok(Number.isInteger(bridge.index) && bridge.index >= 0 && bridge.index < 2, '模型桥接返回合法动作下标');
    ok(bd.candidates.length === 2 && bd.width === 2 && bd.depth === 1 && bd.rollouts === 2 && bd.elapsedMs >= 1, '决策含真实宽度 / 深度 / 推演数 / 耗时');
    ok(bd.candidates.every((c) => typeof c.score === 'number' && c.winrate >= 0 && c.winrate <= 1 && c.rollouts >= 1 && c.action), '每个候选含动作类型 / 评分 / 胜率 / 推演数');
    ok(typeof bd.reason === 'string' && bd.reason.length > 0 && typeof bd.weightsVersion === 'string' && bd.candidates[0].score >= bd.candidates[1].score, '决策含理由、权重版本且候选按评分降序');

    // ============ v7.3 精选对局池（showcase） ============
    // 10) 精选池列表结构
    const scInit = await fetch(`${BASE}/api/showcase`);
    const scInitJson = await scInit.json();
    ok(scInit.status === 200 && Array.isArray(scInitJson.items) && typeof scInitJson.total === 'number' && scInitJson.page === 1 && scInitJson.pageSize === 20, 'GET /api/showcase 返回 {total,page,pageSize,items} 分页结构');

    // 11) 完整回放入库（含候选评分/后验 Top-K/熵/85% 触发/预测 30 张），并内嵌隐藏字段验证掩码
    const sg = 'showcase-game-001';
    const sgEvents = [
      {
        kind: 'snapshot', gameId: sg,
        snapshot: { turn: 3, active: 'player', players: {
          player: { heroName: '萨尔', hand: [{ cardId: 'hs_core_yop_001', name: '愤怒的小鸡', cost: 1, text: '冲锋' }] },
          enemy: {
            heroName: '伊利丹',
            hand: [{ cardId: 'hs_leak_901', name: '深渊吼叫兽', cost: 4, text: '隐藏' }],
            deck: [{ cardId: 'hs_leak_902', name: '寒冰箭改', cost: 2 }],
            secrets: [{ cardId: 'hs_leak_903', name: '寒冰屏障改', cost: 3 }],
            heroCard: { cardId: 'hs_leak_904', name: '英雄牌改' },
            quests: [{ cardId: 'hs_leak_905', name: '任务改' }],
          },
        } },
        truth: { opponentDeck: ['hs_leak_901'], opponentHand: ['hs_leak_901'] },
      },
      {
        kind: 'decision', gameId: sg, acting: 'player', turn: 3, step: 1,
        bestText: '打出愤怒的小鸡',
        candidates: [{ action: 'PLAY_CARD', name: '愤怒的小鸡', target: null, score: 0.72, winrate: 0.61, rollouts: 2, depth: 1, elapsedMs: 3 }],
        winrate: 0.61, depth: 1, width: 2, rollouts: 2, elapsedMs: 3, reason: '场攻领先，施压。', weightsVersion: 'v6.5',
      },
      {
        kind: 'intel', gameId: sg,
        intel: {
          heroId: 'demonhunter', summary: '后验：任务恶魔猎手 88%',
          topDecks: [{ deckId: 'd1', name: '任务恶魔猎手', archetype: 'control', probability: 0.88 }],
          confidence: 0.88, entropy: 1.2, unknownMass: 0.12,
          keyThreats: [{ cardId: 'hs_core_yop_001', name: '小精灵', copies: 1 }],
          fullDeckPrediction: [{ cardId: 'hs_core_yop_001', name: '愤怒的小鸡', cost: 1 }],
          threshold85: true, observed: [],
        },
      },
      { kind: 'gameend', gameId: sg, winner: 'player', turn: 5, steps: 8 },
    ];
    const sgMeta = {
      id: sg,
      playerHero: '萨尔', enemyHero: '伊利丹', playerClass: 'shaman', enemyClass: 'demonhunter',
      playerDeck: '风暴萨满', enemyDeck: '任务恶魔猎手', opponentType: 'random',
      winner: 'player', turns: 5, steps: 8, tags: ['lethal', 'high-confidence'], seed: 4242, gameIndex: 0,
    };
    const sgPost = await fetch(`${BASE}/api/showcase/ingest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ meta: sgMeta, events: sgEvents }) });
    ok(sgPost.status === 200, 'POST /api/showcase/ingest 接收完整对局');

    const sgRead = await fetch(`${BASE}/api/showcase/${sg}`);
    const sgJson = await sgRead.json();
    ok(sgRead.status === 200 && Array.isArray(sgJson.events) && sgJson.events.length >= 4, '/api/showcase/:id 返回完整回放事件序列');
    const sgDec = sgJson.events.find((e) => e.kind === 'decision');
    ok(sgDec && sgDec.candidates.length === 1 && typeof sgDec.candidates[0].score === 'number' && typeof sgDec.candidates[0].winrate === 'number' && sgDec.candidates[0].depth === 1 && sgDec.candidates[0].rollouts >= 1 && sgDec.candidates[0].elapsedMs >= 1 && typeof sgDec.reason === 'string', '回放决策含评分/胜率/深度/推演数/耗时/理由');
    ok(sgDec.width === 2 && sgDec.rollouts === 2 && typeof sgDec.winrate === 'number' && sgDec.weightsVersion === 'v6.5', '回放决策含宽度/推演数/胜率/权重版本');
    const sgIntel = sgJson.events.find((e) => e.kind === 'intel');
    ok(sgIntel && sgIntel.intel.topDecks.length === 1 && typeof sgIntel.intel.confidence === 'number' && typeof sgIntel.intel.entropy === 'number' && Array.isArray(sgIntel.intel.fullDeckPrediction) && sgIntel.intel.threshold85 === true, '回放后验含 Top-K/置信/熵/预测 30 张/85% 触发');
    ok(sgJson.meta.enemyDeck === '任务恶魔猎手' && sgJson.meta.playerDeck === '风暴萨满', '回放元信息含双方牌组名');

    // 12) 隐藏信息泄漏断言：对手手牌/牌库/奥秘身份/英雄牌/任务/truth 不得出现在精选回放中
    const sgText = JSON.stringify(sgJson.events);
    const scForbidden = ['hs_leak_901', '深渊吼叫兽', 'hs_leak_902', '寒冰箭改', 'hs_leak_903', '寒冰屏障改', 'hs_leak_904', '英雄牌改', 'hs_leak_905', '任务改', 'opponentDeck', 'opponentHand', 'truth'];
    ok(!scForbidden.some((s) => sgText.includes(s)), '精选回放不含对手手牌/牌库/奥秘身份/英雄牌/任务或 truth');
    const scEnemy = sgJson.events.map((l) => l.snapshot?.players?.enemy).filter(Boolean)[0];
    ok(scEnemy && scEnemy.handCount === 1 && Array.isArray(scEnemy.hand) && scEnemy.hand.length === 0, '精选回放对手手牌只保留张数');
    ok(scEnemy.deckCount === 1 && !('deck' in scEnemy), '精选回放对手牌库只保留张数');
    ok(scEnemy.secretCount === 1 && (!scEnemy.secrets || scEnemy.secrets.length === 0), '精选回放对手奥秘只保留数量');

    // 13) 筛选 + 分页（在容量灌满前对 sg 生效）
    const fRes = await fetch(`${BASE}/api/showcase?result=player&class=shaman&opponent=random&tag=lethal`);
    const fResJson = await fRes.json();
    ok(fRes.status === 200 && fResJson.items.length >= 1 && fResJson.items.some((m) => m.id === sg) && fResJson.items.every((m) => m.winner === 'player' && m.playerClass === 'shaman' && m.opponentType === 'random' && m.tags.includes('lethal')), '按胜负/职业/对手类型/标签筛选生效');
    const page2 = await fetch(`${BASE}/api/showcase?page=2&pageSize=5`);
    const page2Json = await page2.json();
    ok(page2.status === 200 && page2Json.page === 2 && page2Json.pageSize === 5 && page2Json.items.length <= 5, '分页 page/pageSize 生效');

    // 14) 容量上限 1000 + 滚动淘汰最低分旧局
    const cap = 1000;
    const mkMeta = (id, score, winner) => ({ id, winner, turns: 12, steps: 30, tags: ['long-game'], score, playerHero: 'P' + id, enemyHero: 'E' + id, playerClass: 'shaman', enemyClass: 'mage', playerDeck: 'D' + id, enemyDeck: 'D' + id, opponentType: 'greedy', seed: Number(id.replace(/\D/g, '')) || 1 });
    const addMany = async (prefix, n, score, winner = 'player') => {
      const ids = [];
      for (let i = 0; i < n; i++) {
        const id = `${prefix}-${i}`;
        const r = await fetch(`${BASE}/api/showcase/ingest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ meta: mkMeta(id, score, winner), events: [] }) });
        ids.push({ id, body: await r.json() });
      }
      return ids;
    };
    const batchA = await addMany('capA', cap, 100); // 灌满 1000 池（低分 sg 被淘汰）
    const batchB = await addMany('capB', 5, 50);   // 低于池内最低分：应被拒绝
    const batchC = await addMany('capC', 1, 200);   // 高分：应淘汰一个 A
    const health = await (await fetch(`${BASE}/healthz`)).json();
    ok(health.showcase.size === cap, `精选池容量上限 ${cap}（当前 size=${health.showcase.size}）`);
    ok(batchB.every((x) => x.body.added === false), '低于池内最低分的新局被淘汰（拒绝入池）');
    ok(batchC[0].body.added === true && batchA.some((x) => x.id === batchC[0].body.evicted), '高分新局入池并淘汰一个最低分旧局');
    const bMissing = await Promise.all(batchB.map(async (x) => (await fetch(`${BASE}/api/showcase/${x.id}`)).status === 404));
    ok(bMissing.every(Boolean), '被淘汰的低分旧局直接读取为 404');
    const cRead = await fetch(`${BASE}/api/showcase/${batchC[0].id}`);
    ok(cRead.status === 200, '高分新局直接读取 200 保留在池中');

    // 15) 进步追踪 /api/progress 聚合断言（字段存在 / 缺失降级 / 无隐藏泄漏）
    const progRes = await fetch(`${BASE}/api/progress`);
    ok(progRes.status === 200, 'GET /api/progress 200');
    const prog = await progRes.json();
    ok(prog && typeof prog.generatedAt === 'string' && prog.sources && prog.weights && prog.phase && prog.winrate && prog.elo && prog.belief && prog.search && Array.isArray(prog.milestones) && prog.opponents && prog.progress, 'progress 聚合块齐全（weights/phase/winrate/elo/belief/search/milestones/opponents/progress）');
    ok(prog.progress.targetGames === 100_000_000 && typeof prog.progress.totalGames === 'number' && prog.progress.totalGames >= 0, 'progress 含 100M 目标与累计局数');
    ok(prog.phase.current && typeof prog.phase.current.name === 'string' && prog.phase.hpBridge && typeof prog.phase.hpBridge.status === 'string', 'phase 含当前阶段与 HP 桥接状态（blocked 如实标注）');
    ok(prog.elo.current && typeof prog.elo.current.id === 'string' && typeof prog.elo.current.elo === 'number' && prog.elo.delta && typeof prog.elo.delta.note === 'string', 'elo 含当前榜节点与上一轮差值/基线注记');
    for (const m of prog.milestones) {
      ok(m.recognition && m.structure && m.delta && typeof m.delta.significance === 'string', `里程碑 M${m.milestone} 含识别/结构指标与显著性标注`);
    }
    ok(prog.winrate.source && typeof prog.winrate.games === 'number', 'winrate 标注来源口径');
    const progText = JSON.stringify(prog);
    const progForbidden = ['enemyHand', 'enemyDeck', 'enemySecrets', 'opponentHand', 'opponentTruth', 'heroCard', 'quests', '"truth"'];
    ok(!progForbidden.some((s) => progText.includes(s)), 'progress 聚合不含对手隐藏手牌/牌库/奥秘/英雄牌/任务/truth');
    // 缺失降级：progress 内任一数值字段允许为 null，不抛错
    ok(prog.progress.rollingGamesPerSec == null || typeof prog.progress.rollingGamesPerSec === 'number', '滚动 gps 缺失时降级为 null');

    // ============ v7.4 在线策略分布实时学习（policy-live） ============
    // 15a) 空数据容错：目录缺失/为空时仍 200，返回空结构，不崩溃
    const lpEmpty = await fetch(`${BASE}/api/live-policy`);
    const lpEmptyJson = await lpEmpty.json();
    ok(lpEmpty.status === 200 && lpEmptyJson && lpEmptyJson.schema && Array.isArray(lpEmptyJson.events) && lpEmptyJson.events.length === 0, 'GET /api/live-policy 空数据返回 200 空结构');
    ok(lpEmptyJson.status === null && lpEmptyJson.curve === null && lpEmptyJson.stats && lpEmptyJson.stats.winrate == null && lpEmptyJson.stats.games === 0, '空数据 status/curve 为 null，stats 降级为空局');
    ok(lpEmptyJson.gpu && lpEmptyJson.gpu.enabled === false && lpEmptyJson.gpu.utilizationPct == null, '空数据 gpu 降级为未启用/未采样');
    ok(lpEmptyJson.reanalysis && Array.isArray(lpEmptyJson.reanalysis.rounds) && lpEmptyJson.reanalysis.rounds.length === 0 && lpEmptyJson.reanalysis.pipeline && lpEmptyJson.reanalysis.pipeline.switchGames === 66_153_000, '空数据 reanalysis 空轮次但保留管线切换点');

    // 15b) 写入 fixture（按 G 约定 schema），验证字段完整 / limit / 对手分布 / 上升下降摘要
    const LP_DIR = path.join(TMP, 'live-policy');
    fs.mkdirSync(LP_DIR, { recursive: true });
    const opps = ['greedy', 'score', 'mcts', 'random'];
    const lpEvents = [];
    for (let i = 1; i <= 25; i++) {
      const win = i % 3 !== 0;
      lpEvents.push({
        schema: 'v7.4-live-policy-1', gameId: `lp-${i}`, ts: new Date(Date.now() - i * 1000).toISOString(),
        episode: i, opponent: opps[i % 4], winner: win ? 'player' : 'enemy',
        reward: 0.3 + i * 0.01 + (win ? 0.1 : -0.1), shaping: 0.05,
        rollingWinrate100: Math.min(1, 0.5 + i * 0.01), entropy: Math.max(0.2, 1.6 - i * 0.02),
        policyLoss: Math.max(0.2, 0.9 - i * 0.02), valueLoss: Math.max(0.2, 0.8 - i * 0.015),
        evalScore: 0.4 + i * 0.01, evalDelta: 0.01, weightsVersion: 'v7.4-live-r1', elapsedMs: 12 + (i % 5),
      });
    }
    fs.writeFileSync(path.join(LP_DIR, 'events.jsonl'), lpEvents.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
    fs.writeFileSync(path.join(LP_DIR, 'status.json'), JSON.stringify({ running: true, totalGames: 25, winrate: 0.68, gamesPerSec: 3.2, updateMsAvg: 14.5, lastEval: 0.64, curve: [{ episode: 1, winrate: 0.5 }] }), 'utf8');
    fs.writeFileSync(path.join(LP_DIR, 'curve.json'), JSON.stringify({ entries: [{ episode: 1, eval: 0.4 }, { episode: 25, eval: 0.65 }] }), 'utf8');
    fs.writeFileSync(path.join(LP_DIR, 'ablation.json'), JSON.stringify({ summary: '消融：去除策略熵正则后胜率回落。', cards: [{ name: '熵正则', winrate: 0.66, games: 25, delta: 0.04, note: '保持探索' }] }), 'utf8');

    // GPU 采样 fixture
    const GPU_DIR = path.join(TMP, 'env');
    fs.mkdirSync(GPU_DIR, { recursive: true });
    fs.writeFileSync(path.join(GPU_DIR, 'gpu-accel.json'), JSON.stringify({
      enabled: true, device: 'NVIDIA RTX 4060 Laptop', utilizationPct: 72, vramUsedMb: 5120, vramTotalMb: 8192, note: 'CUDA 在线采样',
    }), 'utf8');

    // 离线再分析 fixture（run-summary.json：3 轮 checkpoint + 门禁）
    const RA_DIR = path.join(TMP, 'reanalysis');
    fs.mkdirSync(RA_DIR, { recursive: true });
    fs.writeFileSync(path.join(RA_DIR, 'run-summary.json'), JSON.stringify({
      generatedAt: '2026-12-20T13:07:22.615Z',
      collection: { gamesPlayed: 50, decisions: 328, samples: 300, train: 240, holdout: 60 },
      search: { states: 300, totalMs: 1025, avgMsPerState: 3.42, visitsPerState: 8, childrenPerState: 7.3 },
      checkpoints: {
        'iter0-BC(behavior-onehot)': { metrics: { n: 60, policyTop1: 0.25, policyCE: 1.347, valueLogloss: 0.2679, KL_behavior_to_model: 1.347 } },
        'iter1-reanalysis(ra-soft)': { metrics: { n: 60, policyTop1: 0.2333, policyCE: 1.3207, valueLogloss: 0.2668, KL_behavior_to_model: 1.3471 } },
        'iter2-reanalysis(continued)': { metrics: { n: 60, policyTop1: 0.28, policyCE: 1.301, valueLogloss: 0.265, KL_behavior_to_model: 1.3472 } },
      },
      gate: {
        raVsGreedy: { games: 24, candWins: 0, baseWins: 24, draws: 0, winrate: 0 },
        raVsScore: { games: 24, candWins: 5, baseWins: 18, draws: 1, winrate: 0.208 },
      },
    }), 'utf8');

    const lpRes = await fetch(`${BASE}/api/live-policy`);
    const lp = await lpRes.json();
    ok(lpRes.status === 200 && lp.schema.version === 'v7.4-live-policy-1' && lp.status && lp.curve && Array.isArray(lp.events) && lp.ablation, 'GET /api/live-policy 返回 schema/status/curve/events/ablation 完整结构');
    const lpKeys = ['totalGames', 'games', 'wins', 'losses', 'winrate', 'ci95', 'rollingWinrate100', 'gamesPerSec', 'updateMsAvg', 'entropyAvg', 'policyLossAvg', 'valueLossAvg', 'lastEval', 'evalDelta', 'evalDeltaBase', 'weightsVersion', 'opponents', 'recentUps', 'recentDowns', 'limit', 'eventsCount'];
    ok(lpKeys.every((k) => k in lp.stats), `stats 字段齐全（${lpKeys.length} 项）`);
    ok(lp.stats.games === 25 && lp.stats.wins === 17 && lp.stats.losses === 8 && Math.abs(lp.stats.winrate - 0.68) < 1e-9, '胜率/胜负按 events 真实统计（17 胜 8 负）');
    ok(typeof lp.stats.ci95.lower === 'number' && typeof lp.stats.ci95.upper === 'number' && lp.stats.ci95.lower <= lp.stats.ci95.upper, 'Wilson 95% CI 区间合法');
    ok(lp.stats.gamesPerSec === 3.2 && lp.stats.updateMsAvg === 14.5 && lp.stats.lastEval === 0.64 && lp.stats.weightsVersion === 'v7.4-live-r1', '吞吐/更新耗时/评估分/权重版本取自 status 与末局事件');
    ok(Object.keys(lp.stats.opponents).length === 4 && Object.values(lp.stats.opponents).reduce((a, b) => a + b, 0) === 25, '对手分布按事件计数且合计等于局数');
    ok(Array.isArray(lp.stats.recentUps) && Array.isArray(lp.stats.recentDowns) && lp.stats.recentUps.length <= 3 && lp.stats.recentDowns.length <= 3, '最近上升/下降摘要各 ≤3 条');
    ok(lp.files.events && lp.files.events.mtime && lp.files.status && lp.files.curve && lp.files.ablation, 'files 标注各数据文件路径与 mtime');

    const lpLimit = await fetch(`${BASE}/api/live-policy?limit=10`);
    const lpLimitJson = await lpLimit.json();
    ok(lpLimit.status === 200 && lpLimitJson.stats.limit === 10 && lpLimitJson.events.length === 10 && lpLimitJson.stats.eventsCount === 10, '?limit=10 仅返回尾部 10 局且 stats.limit 生效');

    // 15c) SSE 携带 live-policy 快照；轮询接口不报错
    const lpMessages = await readSse(1500);
    ok(lpMessages.some((m) => m.type === 'live-policy' && m.data && m.data.stats && m.data.stats.games === 25), 'SSE 首条快照含 live-policy 聚合数据');

    // 15d) 前端面板包含新区块（HTML 静态断言）
    const lpPage = await fetch(`${BASE}/`);
    const lpPageText = await lpPage.text();
    ok(lpPageText.includes('livePolicyPanel') && lpPageText.includes('lpEvents') && lpPageText.includes('lpChart') && lpPageText.includes('lpGpu') && lpPageText.includes('lpDual') && lpPageText.includes('lpReanalysis') && lpPageText.includes('在线策略分布实时学习'), '进步追踪 tab 含在线策略学习 / GPU / 双轨 / 再分析区块 DOM');
    const lpJs = await fetch(`${BASE}/progress.js`);
    const lpJsText = await lpJs.text();
    ok(lpJsText.includes('/api/live-policy') && lpJsText.includes('renderLivePolicy') && lpJsText.includes('live-policy'), 'progress.js 接入 live-policy 轮询与 SSE 渲染');

    // 15e) 响应不含对手隐藏信息（手牌/牌库/奥秘/英雄牌/任务/truth）
    const lpText = JSON.stringify(lp);
    const lpForbidden = ['opponentHand', 'opponentDeck', 'opponentSecrets', 'enemyHand', 'enemyDeck', 'heroCard', 'quests', '"truth"'];
    ok(!lpForbidden.some((s) => lpText.includes(s)), 'live-policy 聚合不含对手隐藏手牌/牌库/奥秘/英雄牌/任务/truth');

    // 15f) GPU 采样字段完整
    const gpu = lp.gpu;
    ok(gpu && gpu.enabled === true && gpu.device === 'NVIDIA RTX 4060 Laptop' && gpu.utilizationPct === 72 && gpu.vramUsedMb === 5120 && gpu.vramTotalMb === 8192 && gpu.source, 'gpu 块含设备/利用率/显存/来源（缺失时降级未采样）');

    // 15g) 离线再分析：3 轮样本/CE/Top-1/价值 loss/ΔTop-1 + 门禁胜率 CI + 管线切换点
    const ra = lp.reanalysis;
    ok(ra && ra.source && ra.collection && ra.search && Array.isArray(ra.rounds) && Array.isArray(ra.gate), 'reanalysis 块含 collection/search/rounds/gate 结构');
    ok(ra.collection.samples === 300 && ra.collection.train === 240 && ra.collection.holdout === 60 && Math.abs(ra.search.avgMsPerState - 3.42) < 1e-9 && ra.search.totalMs === 1025, 'reanalysis 样本量/训练/留出/耗时取自 run-summary');
    ok(ra.rounds.length === 3 && ra.rounds.every((r) => r.n === 60 && typeof r.policyCE === 'number' && typeof r.policyTop1 === 'number' && typeof r.valueLoss === 'number'), '3 轮各含样本/CE/Top-1/价值 loss');
    ok(ra.rounds[0].top1Delta == null && Math.abs(ra.rounds[1].top1Delta - (0.2333 - 0.25)) < 1e-9 && Math.abs(ra.rounds[2].top1Delta - (0.28 - 0.2333)) < 1e-9, 'ΔTop-1 相对上一轮计算（首轮为 null）');
    ok(ra.gate.length === 2 && ra.gate.every((g) => typeof g.winrate === 'number' && g.ci95.lower != null && g.ci95.upper != null && g.ci95.lower <= g.ci95.upper), '门禁各对手含胜率与 Wilson 95% CI');
    ok(ra.pipeline && ra.pipeline.switchGames === 66_153_000 && ra.pipeline.id === 'v74-on-policy', '管线切换点 66,153,000 局 · pipeline=v74-on-policy');
    ok(lp.files.gpu && lp.files.reanalysis, 'files 标注 gpu 与 reanalysis 数据文件路径/mtime');

    // 15h) v7.6 三代训练 / L1 门禁 / 100M 进度聚合结构
    const v76 = lp.v76;
    ok(v76 && v76.runs && v76.runs.v1 && v76.runs.v2 && v76.runs.v3, 'v76 块含 v1/v2/v3 三代训练 run');
    ok(Array.isArray(v76.runs.v1.curve) && Array.isArray(v76.runs.v2.curve) && Array.isArray(v76.runs.v3.curve), '三代 run 均带 curve 数组（缺失降级为空）');
    const l1 = lp.l1;
    ok(l1 && Array.isArray(l1.rounds) && l1.levels && l1.levels.L1 && l1.levels.L2 && l1.levels.L3, 'l1 块含 rounds 与 L1/L2/L3 门禁状态');
    ok(l1.levels.L2.status === 'blocked' && l1.levels.L3.status === 'not-started', 'L2 标注 blocked、L3 标注 not-started');
    const t100 = lp.training100m;
    ok(t100 && t100.targetGames === 100_000_000 && typeof t100.totalGames === 'number' && (t100.rollingGamesPerSec == null || typeof t100.rollingGamesPerSec === 'number'), 'training100m 含 100M 目标/累计局数/吞吐（缺失降级 null）');

    // 15i) HP 保真 / HP 训练 / 开源 AI 对战：容错结构，缺失不伪造
    const hpFid = lp.hpFidelity;
    ok(hpFid && typeof hpFid.available === 'boolean' && typeof hpFid.source === 'string' &&
      ('grade' in hpFid) && ('replayConsistency' in hpFid) && ('fixtures' in hpFid) && ('failures' in hpFid) && ('updatedAt' in hpFid),
      'hpFidelity 含 grade/replayConsistency/fixtures/failures/updatedAt 字段（缺失降级 null）');
    const hpTrain = lp.hpTraining;
    ok(hpTrain && typeof hpTrain.available === 'boolean' && Array.isArray(hpTrain.weakDecks) &&
      ('trajectories' in hpTrain) && ('latestVsHp' in hpTrain), 'hpTraining 含 trajectories/weakDecks/latestVsHp（缺失降级空数组）');
    const openAi = lp.openAi;
    ok(openAi && typeof openAi.available === 'boolean' && Array.isArray(openAi.opponents), 'openAi 含 opponents 数组（缺失降级空数组）');
    ok(openAi.opponents.every((o) => ('id' in o) && ('wins' in o) && ('games' in o) && ('winrate' in o) && ('wilsonCI' in o) && ('elo' in o)),
      'openAi 对手字段 wins/games/winrate/wilsonCI/elo 齐全');
    ok(l1.levels.L2.label && l1.levels.L3.label, 'L2/L3 带等级名称（满血 HP / 理解力 vs HP）');

    const gatesPage = await fetch(`${BASE}/`);
    const gatesPageText = await gatesPage.text();
    ok(gatesPageText.includes('v76Gates') && gatesPageText.includes('v76Training'), '面板 DOM 含 v76 训练与门禁区块');

    // 16) 404 与旧接口不破坏
    const missSc = await fetch(`${BASE}/api/showcase/does-not-exist`);
    ok(missSc.status === 404, '未知精选回放返回 404');
    const oldStatus = await fetch(`${BASE}/api/status`);
    const oldReplays = await fetch(`${BASE}/api/replays`);
    const oldStrength = await fetch(`${BASE}/api/strength`);
    ok(oldStatus.status === 200 && oldReplays.status === 200 && Array.isArray(await oldReplays.json()), '旧 /api/status、/api/replays 不破坏');
    ok(oldStrength.status === 200, '旧 /api/strength 不破坏');
  } finally {
    child.kill();
    await sleep(200);
    fs.rmSync(TMP, { recursive: true, force: true });
  }

  console.log(`\n[monitor-test] 通过 ${pass} / ${pass + fail}`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
