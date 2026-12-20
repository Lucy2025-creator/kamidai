// KAMIDAI v7.4-F · reanalysis 管线自检（scripts/v74-reanalysis-test.mjs）
//
// 校验：
//   1. dataset-audit.json：旧数据判定不可用；新 schema 100 局/6089 条完整且 0 泄漏。
//   2. dataset-v74.jsonl：字段完整、动作下标合法、所选动作与合法动作集一致、无隐藏字段。
//   3. run-summary.json：样本/搜索/检查点指标齐全且为有限数；门禁结果存在。
//   4. rounds.json：三轮迭代齐全、指标有限、权重存在、门禁 CI 齐全、GPU 探测存在。
//   5. curve.json / ablation.json：曲线与消融产物齐全。
// 退出码：0 全过；1 有失败项。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'training', 'v74', 'reanalysis');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const fail = [];
const ok = (cond, msg) => { if (cond) console.log(`  PASS ${msg}`); else { fail.push(msg); console.log(`  FAIL ${msg}`); } };

const FORBIDDEN = ['truth', 'opponentDeck', 'opponentHand', 'opponentDeckRemaining', 'enemyHand', 'enemyDeckRemaining'];

console.log('[test] dataset-audit.json');
const audit = readJson(path.join(DIR, 'dataset-audit.json'));
ok(audit.oldDataAudit.verdict.usableAsStrongPolicyRLData === false, '旧 100M 数据判定为不可直接用作强策略 RL 数据');
ok(audit.newDataset.valid === true, '新 schema 数据集校验通过');
ok(audit.newDataset.records === 6089 && audit.newDataset.games === 100, `新数据集 100 局 / 6089 条（实际 ${audit.newDataset.games} 局 / ${audit.newDataset.records} 条）`);
const c = audit.newDataset.checks;
ok(c.missingGameLink === 0 && c.actionIndexOutOfRange === 0 && c.chosenActionMismatch === 0 && c.missingRequiredField === 0, '动作链接/下标/所选动作一致性全部通过');
ok(c.leakageHits.length === 0 && c.perGameRecordMismatch.length === 0, '0 泄漏且每局记录数与对局元数据一致');

console.log('[test] dataset-v74.jsonl');
const lines = fs.readFileSync(path.join(DIR, 'dataset-v74.jsonl'), 'utf8').trim().split('\n').filter(Boolean);
ok(lines.length === 6089, `导出样本 6089 条（实际 ${lines.length}）`);
let badIdx = 0, badMatch = 0, leak = 0, missing = 0;
for (const l of lines) {
  const r = JSON.parse(l);
  if (!Number.isInteger(r.actionIndex) || r.actionIndex < 0 || r.actionIndex >= r.legalActions.length) badIdx++;
  if (JSON.stringify(r.chosenAction) !== JSON.stringify(r.legalActions[r.actionIndex])) badMatch++;
  const text = JSON.stringify(r);
  if (FORBIDDEN.some((k) => text.includes(k))) leak++;
  for (const k of ['gameId', 'decisionIndex', 'turn', 'playerSide', 'obs', 'targets']) if (r[k] === undefined) missing++;
}
ok(badIdx === 0, 'actionIndex 全部合法');
ok(badMatch === 0, 'chosenAction 与 legalActions[actionIndex] 一致');
ok(leak === 0, '导出样本无隐藏信息字段');
ok(missing === 0, '必填字段无缺失');

console.log('[test] run-summary.json');
const summary = readJson(path.join(DIR, 'run-summary.json'));
ok(summary.collection.samples === 300, `采样 300 状态（实际 ${summary.collection.samples}）`);
ok(summary.collection.train + summary.collection.holdout === summary.collection.samples, '训练/留出集划分合计等于样本数');
ok(summary.search.states === summary.collection.samples, '搜索状态数与样本数一致');
ok(summary.search.avgMsPerState > 0, `单状态搜索耗时正数（${summary.search.avgMsPerState} ms）`);
const finite = (x) => typeof x === 'number' && Number.isFinite(x);
for (const [name, cp] of Object.entries(summary.checkpoints)) {
  const m = cp.metrics;
  ok(m && ['policyTop1', 'policyCE', 'valueLogloss', 'KL_behavior_to_model'].every((k) => finite(m[k])), `${name} 指标齐全且为有限数`);
}
ok(summary.gate && summary.gate.raVsGreedy && summary.gate.raVsScore, '小样本对弈门禁结果存在');

console.log('[test] rounds.json（第 1→2→3 轮闭环）');
const rounds = readJson(path.join(DIR, 'rounds.json'));
ok(rounds.rounds.length === 3, `三轮迭代齐全（实际 ${rounds.rounds.length}）`);
for (const r of rounds.rounds) {
  const m = r.metrics;
  ok(m && ['policyTop1', 'policyCE', 'valueLogloss', 'KL_behavior_to_model'].every((k) => finite(m[k])), `round ${r.round} 指标齐全且为有限数`);
  ok(fs.existsSync(path.join(ROOT, r.weights)), `round ${r.round} 权重文件存在`);
  ok(r.gate.vsGreedy.wilsonCI95.length === 2 && finite(r.gate.vsGreedy.winrate), `round ${r.round} 门禁胜率 + Wilson CI 齐全`);
}
ok(rounds.gpu && (rounds.gpu.device === 'cpu' || rounds.gpu.device === 'cuda'), 'GPU/CPU 设备探测结果存在');
ok(rounds.archive.liveEventsRecords === 0 || rounds.archive.liveEventsRecords > 0, '归档/在线事件合并口径记录在案');

console.log('[test] curve.json / ablation.json');
const curve = readJson(path.join(DIR, 'curve.json'));
ok(Array.isArray(curve.rounds) && curve.rounds.length === 3, 'curve 含三轮曲线');
const ablation = readJson(path.join(DIR, 'ablation.json'));
ok(Array.isArray(ablation.rows) && ablation.rows.length >= 3, '消融行（轮次推进 / GPU-CPU / 搜索预算）齐全');

console.log('');
if (fail.length) { console.log(`[test] 失败 ${fail.length} 项：`); fail.forEach((f) => console.log(`  - ${f}`)); process.exit(1); }
console.log('[test] 全部自检通过 ✔');
