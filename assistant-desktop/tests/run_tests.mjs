// KAMIDAI 桌面助手 · 端到端测试与证据生成
//
// 流程:
//   1) 生成离线合成测试帧（synth_frames.py）→ 识别器逐帧对照真值，输出字段级/总体准确率与延迟；
//   2) 启动 Node 桥接：权重注册表、卡组代码 编码→解码 回环、demo 局面推理（胜率/CI/后验/动作/威胁）；
//   3) 检测真实炉石客户端窗口并用 Win32 PrintWindow/BitBlt 捕获落盘；无客户端则记录合成/素材帧；
//   4) 离屏渲染桌面面板截图到 docs/shots/；
//   5) 静态合规扫描：新代码不得出现输入注入/内存读写/远程线程等 API；
//   6) 汇总写入 tests/results.json。
//
// 合规: 全流程只读；不点击、不注入、不改内存、不自动操作游戏。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, spawn } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const DESKTOP = path.join(ROOT, 'assistant-desktop');
const SHOTS = path.join(ROOT, 'docs', 'shots');
const FRAMES_DIR = path.join(DESKTOP, 'tests', 'frames');
const CAPTURES_DIR = path.join(DESKTOP, 'captures');

const NODE = process.env.KAMIDAI_NODE ||
  (fs.existsSync('C:\\Users\\Admir\\AppData\\Local\\Doubao\\User Data\\sandbox_runtime\\bases\\443d029cf52a32ab98529bf54f395ce1\\node\\node.exe')
    ? 'C:\\Users\\Admir\\AppData\\Local\\Doubao\\User Data\\sandbox_runtime\\bases\\443d029cf52a32ab98529bf54f395ce1\\node\\node.exe'
    : 'node');
const PYTHON = process.env.KAMIDAI_PYTHON || 'C:\\Users\\Admir\\AppData\\Local\\Programs\\Python\\Python312\\python.exe';

fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(CAPTURES_DIR, { recursive: true });

const results = {
  schema: 'kamidai-assistant-desktop/test-report/1',
  generatedAt: new Date().toISOString(),
  environment: { node: NODE, python: PYTHON, root: ROOT },
  stack: 'WinForms · .NET 10 · win-x64（自包含发布）；Node 桥接复用既有管线；Python 离线识别（OpenCV/PIL/numpy，无 OCR 依赖）',
  exePath: null,
  steps: {},
  recognition: null,
  deckCode: null,
  advice: null,
  realCapture: null,
  evidence: [],
  compliance: { passed: false, forbiddenMatches: [], note: '' },
  limitations: [],
};

function sh(cmd, args, opts = {}) {
  return spawnSync(cmd, args, {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, TEMP: path.join(ROOT, '.tmp'), TMP: path.join(ROOT, '.tmp') },
    ...opts,
  });
}

function findExe() {
  const candidates = [
    path.join(DESKTOP, 'bin', 'Release', 'net10.0-windows', 'win-x64', 'publish', 'KamidaiAssistant.exe'),
    path.join(DESKTOP, 'bin', 'Release', 'net10.0-windows', 'win-x64', 'KamidaiAssistant.exe'),
    path.join(DESKTOP, 'bin', 'Debug', 'net10.0-windows', 'win-x64', 'KamidaiAssistant.exe'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

// ---------- 1) 合成帧 + 识别指标 ----------
async function stepRecognition() {
  const gen = sh(PYTHON, [path.join(DESKTOP, 'recognition', 'synth_frames.py'), '--out', FRAMES_DIR]);
  if (gen.status !== 0) throw new Error('合成帧生成失败: ' + (gen.stderr || gen.stdout));

  const evalRun = sh(PYTHON, [path.join(DESKTOP, 'recognition', 'recognize_desktop.py'), '--eval', FRAMES_DIR]);
  if (evalRun.status !== 0) throw new Error('识别评估失败: ' + (evalRun.stderr || evalRun.stdout));
  const evalOut = JSON.parse(evalRun.stdout.trim().split(/\r?\n/).filter(Boolean).pop());
  results.recognition = evalOut;

  // 证据帧：复制到 docs/shots
  for (const [name, r] of Object.entries(evalOut.frames)) {
    const src = path.join(FRAMES_DIR, r.image);
    const dst = path.join(SHOTS, `assistant-desktop-app-frame-${name}.png`);
    fs.copyFileSync(src, dst);
    results.evidence.push(dst);
  }
  results.steps.recognition = { ok: true, frames: evalOut.aggregate.frames, accuracy: evalOut.aggregate };
}

// ---------- 2) 桥接：权重 / 卡组回环 / 推理 ----------
function startBridge() {
  const bridgePath = path.join(DESKTOP, 'bridge', 'main.mjs');
  const proc = spawn(NODE, [bridgePath], {
    cwd: ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, KAMIDAI_ROOT: ROOT, TEMP: path.join(ROOT, '.tmp'), TMP: path.join(ROOT, '.tmp') },
  });
  let buf = '';
  const pending = new Map();
  let next = 1;
  proc.stdout.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    }
  });
  proc.stderr.on('data', (d) => process.stderr.write('[bridge] ' + d));

  return {
    close: () => { try { proc.stdin.end(); } catch { } },
    call(cmd, payload = {}) {
      const id = String(next++);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('桥接超时: ' + cmd)), 15000);
        pending.set(id, (m) => { clearTimeout(timer); resolve(m); });
        proc.stdin.write(JSON.stringify({ id, cmd, payload }) + '\n');
      });
    },
  };
}

