// KAMIDAI v7.4 · 辅助面板自动化测试
// 运行: node assistant/test.mjs
// 覆盖: 服务启动 / 状态 / 推理建议 / 权重注册表 / 手动修正 / 低置信回退 /
//       权重热切换 / 禁操作类代码静态扫描 / 隐藏信息泄漏断言。

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSISTANT_DIR = __dirname;
const ROOT = path.resolve(ASSISTANT_DIR, '..');

const PORT = Number(process.env.KAMIDAI_ASSISTANT_PORT || 5196);
process.env.KAMIDAI_ASSISTANT_PORT = String(PORT);

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed += 1; console.log(`  ✓ ${name}`); }
  else { failed += 1; console.error(`  ✗ ${name}`, extra ?? ''); }
}

async function api(base, route, opts = {}) {
  const res = await fetch(base + route, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

// ---- 合规静态扫描：禁止任何操作游戏 / 注入 / 读内存类 API 或关键字 ----
const FORBIDDEN = [
  'SetCursorPos', 'mouse_event', 'SendInput', 'keybd_event',
  'WriteProcessMemory', 'ReadProcessMemory', 'CreateRemoteThread',
  'NtWriteVirtualMemory', 'NtReadVirtualMemory', 'keydown', 'keyup',
  'mousedown', 'injectDll', 'process.memory', 'memory.read', 'autoPlay',
];

function scanSources() {
  const exts = new Set(['.mjs', '.js', '.py']);
  const hits = [];
  const SKIP_FILES = new Set(['test.mjs', 'shot.mjs']);
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) { if (!['node_modules', '.tmp', 'samples'].includes(ent.name)) walk(p); continue; }
      if (SKIP_FILES.has(ent.name)) continue;
      if (!exts.has(path.extname(ent.name))) continue;
      const text = fs.readFileSync(p, 'utf8');
      for (const tok of FORBIDDEN) {
        if (text.includes(tok)) hits.push(`${path.relative(ROOT, p)}: ${tok}`);
      }
    }
  };
  walk(ASSISTANT_DIR);
  return hits;
}

// ---- 隐藏信息泄漏断言：输出中不得出现对手手牌/牌库真值字段 ----
const LEAK_KEYS = new Set([
  'truth', 'opponentHand', 'opponentDeck', 'opponentDeckRemaining',
  'opponentHandIds', 'foeHand', 'foeDeck', 'opponentHandContent',
]);
function assertNoLeak(obj, pathStr = '') {
  const leaks = [];
  const walk = (o, p) => {
    if (!o || typeof o !== 'object') return;
    for (const k of Object.keys(o)) {
      if (LEAK_KEYS.has(k)) leaks.push(p + '.' + k);
      walk(o[k], p + '.' + k);
    }
  };
  walk(obj, pathStr);
  return leaks;
}

