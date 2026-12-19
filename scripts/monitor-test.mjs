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
    if (messages.length >= 2) break;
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
  ], { stdio: 'pipe' });

  child.stdout.on('data', (d) => process.stdout.write('[server] ' + d));
  child.stderr.on('data', (d) => process.stderr.write('[server-err] ' + d));

  try {
    const healthy = await waitHealthy();
    ok(healthy, 'monitor-server 在 5191 启动并响应 /healthz');

    // 1) 静态面板
    const page = await fetch(`${BASE}/`);
    const pageText = await page.text();
    ok(page.status === 200 && pageText.includes('KAMIDAI 实时监控面板'), 'GET / 返回监控面板 HTML');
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
  } finally {
    child.kill();
    await sleep(200);
    fs.rmSync(TMP, { recursive: true, force: true });
  }

  console.log(`\n[monitor-test] 通过 ${pass} / ${pass + fail}`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
