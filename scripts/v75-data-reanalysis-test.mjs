// KAMIDAI v7.5 · 数据管线 + GPU Reanalysis 验收测试（独立目录，不碰在途 fast pipeline）
//
// 验收项：
//   1. 数据落盘：dataset/games 原始文件存在；stats.json 局数/决策数/采样率/写盘开销/大小齐全；
//   2. 0 泄漏：audit.json clean=true、leakage hits=0；样本记录不含 truth/对手隐藏字段；
//   3. schema 完整：公开状态/合法动作/所选动作/胜负/回合/牌组字段齐全；
//   4. GPU reanalysis：summary/curve/weights-round{1,2,3}.pt|json/v75-reanalysis-weights.json 存在；
//      每轮指标含 Top-1、CE、value logloss、一致率与 bootstrap 95%CI；含 v74 基线对比；
//   5. 权重可加载：weights JSON 维度与配置一致，回灌接口文件结构完整。
//
// 用法：node scripts/v75-data-reanalysis-test.mjs
// 结果落盘：training/v75/reanalysis-gpu/test-result.json

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'training', 'v75', 'data');
const OUT_DIR = path.join(ROOT, 'training', 'v75', 'reanalysis-gpu');
const RAW_DIR = path.join(ROOT, '.tmp', 'v75-data');

function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } }
function readJsonl(p) {
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').trim().split('\n').filter(Boolean)
    .map((s) => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
}

const results = { checks: [], passed: 0, failed: 0 };
function check(name, ok, detail) {
  results.checks.push({ name, ok: !!ok, detail: detail ?? null });
  if (ok) results.passed++; else results.failed++;
}

// ---- 1. 数据落盘 ----
const stats = readJson(path.join(DATA_DIR, 'stats.json'));
const audit = readJson(path.join(DATA_DIR, 'audit.json'));
const schema = readJson(path.join(DATA_DIR, 'schema.json'));
const datasetPath = path.join(RAW_DIR, 'dataset-v75.jsonl');
const gamesPath = path.join(RAW_DIR, 'games-v75.jsonl');

check('stats.json 存在且含采集统计', !!stats && stats.collection && stats.write, Object.keys(stats?.collection || {}));
check('原始数据集文件存在', fs.existsSync(datasetPath), datasetPath);
check('逐局元数据文件存在', fs.existsSync(gamesPath), gamesPath);
if (stats?.collection) {
  check('局数 ≥2000', stats.collection.gamesPlayed >= 2000, `games=${stats.collection.gamesPlayed}`);
  check('决策数 > 0', stats.collection.decisions > 0, `decisions=${stats.collection.decisions}`);
  check('采样率已记录', typeof stats.collection.samplingRate === 'number', `rate=${stats.collection.samplingRate}`);
  check('写盘开销已记录', typeof stats.write?.writeMs === 'number', `writeMs=${stats.write?.writeMs}`);
  check('数据集大小已记录', typeof stats.write?.sizeBytes === 'number', `bytes=${stats.write?.sizeBytes}`);
}

// ---- 2. 0 泄漏 ----
check('audit.json clean=true', !!audit?.clean, `hits=${audit?.hitCount}`);
check('泄漏命中数为 0', (audit?.hitCount ?? 1) === 0, audit?.leakageHits?.slice(0, 5));
const FORBIDDEN = ['truth', 'opponentDeck', 'opponentHand', 'opponentDeckRemaining', 'opponentPlayed'];
const sample = readJsonl(path.join(DATA_DIR, 'sample-records.jsonl'));
let leakInSample = [];
for (const rec of sample) {
  for (const k of FORBIDDEN) if (k in rec || JSON.stringify(rec).includes(k)) leakInSample.push(`${rec.gameId}:${k}`);
}
check('小样本记录无 truth/隐藏字段', leakInSample.length === 0, leakInSample.slice(0, 5));

// ---- 3. schema 完整 ----
const REQUIRED = ['gameId', 'decisionIndex', 'turn', 'playerSide', 'actionIndex', 'chosenAction',
  'legalActions', 'obs', 'winner', 'winnerSide', 'turns', 'ourClass', 'oppClass'];
const rec0 = sample[0];
const missing = rec0 ? REQUIRED.filter((k) => !(k in rec0)) : REQUIRED;
check('记录必备字段齐全', missing.length === 0, missing);
check('schema.json 含隐藏信息合规清单', !!schema?.hiddenInfoCompliance?.length, `${schema?.hiddenInfoCompliance?.length} 条`);

// ---- 4. GPU reanalysis 产物 ----
const summary = readJson(path.join(OUT_DIR, 'summary.json'));
const curve = readJson(path.join(OUT_DIR, 'curve.json'));
check('summary.json 存在', !!summary);
check('curve.json 存在', !!curve);
check('含 v74 基线对比', !!summary?.baselineV74, summary?.baselineV74?.source);

const roundN = summary?.rounds?.length ?? 0;
check('三轮 reanalysis 已产出', roundN >= 3, `rounds=${roundN}`);

const METRICS = ['policyTop1', 'policyCE', 'valueLogloss', 'top1Agreement'];
for (const r of summary?.rounds || []) {
  const m = r.metrics || {};
  const missM = METRICS.filter((k) => typeof m[k] !== 'number');
  check(`round ${r.round} 指标齐全`, missM.length === 0, missM);
  check(`round ${r.round} 含 Top-1 bootstrap 95%CI`, Array.isArray(m.policyTop1CI95) && m.policyTop1CI95.length === 2, m.policyTop1CI95);
  check(`round ${r.round} 含 vLL bootstrap 95%CI`, Array.isArray(m.valueLoglossCI95) && m.valueLoglossCI95.length === 2, m.valueLoglossCI95);
  check(`round ${r.round} 权重 .pt 存在`, fs.existsSync(path.join(ROOT, r.weightsPt)), r.weightsPt);
  check(`round ${r.round} 权重 .json 存在`, fs.existsSync(path.join(ROOT, r.weightsJson)), r.weightsJson);
}

// ---- 5. 权重可加载 / 回灌接口 ----
const replay = readJson(path.join(OUT_DIR, 'v75-reanalysis-weights.json'));
check('回灌权重文件存在', !!replay?.weights);
if (replay?.weights) {
  const w = replay.weights;
  const encRows = w.stateEnc?.W1?.length;
  check('回灌权重状态编码维度一致', w.stateDim === 32 && encRows > 0, `stateDim=${w.stateDim} hidden=${encRows}`);
  check('回灌权重动作编码维度一致', w.actDim === 23 && w.actEnc?.W1?.length === encRows, `actDim=${w.actDim} hidden=${w.actEnc?.W1?.length}`);
  check('回灌文件含消费说明', !!replay.consumption?.policy, Object.keys(replay.consumption || {}));
}
check('GPU 利用率证据已写入 summary', !!summary?.gpu && typeof summary.gpu.utilMeanPct === 'number',
  `mean=${summary?.gpu?.utilMeanPct}% peak=${summary?.gpu?.utilPeakPct}%`);

// ---- 落盘 ----
results.finishedAt = new Date().toISOString();
results.ok = results.failed === 0;
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'test-result.json'), JSON.stringify(results, null, 2));
console.log(`[v75-test] passed=${results.passed} failed=${results.failed} ok=${results.ok}`);
if (!results.ok) process.exitCode = 2;
