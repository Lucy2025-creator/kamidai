// KAMIDAI v7.7 · 同构一致性测试（Python pointer 头 ↔ JS 模型前向比对）
//
// 流程：
//   1) 生成一小段合成轨迹 JSONL；
//   2) 调 Python 同构 PPO 训练（CPU），导出 policy-model.json（JS 可回灌）与 ref.json（同状态 Python 前向）；
//   3) JS 经桥接加载权重，在同一批状态上前向，比对 logits/probs/argmax/value；
//   4) 断言：argmax 全一致、logit 最大差 < 1e-3、prob 最大差 < 1e-3、value 最大差 < 1e-3；权重形状正确。
//
// 运行：node scripts/v77-iso-test.mjs
// 合规：不改 src/、expert-weights.js；不抢 GPU（Python 强制 CPU）。

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as C from './v75-common.mjs';
import * as Bridge from './v77-policy-bridge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = C.ROOT;
const PY_EXE = path.join(ROOT, '.tmp', 'torch-cuda-venv', 'Scripts', 'python.exe');
const PPO_SCRIPT = path.join(ROOT, 'training', 'v77', 'train', 'ppo_train.py');
const TMP_DIR = path.join(ROOT, '.tmp', 'v77-iso-test');

let pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log(`  PASS ${msg}`); }
  else { fail++; console.log(`  FAIL ${msg}`); }
}

function makeTrajectory() {
  const lines = [];
  const rng = (() => { let s = 7701; return () => { s = (s * 1103515245 + 12345) | 0; return ((s >>> 0) / 4294967296); }; })();
  for (let ep = 0; ep < 6; ep++) {
    const len = 8;
    for (let i = 0; i < len; i++) {
      const f = Array.from({ length: 20 }, () => +(rng() * 2 - 1).toFixed(4));
      const K = 4;
      const afs = Array.from({ length: K }, () => Array.from({ length: 16 }, () => +rng().toFixed(4)));
      const action = Math.floor(rng() * K);
      lines.push(JSON.stringify({
        episodeId: `ep-${ep}`, player: 'player', deckId: 'iso',
        obsFeatures: f, actionFeatures: afs, legalMask: afs.map(() => 1), action,
        oldLogp: -0.9, reward: i === len - 1 ? (ep % 2 ? 1 : 0) : 0,
        value: 0.5, done: i === len - 1,
      }));
    }
  }
  return lines.join('\n') + '\n';
}

function runPpo(trajPath, outDir, refPath) {
  return new Promise((resolve) => {
    const args = [PPO_SCRIPT, '--traj', trajPath, '--out', outDir, '--epochs', '2', '--batch-size', '16',
      '--device', 'cpu', '--policy-mode', 'ppo_bc', '--bc-coef', '0.5', '--lr', '1e-4',
      '--ref-out', refPath, '--round-tag', 'iso'];
    const child = spawn(PY_EXE, args, { cwd: ROOT, env: { ...process.env, TEMP: TMP_DIR, TMP: TMP_DIR }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '', stdout = '';
    child.stderr.on('data', (d) => { stderr += d; });
    child.stdout.on('data', (d) => { stdout += d; });
    child.on('close', (code) => resolve({ code, stderr, stdout }));
  });
}

async function main() {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const trajPath = path.join(TMP_DIR, 'iso.jsonl');
  const outDir = path.join(TMP_DIR, 'ckpt');
  const refPath = path.join(TMP_DIR, 'ref.json');
  fs.writeFileSync(trajPath, makeTrajectory(), 'utf8');

  console.log('[iso-test] 运行 Python 同构 PPO（CPU）…');
  const { code, stderr } = await runPpo(trajPath, outDir, refPath);
  ok(code === 0, `PPO 进程退出码 0（${code}）`);
  if (stderr) console.log('  stderr tail:', stderr.slice(-200));

  const modelJson = C.loadJson(path.join(outDir, 'policy-model.json'), null);
  const ref = C.loadJson(refPath, null);
  ok(!!modelJson, 'policy-model.json 已导出');
  ok(!!ref && Array.isArray(ref.states) && ref.states.length === 12, 'ref.json 含 12 条参考状态');

  if (!modelJson || !ref) { console.log(`\n[iso-test] 结果：PASS=${pass} FAIL=${fail}`); process.exit(fail ? 1 : 0); }

  // 权重形状校验
  const pm = modelJson.policyModel;
  ok(pm.stateDim === 20 && pm.actionDim === 16, '策略头 state/action 维 20/16');
  ok(pm.policy.W1.length === pm.hidden && pm.policy.W1[0].length === 36, `策略 W1 形状 H×36（H=${pm.hidden}）`);
  ok(pm.value.W1.length === pm.hidden && pm.value.W1[0].length === 20, '价值 W1 形状 H×20');
  ok(modelJson.vModel.w.length === 20, 'head20 权重 20 维');

  // JS 加载 Python 权重
  const model = Bridge.loadModelFromModelJson(modelJson);
  ok(!!model, 'JS 模型从 Python 权重加载成功');

  let argmaxMatch = 0, maxLogitDiff = 0, maxProbDiff = 0, maxValueDiff = 0;
  for (const st of ref.states) {
    const res = Bridge.forwardPolicy(model, st.f, st.afs);
    const v = Bridge.predictValue(model, st.f);
    const jsArg = res.probs.indexOf(Math.max(...res.probs));
    if (jsArg === st.argmax) argmaxMatch++;
    for (let k = 0; k < st.logits.length; k++) {
      maxLogitDiff = Math.max(maxLogitDiff, Math.abs(res.logits[k] - st.logits[k]));
      maxProbDiff = Math.max(maxProbDiff, Math.abs(res.probs[k] - st.probs[k]));
    }
    maxValueDiff = Math.max(maxValueDiff, Math.abs(v - st.value));
  }

  ok(argmaxMatch === ref.states.length, `argmax 全一致（${argmaxMatch}/${ref.states.length}）`);
  ok(maxLogitDiff < 1e-3, `logit 最大差 <1e-3（${maxLogitDiff.toExponential(2)}）`);
  ok(maxProbDiff < 1e-3, `prob 最大差 <1e-3（${maxProbDiff.toExponential(2)}）`);
  ok(maxValueDiff < 1e-3, `value 最大差 <1e-3（${maxValueDiff.toExponential(2)}）`);

  console.log(`\n[iso-test] 结果：PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('[iso-test] 错误:', e && e.stack || e); process.exit(1); });