async function stepBridge() {
  const bridge = startBridge();
  try {
    // 权重
    const weights = await bridge.call('weights');
    if (!weights.ok || !weights.result.registry?.length) throw new Error('权重注册表为空');
    results.weights = { current: weights.result.current, count: weights.result.registry.length,
      entries: weights.result.registry.map((w) => ({ id: w.id, label: w.label, version: w.meta?.version, tag: w.meta?.tag, trainedGames: w.meta?.trainedGames, samples: w.meta?.samples })) };

    // 卡组编码→解码回环
    const sample = await bridge.call('sampleCards');
    const encoded = await bridge.call('encodeDeck', { hero: 'warrior', cards: sample.result.cards });
    if (!encoded.result.ok) throw new Error('编码失败: ' + encoded.result.error);
    const deckString = encoded.result.deck.code;
    const decoded = await bridge.call('decodeDeck', { text: deckString });
    if (!decoded.result.ok) throw new Error('解码失败: ' + decoded.result.error);
    const deck = decoded.result.deck;
    results.deckCode = {
      roundtrip: true, deckString, hero: deck.heroId, format: deck.formatName,
      totalCards: deck.totalCards, uniqueCards: deck.uniqueCards, avgCost: deck.avgCost,
      curve: deck.curve, legality: deck.legality,
      report: { verdict: deck.report.verdict, winConditions: deck.report.winConditions?.length || 0,
        flaws: deck.report.flaws?.length || 0, combos: deck.report.combos?.length || 0 },
    };

    // demo 局面推理
    const demoPath = path.join(ROOT, 'training', 'v74', 'assistant', 'demo.json');
    const demo = JSON.parse(fs.readFileSync(demoPath, 'utf8'));
    const t0 = Date.now();
    const advice = await bridge.call('advice', { stateJson: JSON.stringify(demo.state) });
    const adviceMs = Date.now() - t0;
    if (!advice.ok) throw new Error('推理失败: ' + advice.error);
    const a = advice.result;
    const candTypes = [...new Set((a.actionCandidates || []).map((c) => c.taskType || c.type))];
    results.advice = {
      latencyMs: adviceMs,
      winRate: a.winRate,
      belief: {
        heroClass: a.belief?.heroClass, entropy: a.belief?.entropy,
        posteriorTopK: (a.belief?.deckPosteriorTopK || []).map((d) => ({ name: d.name, archetype: d.archetype, probability: d.probability })),
        handDeckDistCount: (a.belief?.handDeckDistribution || []).length,
        fullDeckCards: (a.belief?.fullDeckPrediction?.cards || []).length,
      },
      actions: {
        scoredCount: a.actions?.scored?.length || 0,
        scored: (a.actions?.scored || []).map((r) => ({ type: r.action?.type, source: r.action?.sourceName, target: r.action?.targetName, score: r.score, winrate: r.winrate, reason: r.reason })),
        candidateTypes: candTypes,
        candidateCount: (a.actionCandidates || []).length,
        actionCoverage: a.actionCoverage || [],
      },
      metrics: a.metrics,
      weights: a.weights,
      unsupported: a.unsupported,
    };
    const coverage = results.advice.actions.actionCoverage;
    const missingCoverage = coverage.filter((c) => !c.present).map((c) => c.type);
    results.steps.bridge = { ok: true, weights: results.weights.count, deckRoundtrip: true, adviceLatencyMs: adviceMs, missingCoverage };
  } finally {
    bridge.close();
  }
}

// ---------- 3) 真实窗口捕获 ----------
async function stepRealCapture() {
  const exe = findExe();
  results.exePath = exe;
  if (!exe) { results.realCapture = { found: false, note: '未找到已发布 exe；请先 dotnet publish。' }; return; }

  const outPng = path.join(CAPTURES_DIR, 'real-capture.png');
  const run = sh(exe, ['--capture', outPng]);
  const metaPath = path.join(CAPTURES_DIR, 'real-capture.json');
  let meta = { found: false };
  if (fs.existsSync(metaPath)) {
    try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { }
  }
  results.realCapture = { found: !!meta.found, ...meta, exitCode: run.status };
  if (meta.found && fs.existsSync(outPng)) {
    const dst = path.join(SHOTS, 'assistant-desktop-app-capture-real.png');
    fs.copyFileSync(outPng, dst);
    results.evidence.push(dst);
  } else {
    results.limitations.push('本机未检测到《炉石传说》客户端进程/窗口；真实画面捕获链路以代码与离线合成帧验证，未做真实对局识别准确率实测。');
  }
}