async function main() {
  console.log('[assistant-test] 启动服务…');
  const { start } = await import('./server.mjs');
  const server = await start(PORT);
  const base = `http://127.0.0.1:${PORT}`;

  try {
    // 1) 健康检查
    let r = await api(base, '/api/health');
    check('GET /api/health 返回 ok', r.body.ok === true && r.body.port === PORT);

    // 2) 样例截图端到端识别
    r = await api(base, '/api/recognize', { method: 'POST', body: JSON.stringify({ sample: 'board-trade.png' }) });
    check('POST /api/recognize 识别样例', r.status === 200 && r.body.state != null);
    const st = r.body.state;
    check('识别状态含双方局面', st.self && st.opponent && Array.isArray(st.opponent.board));
    check('识别置信度为 high/medium', ['high', 'medium'].includes(r.body.recognition.confidence));
    check('识别回退标记为 false', r.body.recognition.fallback === false);

    // 3) 推理建议：胜率 / 后验 / 30 张预测 / 动作表 / 指标
    r = await api(base, '/api/advice', { method: 'POST', body: JSON.stringify({ state: st }) });
    const adv = r.body;
    check('POST /api/advice 返回 200', r.status === 200);
    check('胜率含我方/对手与 95%CI', adv.winRate && typeof adv.winRate.self === 'number' && Array.isArray(adv.winRate.ci95.self));
    check('后验 Top-K 非空', Array.isArray(adv.belief.deckPosteriorTopK) && adv.belief.deckPosteriorTopK.length > 0);
    check('完整预测卡组 30 张', adv.belief.fullDeckPrediction.cards.length === 30);
    check('熵已输出', typeof adv.belief.entropy === 'number');
    check('动作表含评分/深度/耗时', adv.actions && adv.actions.count > 0 &&
      adv.actions.scored.every((a) => typeof a.score === 'number' && typeof adv.actions.searchDepth === 'number' && typeof adv.actions.latencyMs === 'number'));
    check('指标含斩杀线/下回合威胁/节奏', adv.metrics && adv.metrics.lethalLine && adv.metrics.opponentNextThreat && adv.metrics.tempo);
    check('缺数据动作类别标注为 null', Array.isArray(adv.unsupported) && adv.unsupported.every((u) => u.status === null));

    // 4) 权重注册表
    r = await api(base, '/api/weights');
    check('GET /api/weights 注册表 ≥2 个权重', r.body.registry.length >= 2);
    const defaultId = r.body.current;
    check('当前权重在注册表中', r.body.registry.some((w) => w.id === defaultId));
    const alt = r.body.registry.find((w) => w.id !== defaultId);
    check('存在可切换的候选权重', !!alt);

    // 5) 权重热切换
    r = await api(base, '/api/weights/select', { method: 'POST', body: JSON.stringify({ id: alt.id }) });
    check('POST /api/weights/select 切换成功', r.status === 200 && r.body.current === alt.id);
    r = await api(base, '/api/weights');
    check('切换后当前权重已更新', r.body.current === alt.id);
    r = await api(base, '/api/advice', { method: 'POST', body: JSON.stringify({ state: st }) });
    check('新权重写入 advice.weights', r.body.weights && r.body.weights.id === alt.id);
    r = await api(base, '/api/weights/select', { method: 'POST', body: JSON.stringify({ id: 'expert-v65' }) });
    check('切回默认权重成功', r.status === 200);

    // 6) 手动修正 JSON（深合并）
    r = await api(base, '/api/correct', { method: 'POST', body: JSON.stringify({ corrections: { opponent: { hp: 22, heroClass: 'mage' } } }) });
    check('POST /api/correct 应用修正', r.status === 200 && r.body.state.opponent.hp === 22 && r.body.manualCorrection === true);

    // 7) 低置信回退：无效 base64
    r = await api(base, '/api/recognize', { method: 'POST', body: JSON.stringify({ imageBase64: '!!!not-base64!!!' }) });
    check('坏图进入低置信回退', r.body.recognition.fallback === true && r.body.recognition.confidence === 'low');
    r = await api(base, '/api/recognize', { method: 'POST', body: JSON.stringify({ filePath: 'no/such/file.png' }) });
    check('缺失路径进入低置信回退', r.body.recognition.fallback === true);

    // 8) 隐藏信息泄漏断言（advice / state 全量遍历）
    const leaksAdvice = assertNoLeak(adv);
    check('advice 无隐藏信息字段', leaksAdvice.length === 0, leaksAdvice.join(', '));
    const leaksState = assertNoLeak(st);
    check('state 无隐藏信息字段', leaksState.length === 0, leaksState.join(', '));

    // 9) 合规静态扫描
    const hits = scanSources();
    check('禁操作类代码 0 命中', hits.length === 0, hits.join(' | '));

    // 10) 生成 demo.json 结果快照
    r = await api(base, '/api/demo');
    const demo = {
      schema: 'kamidai-v74-assistant-demo/1',
      generatedAt: new Date().toISOString(),
      state: r.body.state,
      recognition: r.body.recognition,
      advice: r.body.advice,
      compliance: '仅本地练习/复盘分析；不用于排位；不点击/注入/改内存/自动出牌；仅屏幕捕获+视觉识别。演示截图为合成模拟。',
    };
    const demoDir = path.join(ROOT, 'training/v74/assistant');
    fs.mkdirSync(demoDir, { recursive: true });
    fs.writeFileSync(path.join(demoDir, 'demo.json'), JSON.stringify(demo, null, 2));
    check('demo.json 已写入 training/v74/assistant/', fs.existsSync(path.join(demoDir, 'demo.json')));
  } finally {
    server.close();
  }

  console.log(`\n[assistant-test] 通过 ${passed} / 失败 ${failed}`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
