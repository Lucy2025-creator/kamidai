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
  let buf = '';
  while (Date.now() - t0 < ms) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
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

    // 15j) v7.8 看板字段：HP 目标 A、HP 闭环真实胜率、V77 训练、开源 AI ≥1000 局、数据 14.65M→20M
    ok(hpFid.targetGrade === 'A' && (hpFid.meetsTarget === true || hpFid.meetsTarget === false || hpFid.meetsTarget == null),
      'hpFidelity 标注目标 A 与是否达标（未达标不伪造）');
    const lh = hpTrain.latestVsHp;
    ok(lh === null || ('kind' in lh && 'modelClosedLoop' in lh && 'expertSanity' in lh && 'sampleSufficient' in lh && 'ourDecisions' in lh),
      'hpTraining.latestVsHp 区分 modelClosedLoop / expertSanity / 样本充足');
    ok(Array.isArray(hpTrain.closedLoopSeries) && hpTrain.closedLoopSeries.every((c) => 'modelClosedLoop' in c && 'expertSanity' in c && 'winrate' in c),
      'hpTraining.closedLoopSeries 含 r3/r4-best/r4-latest 闭环归属标记');
    ok(typeof hpTrain.caution === 'string' && hpTrain.caution.length > 0,
      'hpTraining 给出诚实提示，不把专家 sanity 当模型战绩');
    ok(hpTrain.closedLoopQualified === false, '当前模型闭环 17.50% 未达 65.23% 锚点，closedLoopQualified=false');
    ok(hpTrain.caution.includes('65.23%'), 'caution 标注 65.23% 锚点门槛');
    ok(/非统计显著|非显著/.test(hpTrain.caution || ''), 'caution 注明样本 240 局、CI 重叠、非统计显著');
    // 闭环序列：r3 / r4-best(修复前) / r4-latest / r4-best(修复后) + RL iter1/2/3/4/5
    ok(hpTrain.closedLoopSeries.length === 9, `闭环序列 9 条（4 基础 + 5 RL），当前 ${hpTrain.closedLoopSeries.length}`);
    const fix = hpTrain.closedLoopSeries.find((c) => /修复后/.test(c.tag || ''));
    ok(fix && fix.games === 120 && fix.wins === 17 && Math.abs(fix.winrate - 0.1417) < 1e-9 && fix.modelClosedLoop === true,
      'r4-best(修复后) 17/120 = 14.17%，归属模型闭环');
    const lh2 = hpTrain.latestVsHp;
    ok(lh2 && lh2.games === 240 && lh2.wins === 30 && Math.abs(lh2.winrate - 0.125) < 1e-9 && lh2.ourDecisions === 8145 && lh2.ourFailures === 0,
      'latestVsHp 为 RL iter5 30/240 = 12.50%，我方决策 8145、失败 0');
    ok(lh2 && lh2.wilson95 && Math.abs(lh2.wilson95.lower - 0.089) < 1e-3 && Math.abs(lh2.wilson95.upper - 0.1728) < 1e-3,
      'iter5 Wilson 95% CI [0.0890, 0.1728]');
    ok(Array.isArray(lh2?.matchups) && lh2.matchups.length === 6, 'iter5 分套战绩 6 个弱项牌组');
    const deckWr = Object.fromEntries(lh2.matchups.map((m) => [m.id, m.winrate]));
    ok(Math.abs(deckWr['ladder_wild_quest-druid'] - 0.15) < 1e-9 && Math.abs(deckWr['ladder_wild_quest-warlock'] - 0.3) < 1e-9 &&
      Math.abs(deckWr['ext_npc_npc-warrior-egg'] - 0.125) < 1e-9 && Math.abs(deckWr['solo_7'] - 0.05) < 1e-9 &&
      Math.abs(deckWr['starter_demonhunter'] - 0.1) < 1e-9 && Math.abs(deckWr['hist_053'] - 0.025) < 1e-9,
      '分套：druid 15.0% / warlock 30.0% / egg 12.5% / solo 5.0% / DH 10.0% / hist_053 2.5%（破零但下界 0.44% 非有效突破）');
    // best/部署建议：历史闭环胜率最高 = iter4 17.50%，与 latest iter5 分列
    const best = hpTrain.bestClosedLoop;
    ok(best && best.tag === 'RL iter4' && best.games === 240 && best.wins === 42 && Math.abs(best.winrate - 0.175) < 1e-9,
      'bestClosedLoop 独立保留 RL iter4 42/240 = 17.50%（历史最高权重）');
    // RL 迭代序列：iter1 14.17% / iter2 13.33% / iter3 13.96% / iter4 17.50% / iter5 12.50%
    ok(Array.isArray(hpTrain.rlIterations) && hpTrain.rlIterations.length === 5, 'hpTraining.rlIterations 含 iter1/2/3/4/5');
    const rl1 = hpTrain.rlIterations.find((r) => r.tag === 'RL iter1');
    const rl2 = hpTrain.rlIterations.find((r) => r.tag === 'RL iter2');
    const rl3 = hpTrain.rlIterations.find((r) => r.tag === 'RL iter3');
    const rl4 = hpTrain.rlIterations.find((r) => r.tag === 'RL iter4');
    const rl5 = hpTrain.rlIterations.find((r) => r.tag === 'RL iter5');
    ok(rl1 && rl1.games === 120 && Math.abs(rl1.winrate - 0.1417) < 1e-9, 'RL iter1 17/120 = 14.17%');
    ok(rl2 && rl2.games === 120 && Math.abs(rl2.winrate - 0.1333) < 1e-9, 'RL iter2 16/120 = 13.33%');
    ok(rl3 && rl3.games === 240 && Math.abs(rl3.winrate - 0.1396) < 1e-9 && rl3.daggerExamples === 400 && rl3.episodes === 137,
      'RL iter3 33/240 = 13.96%，DAgger 400 条 / 137 局');
    ok(rl4 && rl4.games === 240 && Math.abs(rl4.winrate - 0.175) < 1e-9 && rl4.daggerExamples === 2511 && rl4.daggerExamplesTotal === 4000 &&
      rl4.episodes === 720 && rl4.steps === 20340 && Math.abs(rl4.trainWinrate - 0.0528) < 1e-9 &&
      rl4.bcCoef === 0.15 && rl4.klRefCoef === 0.01 && rl4.valueLoss === 0.0089 && rl4.daggerValue === 0.0768,
      'RL iter4 42/240 = 17.50%（best）；训练 720 局 / 20,340 步 / 38 胜 682 负 5.28%；DAgger 载入 2511（磁盘 4000）；bc 0.15 / kl 0.01；valueLoss 0.0089 / daggerValue 0.0768');
    ok(rl5 && rl5.games === 240 && Math.abs(rl5.winrate - 0.125) < 1e-9 && rl5.episodes === 1600 && rl5.steps === 51227 &&
      Math.abs(rl5.trainWinrate - 0.0997) < 1e-9,
      'RL iter5 30/240 = 12.50%；训练 1600 局 / 51,227 步 / 159 胜 1440 负 1 平 9.97%');
    ok(hpTrain.latestRl && hpTrain.latestRl.tag === 'RL iter5', 'latestRl 指向 iter5');
    const vc = hpTrain.valueCalibration;
    ok(vc && vc.valMSE0 === 0.0524 && vc.valMSE === 0.0517 && vc.ece === 0.0458 && vc.examples === 6598,
      '纯价值校准 val MSE 0.0524→0.0517、ECE 0.0458（6,598 例）');
    // RL iter1 采集基线：非模型闭环战绩；iter1 闭环结果尚未产出
    const rc = hpTrain.rlIter1Collect;
    ok(rc && rc.available && rc.kind === 'baselineCollect' && rc.games === 60 && rc.wins === 3 && Math.abs(rc.winrate - 0.05) < 1e-9,
      'RL iter1 采集基线 3/60 = 5.00%，标注 baselineCollect 非模型战绩');

    // D) HP iter5：真闭环 240 局已落盘；latest=iter5 12.50%（回撤），best 保留 iter4 17.50%
    const i5 = hpTrain.iter5;
    ok(i5 && i5.closedLoopEvalLanded === true, 'HP iter5 真闭环评估已落盘，closedLoopEvalLanded=true');
    ok(i5.collect.length === 2, 'HP iter5 采集两条（hist_053 / starter_demonhunter）');
    const i5By = (id) => i5.collect.find((m) => m.deck === id);
    const i5Hist = i5By('hist_053'), i5Dh = i5By('starter_demonhunter');
    ok(i5Hist && i5Hist.games === 120 && i5Hist.wins === 1 && Math.abs(i5Hist.winrate - 0.0083) < 1e-9 &&
      i5Hist.wilsonCI.lower === 0.0015 && i5Hist.wilsonCI.upper === 0.0457,
      'iter5 采集 hist_053 1/120 = 0.83% [0.0015, 0.0457]');
    ok(i5Dh && i5Dh.games === 120 && i5Dh.wins === 7 && Math.abs(i5Dh.winrate - 0.0583) < 1e-9 &&
      i5Dh.wilsonCI.lower === 0.0285 && i5Dh.wilsonCI.upper === 0.1155,
      'iter5 采集 DH 7/120 = 5.83% [0.0285, 0.1155]');
    ok(i5.train && i5.train.episodes === 1600 && i5.train.steps === 51227 && i5.train.wins === 159 && i5.train.losses === 1440 &&
      i5.train.draws === 1 && Math.abs(i5.train.winrate - 0.0997) < 1e-9 && i5.train.epochs === 1 &&
      i5.train.bcCoef === 0.15 && i5.train.klRefCoef === 0.01,
      'iter5 训练 1600 局 / 51,227 步 / 159 胜 1440 负 1 平 9.97%，1 epoch，bc .15 / kl .01');
    ok(i5.note.includes('best') && i5.note.includes('iter4'), 'iter5 备注注明 latest 回撤、best/部署建议保留 iter4 17.50%');
    ok(hpTrain.caution.includes('回撤') && hpTrain.caution.includes('17.50%'), 'caution 标注较 best 17.50% 回撤 5.00pp、部署沿用 best');
    ok(rc && /非模型闭环战绩|不代表提升/.test(rc.note || ''), '采集基线备注不写成模型提升');
    // HP 保真：C# 运行时冒烟 + 旧口径对照分离
    const sm = hpFid.hostRuntimeSmoke;
    ok(sm && sm.available && sm.games === 2 && sm.exitCode === 0 && sm.hpFailures === 0,
      'HP 保真 C# 运行时冒烟 2 局 exit0、HP 失败 0');
    ok(hpFid.oldCaliberReference && typeof hpFid.oldCaliberReference === 'object',
      '旧口径参考与桥接保真分离保留');
    // HP 保真双口径：全通道 85.01 B，协议合规可达天花板 73.33；均 <90%，A 不可达；禁止混用
    ok(hpFid.reachableCeilingPct === 73.33 && hpFid.cleanConditionalAgreePct === 85.26,
      '可达天花板 73.33%（条件一致率 85.26%）与全通道 85.01% 分列');
    ok(Array.isArray(hpFid.blockedSlots) && hpFid.blockedSlots.join(',') === '84,85,86,87,88,95',
      'blocked 槽位 [84,85,86,87,88,95]');
    ok(hpFid.denseGap && hpFid.denseGap.unexplained === 2, 'dense 未解释置零 2');
    ok(hpFid.calibers && hpFid.calibers.fullChannel && hpFid.calibers.reachableChannel,
      'calibers 双口径落盘（full_channel / reachable_channel）');
    ok(hpFid.meetsTarget === false && hpFid.grade === 'B', '全通道 85.01% B，未达 A');
    const uct = openAi.opponents.find((o) => o.id === 'uct-strong');
    ok(uct && uct.status === 'completed' && uct.games === 1024 && uct.elo === 1412, 'uct-strong 已并入 6/6，Elo 1412');
    ok(openAi.pending.length === 0, 'openAi 无进行中对手');
    ok(openAi.targetGamesPerOpponent === 1024 && typeof openAi.totalGames === 'number' && typeof openAi.totalWins === 'number' &&
      ('progressPct' in openAi) && ('meetsTarget' in openAi) && Array.isArray(openAi.pending),
      'openAi 含每对手 1024 局目标、累计局数/进度、是否达标与进行中对手');
    ok(openAi.opponents.every((o) => o.status === 'running' || (o.wilsonCI && ('lower' in o.wilsonCI) && ('upper' in o.wilsonCI))),
      'openAi 完成对手 Wilson CI 归一为 {lower, upper}，进行中对手不计完成');
    const v77 = lp.v77Training;
    ok(v77 && typeof v77.available === 'boolean' && ('status' in v77) && ('live' in v77) && Array.isArray(v77.curve) && ('best' in v77),
      'v77Training 含 status/live/curve/best（缺失降级 null/空）');
    const v77L1 = lp.v77L1;
    ok(v77L1 && typeof v77L1.available === 'boolean' && ('winrate' in v77L1) && ('wilson95' in v77L1) && ('gate' in v77L1),
      'v77L1 含胜率/Wilson/gate（缺失降级 null）');
    if (v77L1.available) {
      ok(v77L1.games.wins === 418 && v77L1.games.losses === 686 && v77L1.winrate === 0.3786,
        'V77 L1 最新全量 418/686 = 37.86%');
      ok(v77L1.wilson95.lower === 0.3505 && v77L1.wilson95.upper === 0.4076, 'V77 L1 Wilson [0.3505, 0.4076]');
      ok(Math.abs(v77L1.pairedBootstrap95.meanDelta - (-0.2428)) < 1e-9 &&
        v77L1.pairedBootstrap95.ci95[0] === -0.2989 && v77L1.pairedBootstrap95.ci95[1] === -0.1866,
        'V77 L1 配对 Δ −0.2428 [−0.2989, −0.1866]');
      ok(v77L1.gate.decision === 'reject' && v77L1.games.failures === 0, 'V77 L1 gate reject、失败 0');
      const b4 = v77L1.before;
      ok(b4 && b4.games.wins === 405 && b4.games.losses === 699 && b4.winrate === 0.3668 && b4.gate.decision === 'reject',
        '保留修复前全量 405/699 = 36.68% reject 对照');
      const sub = v77L1.subset;
      ok(sub && sub.available && sub.games === 320 && sub.wins === 140 && Math.abs(sub.winrate - 0.4375) < 1e-9 && sub.referenceOnly === true,
        '20 套 320 局子集 140/320 = 43.75%，标注参考/偏斜混淆');
    }
    const ds = lp.dataset;
    ok(ds && ds.targetExamples === 20_000_000 && ('currentExamples' in ds) && ('gapExamples' in ds) && ('progressPct' in ds),
      'dataset 含 20M 目标、当前样本、缺口与进度（缺失降级 null）');
    ok(ds.teacherExamples === 12_667_256 && ds.teacherGames === 138_644 && ds.teacherFiles === 95,
      '教师集 12,667,256 例 / 138,644 局 / 95 npz');
    ok(ds.currentExamples === 22_895_099, `两库合计 22,895,099（当前 ${ds.currentExamples}）`);
    // PPO 在线闭环：round-11 训练/评测中，acceptedRef null，round-10 reject .3208
    const loop = lp.loop;
    const loopFile = JSON.parse(fs.readFileSync(path.join(ROOT, 'training', 'v77', 'loop', 'status.json'), 'utf8'));
    ok(loop && loop.available && loop.acceptedRef === null,
      'loop 可用、acceptedRef=null（未回灌）');
    ok(loop.gate && loop.gate.decision === 'reject' && loop.gate.atRound === loopFile.gate.atRound &&
      Math.abs(loop.gate.winrate - loopFile.gate.winrate) < 1e-9,
      `loop 门禁 reject，轮次/胜率与 status.json 一致（round ${loopFile.gate.atRound} · ${loopFile.gate.winrate}）`);
    ok(loop.gate && loop.gate.ci95[0] === loopFile.gate.ci95[0] && loop.gate.ci95[1] === loopFile.gate.ci95[1],
      'loop Δ CI 与 status.json 一致');
    ok(loop.base && loop.base.games === loopFile.base.games && loop.base.decisions === loopFile.base.decisions && loop.base.failures === 0,
      `loop 累计基线与 status.json 一致（${loopFile.base.games} 局 / ${loopFile.base.decisions} 决策 / 0 失败）`);
    // V77 L1 桥接修复 smoke：8 局小样本，不是最新全量
    if (v77L1.available && v77L1.smoke?.available) {
      const sk = v77L1.smoke;
      ok(sk.games === 8 && sk.wins === 4 && Math.abs(sk.winrate - 0.5) < 1e-9 && sk.smoke === true,
        'L1 桥接修复 smoke 4/8 = 50%，标注小样本、非最新全量');
      ok(/不计全量|小样本|最新全量/.test(sk.note || ''), 'smoke 备注明确不是最新全量结果');
    }

    // 100M 达成台账 + 里程碑协议口径
    ok(t100.totalGames === 100_000_000 && t100.running === false && t100.completedAt != null,
      '100M 已达成、running=false、completedAt 落盘');
    ok(t100.failures === 131 && t100.decisionSamples === 3_990_947_695 && t100.positionSamples === 1_178_394_273,
      '100M 失败 131、决策 3,990,947,695、局面 1,178,394,273');
    const ms100 = t100.milestone;
    ok(ms100 && ms100.reached === true && ms100.hiddenInformation === true && ms100.leakageCount === 0,
      '里程碑：SoloStone 真实隐藏信息 1 亿局达成，协议口径 0 泄漏');
    ok(ms100.leakCheckStatus === 'noRecordsToScan', '本轮 fast 仅聚合统计、无 obs-stream 逐局扫描');
    ok(ms100.gpsIdleRetest && Math.abs(ms100.gpsIdleRetest.meanGamesPerSec - 189.75) < 1e-9 && ms100.gpsIdleRetest.runs === 2,
      '空闲 JS 基准均值 189.75 g/s（2 次，口径不同不可直比）');
    ok(ms100.processExit && ms100.processExit.residualProcesses === 0, 'orchestrator+5 HsSim 全部退出、残留 0');

    // V77Net 接管 SoloStone 完整对局（Python 侧车只读推理，区别于旧 16 维 loop）
    const v77net = lp.v77net;
    ok(v77net && v77net.available && Array.isArray(v77net.opponents) && v77net.opponents.length === 3,
      'v77net 含 score/greedy/uct-strong 三对手各 96 局');
    const netBy = (id) => v77net.opponents.find((o) => o.id === id);
    const netScore = netBy('score'), netGreedy = netBy('greedy'), netUct = netBy('uct-strong');
    ok(netScore && netScore.wins === 40 && netScore.games === 96 && Math.abs(netScore.winrate - 0.4167) < 1e-9 &&
      netScore.wilsonCI.lower === 0.3231 && netScore.wilsonCI.upper === 0.5166,
      'V77Net score 40/96 = 41.67% Wilson [0.3231, 0.5166]');
    ok(netGreedy && netGreedy.wins === 41 && netGreedy.games === 96 && Math.abs(netGreedy.winrate - 0.4271) < 1e-9 &&
      netGreedy.wilsonCI.lower === 0.3328 && netGreedy.wilsonCI.upper === 0.5270,
      'V77Net greedy 41/96 = 42.71% Wilson [0.3328, 0.5270]');
    ok(netUct && netUct.wins === 50 && netUct.games === 96 && Math.abs(netUct.winrate - 0.5208) < 1e-9 &&
      netUct.wilsonCI.lower === 0.4220 && netUct.wilsonCI.upper === 0.6180,
      'V77Net uct-strong 50/96 = 52.08% Wilson [0.4220, 0.6180]');
    ok(v77net.opponents.every((o) => o.failures === 0 && o.bridgeErrors === 0), '三对手 0 失败 / 0 桥接错误');
    ok(v77net.audit && v77net.audit.decisions === 8338 && v77net.audit.handLeakCount === 0,
      'V77Net 审计 8338 决策、对手手牌泄漏 0');
    const netFc = v77net.finetuneCheck;
    ok(netFc && netFc.records === 8338 && netFc.valN === 1804 && Math.abs(netFc.valCE - 0.2429) < 1e-9 &&
      Math.abs(netFc.valTop1 - 0.9424) < 1e-9 && netFc.weightsWritten === false,
      '轨迹回报微调验证 val CE .2429 / Top-1 .9424，未写回权重');
    ok(v77net.trajectorySizeMB != null && Math.abs(v77net.trajectorySizeMB - 16.23) < 0.05, `轨迹约 16.23MB（实测 ${v77net.trajectorySizeMB}）`);

    // 开源 AI 规则校准 / 改进曲线 / 课程控制器
    const openSrc = lp.openSource;
    ok(openSrc && openSrc.available && openSrc.calibration && openSrc.improvementCurve && openSrc.curriculum,
      'openSource 含 calibration / improvementCurve / curriculum 三块');
    const cal = openSrc.calibration;
    ok(cal.mechanicsRows === 19 && cal.sampledKeyCards === 13 && cal.resolvedMismatches === 6 && cal.openMismatches === 0 && cal.blockedMismatches === 0 && cal.m6ComparedCards === 34,
      '规则校准 19 机制 + 13 抽样卡，6 项 resolved，open/blocked 不一致 0，M6 34 卡');
    ok(cal.m6Buckets && cal.m6Buckets.consistent === 9 && cal.m6Buckets.inconsistent === 0 && cal.m6Buckets.partial === 12 && cal.m6Buckets.notComparable === 13,
      'M6 逐卡对照：9 一致 / 0 不一致 / 12 部分可比 / 13 不可比（partial/notComparable ≠ 等价）');
    const engBy = (id) => cal.engineSmoke.find((e) => e.engine === id);
    const engTavern = engBy('TavernLab-HSsim'), engModern = engBy('SabberStone-Modern');
    ok(engTavern && engTavern.games === 1 && engTavern.completed === 1 && engTavern.decisions === 29 && engTavern.errors === 0,
      '主评测 TavernLab 1 局 29 决策 0 错误');
    ok(engModern && engModern.games === 1 && engModern.completed === 1 && engModern.decisions === 49 && engModern.errors === 0,
      '主评测 Modern 1 局 49 决策 0 错误');
    const imp = openSrc.improvementCurve;
    ok(imp.status?.postTrainingComplete === false && imp.status?.postTrainingGames === 0 && imp.points.length === 3,
      '改进曲线 postTrainingComplete=false、postTrainingGames=0，3 对手 v78-best 基线 1024');
    ok(imp.points.every((p) => p.baseline.n === 1024 && p.checkpoint.n === 64 && p.checkpoint.smallSample === true &&
      p.v78Baseline && p.v78Baseline.n === 1024 && p.v78Baseline.smallSample === false),
      '各对手旧基线 1024、检查点 64 小样本、v78-best 基线 1024 非小样本');
    const v78BaselineBy = (id) => imp.points.find((p) => p.opponent === id)?.v78Baseline;
    ok(v78BaselineBy('uct-strong') && Math.abs(v78BaselineBy('uct-strong').winrate - 0.3364) < 1e-9 &&
      v78BaselineBy('uct-strong').ci.lower === 0.3081 && v78BaselineBy('uct-strong').ci.upper === 0.3659,
      'v78-best 基线 uct-strong 33.64% [0.3081, 0.3659]');
    ok(v78BaselineBy('score') && Math.abs(v78BaselineBy('score').winrate - 0.373) < 1e-9 &&
      v78BaselineBy('score').ci.lower === 0.344 && v78BaselineBy('score').ci.upper === 0.4031,
      'v78-best 基线 score 37.30% [0.3440, 0.4031]');
    ok(v78BaselineBy('greedy') && Math.abs(v78BaselineBy('greedy').winrate - 0.4429) < 1e-9 &&
      v78BaselineBy('greedy').ci.lower === 0.4127 && v78BaselineBy('greedy').ci.upper === 0.4735,
      'v78-best 基线 greedy 44.29% [0.4127, 0.4735]');
    const cur = openSrc.curriculum;
    ok(cur.episodes === 6000 && cur.integrationLayer && cur.integrationLayer.notWired,
      '课程控制器 6000 episodes，采样/奖励/BC 接通但未接进 V77 梯度步（notWired）');

    // A) V77Net 真 RL 第二轮（round2；r1→r2 300 局前后复评；round1 96 局历史保留在 rl.round1）
    const rl = v77net.rl;
    ok(rl && rl.rlIteration === 2 && rl.significant === false && rl.qualified === false,
      'RL round2：rlIteration=2、significant=false、qualified=false');
    ok(rl.note.includes('两轮打通') && rl.note.includes('R2 有熵升/KL 逼近早停的偏离风险'),
      'RL 备注注明两轮打通、未检出显著提升及 R2 偏离风险');
    const ro = rl.rollout;
    ok(ro && ro.episodes === 6000 && ro.decisions === 179820 && ro.missingLogp === 0 && ro.handLeakCount === 0 && ro.opponents.length === 3,
      'R2 rollout 6000 episodes / 179,820 决策 / old-logp 缺失 0 / 手牌泄漏 0');
    const roBy = (id) => ro.opponents.find((o) => o.id === id);
    ok(roBy('score') && roBy('score').games === 2000 && Math.abs(roBy('score').winrate - 0.301) < 1e-9 &&
      roBy('score').wilsonCI.lower === 0.2813 && roBy('score').wilsonCI.upper === 0.3215,
      'R2 rollout score 30.10% [0.2813, 0.3215]');
    ok(roBy('greedy') && roBy('greedy').games === 2000 && Math.abs(roBy('greedy').winrate - 0.4085) < 1e-9 &&
      roBy('greedy').wilsonCI.lower === 0.3872 && roBy('greedy').wilsonCI.upper === 0.4302,
      'R2 rollout greedy 40.85% [0.3872, 0.4302]');
    ok(roBy('uct-strong') && roBy('uct-strong').games === 2000 && Math.abs(roBy('uct-strong').winrate - 0.2305) < 1e-9 &&
      roBy('uct-strong').wilsonCI.lower === 0.2126 && roBy('uct-strong').wilsonCI.upper === 0.2495,
      'R2 rollout uct-strong 23.05% [0.2126, 0.2495]');
    const curR2 = rl.curriculum;
    ok(curR2 && curR2.consumedConfig === 6000 && curR2.rewardStats.wins === 1880 && curR2.rewardStats.draws === 0 &&
      curR2.rewardStats.losses === 4120 && Math.abs(curR2.rewardStats.bonusTotal - 287.25) < 1e-6,
      'R2 课程实消费 6000 episodes · 奖励 胜 1880 / 平 0 / 负 4120 · bonus 287.25');
    const pp = rl.ppo;
    ok(pp && pp.records === 179820 && pp.train === 144172 && pp.val === 35648 && pp.config?.epochs === 6 &&
      pp.config?.valueTarget === 'lambda_return' && pp.config?.klStop === 0.08,
      'R2 PPO records 179,820 / train 144,172 / val 35,648 / 6 epochs / λ-return / KL 早停 0.08');
    const pp6 = pp.history[pp.history.length - 1];
    ok(pp6 && Math.abs(pp6.val.top1 - 0.8659) < 1e-9 && Math.abs(pp6.val.valueLogloss - 0.3648) < 1e-9 &&
      Math.abs(pp6.approxKL - 0.0826) < 1e-9 && Math.abs(pp6.entropy - 0.4253) < 1e-9,
      'R2 PPO 末轮 Top-1 .8659 / vLL .3648 / KL .0826 / 熵 .4253');
    const rk = rl.risk;
    ok(rk && Math.abs(rk.entropyFirst - 0.2946) < 1e-9 && Math.abs(rk.entropyLast - 0.4253) < 1e-9 &&
      Math.abs(rk.approxKLLast - 0.0826) < 1e-9 && rk.klStop === 0.08 && rk.klEarlyStopTriggered === true,
      'R2 偏离风险：熵 .2946→.4253、KL .0826≥早停 .08、ep6 触发');
    ok(rl.beforeAfter.labels?.before === 'r1' && rl.beforeAfter.labels?.after === 'r2', 'R2 前后标签 before=r1 / after=r2');
    const baBy = (id) => rl.beforeAfter.opponents.find((o) => o.id === id);
    const baScore = baBy('score'), baGreedy = baBy('greedy'), baUct = baBy('uct-strong');
    ok(baScore && baScore.before.wins === 96 && baScore.before.games === 300 && baScore.after.wins === 96 && baScore.after.games === 300 &&
      Math.abs(baScore.before.winrate - 0.32) < 1e-9 && Math.abs(baScore.after.winrate - 0.32) < 1e-9 &&
      baScore.deltaAfterMinusBefore === 0 && baScore.deltaWald95[0] === -0.0747 && baScore.deltaWald95[1] === 0.0747 &&
      baScore.significantAt05 === false, 'R2 BA score 32.00%→32.00% Δ0 CI [−7.47, 7.47]pp 跨 0 不显著');
    ok(baGreedy && baGreedy.before.wins === 130 && baGreedy.before.games === 300 && baGreedy.after.wins === 126 && baGreedy.after.games === 300 &&
      Math.abs(baGreedy.before.winrate - 0.4333) < 1e-9 && Math.abs(baGreedy.after.winrate - 0.42) < 1e-9 &&
      Math.abs(baGreedy.deltaAfterMinusBefore + 0.0133) < 1e-9 && baGreedy.deltaWald95[0] === -0.0924 && baGreedy.deltaWald95[1] === 0.0658 &&
      baGreedy.significantAt05 === false, 'R2 BA greedy 43.33%→42.00% Δ−1.33pp CI [−9.24, 6.58] 跨 0 不显著');
    ok(baUct && baUct.before.wins === 72 && baUct.before.games === 300 && baUct.after.wins === 71 && baUct.after.games === 300 &&
      Math.abs(baUct.before.winrate - 0.24) < 1e-9 && Math.abs(baUct.after.winrate - 0.2367) < 1e-9 &&
      Math.abs(baUct.deltaAfterMinusBefore + 0.0033) < 1e-9 && baUct.deltaWald95[0] === -0.0715 && baUct.deltaWald95[1] === 0.0649 &&
      baUct.significantAt05 === false, 'R2 BA uct-strong 24.00%→23.67% Δ−0.33pp CI [−7.15, 6.49] 跨 0 不显著');
    ok(rl.beforeAfter.opponents.every((o) => (o.before?.failures ?? 0) === 0 && (o.after?.failures ?? 0) === 0 &&
      (o.before?.bridgeErrors ?? 0) === 0 && (o.after?.bridgeErrors ?? 0) === 0),
      'R2 BA 三对手 0 失败 / 0 桥接错误 / 0 泄漏');
    // round1 历史 96 局保留（v78-best→r1），不与 R2 300 局混比
    const r1 = rl.round1;
    ok(r1 && r1.opponents.length === 3 && r1.ppo.records === 179518 && r1.ppo.train === 142135 && r1.ppo.val === 37383 &&
      r1.ppo.config?.epochs === 4, 'round1 历史 96 局块保留：PPO 179,518 / 142,135 / 37,383 / 4 epochs');
    const r1By = (id) => r1.opponents.find((o) => o.id === id);
    const r1Score = r1By('score'), r1Greedy = r1By('greedy'), r1Uct = r1By('uct-strong');
    ok(r1Score && Math.abs(r1Score.before.winrate - 0.4063) < 1e-9 && Math.abs(r1Score.after.winrate - 0.375) < 1e-9 &&
      r1Score.deltaWald95[0] === -0.1693 && r1Score.deltaWald95[1] === 0.1067 && r1Score.significantAt05 === false,
      'round1 score 40.63%→37.50% CI [−16.93, 10.67] 不显著');
    ok(r1Greedy && Math.abs(r1Greedy.before.winrate - 0.4479) < 1e-9 && Math.abs(r1Greedy.after.winrate - 0.4688) < 1e-9 &&
      r1Greedy.deltaWald95[0] === -0.12 && r1Greedy.deltaWald95[1] === 0.1618 && r1Greedy.significantAt05 === false,
      'round1 greedy 44.79%→46.88% CI [−12.00, 16.18] 不显著');
    ok(r1Uct && Math.abs(r1Uct.before.winrate - 0.375) < 1e-9 && Math.abs(r1Uct.after.winrate - 0.3646) < 1e-9 &&
      r1Uct.deltaWald95[0] === -0.147 && r1Uct.deltaWald95[1] === 0.1262 && r1Uct.significantAt05 === false,
      'round1 uct-strong 37.50%→36.46% CI [−14.70, 12.62] 不显著');
    ok(rl.evalR1?.tag === 'r1-300' && rl.evalR2?.tag === 'r2-300', '独立 evalR1/evalR2 300 局块落盘可读');
    const e2By = (id) => rl.evalR2.opponents.find((o) => o.id === id);
    ok(e2By('score') && e2By('score').wins === 96 && e2By('score').games === 300 && Math.abs(e2By('score').winrate - 0.32) < 1e-9 &&
      e2By('greedy').wins === 126 && Math.abs(e2By('greedy').winrate - 0.42) < 1e-9 &&
      e2By('uct-strong').wins === 71 && Math.abs(e2By('uct-strong').winrate - 0.2367) < 1e-9,
      'evalR2 300 局：score 96/300 32.00% · greedy 126/300 42.00% · uct 71/300 23.67%');

    // V77 v78 最终训练（completed）+ v78 L1 门禁 + data-v3 审计
    const v78tr = lp.v78Training;
    ok(v78tr && v78tr.available && v78tr.status === 'completed' && v78tr.running === false && v78tr.final === true,
      'v78Training 状态 completed/最终（非进行中）');
    ok(v78tr.live && v78tr.live.epoch === 2 && v78tr.live.targetEpoch === 2 && v78tr.curve.length === 2,
      'v78Training ep1/ep2 均落盘');
    ok(v78tr.params === 11_116_836 && v78tr.files === 234 && v78tr.totalExamplesApprox === 10_227_843 && v78tr.gamesApprox === 175_500,
      'v78 参数 11,116,836 · 234 片 / 10,227,843 行 / 175,500 局');
    const v78ep2 = v78tr.curve[1];
    ok(v78ep2 && Math.abs(v78ep2.val.CE - 0.328) < 1e-9 && Math.abs(v78ep2.val.top1 - 0.9916) < 1e-9 &&
      Math.abs(v78ep2.val.typeCE - 0.0052) < 1e-9 && Math.abs(v78ep2.val.typeTop1 - 0.998) < 1e-9 &&
      Math.abs(v78ep2.val.valueLogloss - 0.4181) < 1e-9,
      'v78 ep2 val CE .3280 / Top1 .9916 / typeCE .0052 / typeTop1 .9980 / vLL .4181');
    ok(v78tr.best && v78tr.best.epoch === 2 && Math.abs(v78tr.best.score - 0.53705) < 1e-9,
      'v78 best ep2 score 0.53705');
    // v78 L1 门禁：418/686 = 37.86% reject，与旧 ep3 持平、未提升
    const v78l1 = v78tr.l1;
    ok(v78l1 && v78l1.available && v78l1.games.valid === 1104 && v78l1.games.wins === 418 && v78l1.games.losses === 686 &&
      v78l1.games.failures === 0 && Math.abs(v78l1.winrate - 0.3786) < 1e-9,
      'v78 L1 418/686 = 37.86%、失败 0');
    ok(v78l1.wilson95.lower === 0.3505 && v78l1.wilson95.upper === 0.4076, 'v78 L1 Wilson [0.3505, 0.4076]');
    ok(Math.abs(v78l1.pairedBootstrap95.meanDelta - (-0.2428)) < 1e-9 &&
      v78l1.pairedBootstrap95.ci95[0] === -0.2989 && v78l1.pairedBootstrap95.ci95[1] === -0.1866,
      'v78 L1 配对 Δ −0.2428 [−0.2989, −0.1866]');
    ok(v78l1.gate.decision === 'reject', 'v78 L1 门禁 reject');
    ok(v78l1.sideSplit && Math.abs(v78l1.sideSplit.first.winrate - 0.433) < 1e-9 && Math.abs(v78l1.sideSplit.second.winrate - 0.3243) < 1e-9,
      'v78 L1 先手 43.30% / 后手 32.43%');
    ok(v78tr.comparison && v78tr.comparison.oldEp3Winrate === 0.3786 && Math.abs(v78tr.comparison.v78Winrate - 0.3786) < 1e-9 &&
      v78tr.comparison.delta === 0, 'v78 与旧 ep3 37.86% 持平、delta 0（未提升，非回归）');
    // data-v3 编码审计
    const v78da = v78tr.dataAudit;
    ok(v78da && v78da.shards === 234 && v78da.rows === 10_227_843 && v78da.games === 175_500 && v78da.globalWidth === 20 &&
      v78da.selfOtherPct === 0 && v78da.foeOtherPct === 0 && v78da.oovTokenCount === 0,
      'data-v3 234 片 / 10,227,843 行 / 175,500 局 · global 20 维 · self/foe OTHER 0% · OOV 0');
    ok(v78da.weaponRowsPct != null && Math.abs(v78da.weaponRowsPct - 14.1229) < 1e-9, 'data-v3 武器在场 14.12%');
    ok(v78da.activateLocationAction && v78da.activateLocationAction.zeroShot === true, 'ACTIVATE_LOCATION 零样本');
    ok(v78tr.rlStage && v78tr.rlStage.done === false && /old-logp|GAE/.test(v78tr.rlStage.note || ''),
      'RL 阶段未做：off-policy 轨迹缺 old-logp/GAE，如实标注');
    // v78Retrain 别名与 v78Training 同源
    ok(lp.v78Retrain && lp.v78Retrain.available === v78tr.available && lp.v78Retrain.l1?.gate?.decision === 'reject',
      'v78Retrain 区块与 v78Training 同源（保留旧 37.86/36.68 对照于 v77L1）');

    const gatesPage = await fetch(`${BASE}/`);
    const gatesPageText = await gatesPage.text();
    ok(gatesPageText.includes('v76Gates') && gatesPageText.includes('v76Training'), '面板 DOM 含 v76 训练与门禁区块');
    ok(gatesPageText.includes('v78Summary') && gatesPageText.includes('v78Card'), '面板 DOM 含 v7.8 状态卡');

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