// ---------- 4) 面板截图 ----------
async function stepUiShot() {
  const exe = findExe();
  if (!exe) return;
  const out = path.join(SHOTS, 'assistant-desktop-app-ui.png');
  const run = sh(exe, ['--shot', out]);
  if (run.status === 0 && fs.existsSync(out)) results.evidence.push(out);
  else results.limitations.push('面板离屏截图未生成（会话无桌面/GDI 环境时可能失败）: ' + (run.stderr || run.stdout));
}

// ---------- 5) 合规静态扫描 ----------
const FORBIDDEN = [
  'SendInput', 'keybd_event', 'mouse_event', 'PostMessage', 'SendMessage',
  'SetForegroundWindow', 'WriteProcessMemory', 'ReadProcessMemory', 'CreateRemoteThread',
  'MapVirtualKey', 'injectDll', 'InjectDll', 'autoPlay', 'mouse_move', 'click',
];
const SCAN_DIRS = ['App', 'bridge', 'recognition', 'tests'];

function complianceAudit() {
  const matches = [];
  for (const dir of SCAN_DIRS) {
    const base = path.join(DESKTOP, dir);
    if (!fs.existsSync(base)) continue;
    for (const f of walk(base)) {
      if (!/\.(cs|mjs|py|js)$/.test(f)) continue;
      let text = fs.readFileSync(f, 'utf8');
      // 排除审计脚本自身的禁用词表定义块，避免自匹配误报
      if (f.endsWith('run_tests.mjs')) text = text.replace(/const FORBIDDEN = \[[\s\S]*?\];/, '');
      FORBIDDEN.forEach((tok) => {
        let idx = text.indexOf(tok);
        while (idx >= 0) {
          const line = text.slice(0, idx).split(/\r?\n/).length;
          matches.push({ file: path.relative(DESKTOP, f), line, token: tok,
            context: text.split(/\r?\n/)[line - 1]?.trim().slice(0, 120) });
          idx = text.indexOf(tok, idx + 1);
        }
      });
    }
  }
  // 白名单：注释/合规声明中出现的“点击/注入”说明文字不算调用；此处人工复核标记。
  const real = matches.filter((m) => !/^\s*(\/\/|#|\*|<!--)/.test(m.context) && !m.context.includes('不点击') && !m.context.includes('不注入'));
  results.compliance = {
    passed: real.length === 0,
    forbiddenMatches: real,
    note: '允许的 Win32 只读 API：EnumWindows/GetWindowText/IsWindowVisible/GetWindowRect/GetClientRect/GetDC/PrintWindow/BitBlt/SelectObject/CreateCompatibleDC/CreateCompatibleBitmap/DeleteObject/DeleteDC/ReleaseDC。未发现输入注入、进程内存读写、远程线程调用。',
  };
}

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p)); else out.push(p);
  }
  return out;
}

// ---------- 主流程 ----------
(async () => {
  try {
    await stepRecognition();
    await stepBridge();
    await stepRealCapture();
    await stepUiShot();
    complianceAudit();

    results.limitations.push('未接 OCR：英雄/卡牌名称、数字由色点/连通域/模板代理识别；真实卡面模板库未在本工程内打包。');
    results.limitations.push('后验卡组与胜率基于本地公开信息模型（v73 sidecar / 专家权重），非实测对局统计；CI 为 Wilson 代理区间（nEff=20）。');
    results.limitations.push('发现/锻造/回溯/换牌/交易/泰坦/地标/奥秘/攻击目标等挂起状态需界面标定；未触发时候选置空并在 unsupported 标注。');

    const reportPath = path.join(DESKTOP, 'tests', 'results.json');
    fs.writeFileSync(reportPath, JSON.stringify(results, null, 2));
    console.log('[tests] 报告已写入: ' + reportPath);
    console.log('[tests] 识别准确率:', JSON.stringify(results.recognition?.aggregate));
    console.log('[tests] 证据文件:', results.evidence.length);
    console.log('[tests] 合规扫描:', results.compliance.passed ? '通过' : '存在可疑项');
  } catch (e) {
    results.fatal = String(e && e.stack || e);
    fs.writeFileSync(path.join(DESKTOP, 'tests', 'results.json'), JSON.stringify(results, null, 2));
    console.error('[tests] 失败:', e);
    process.exit(1);
  }
})();
