// KAMIDAI v74 · GPU / ONNX-RT 基准 Node 包装器（无第三方依赖）
//
// 定位：定位隔离 venv Python（.tmp/ort-dml-venv），转发参数给
// training/v74/gpu/bench.py，解析基准 JSON 并打印 CPU/DML 吞吐、延迟、加速比与 GPU 采样。
//
// 用法：
//   node scripts/v74-gpu-bench.mjs --batch 2048 --iters 60
//
// 退出码：0 基准成功；1 Python 启动失败 / JSON 解析失败 / 基准报错。

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const PY = path.join(ROOT, '.tmp', 'ort-dml-venv', 'Scripts', 'python.exe');
const BENCH = path.join(ROOT, 'training', 'v74', 'gpu', 'bench.py');

function fmtMs(x) { return x == null ? '—' : `${x} ms`; }
function fmtRate(x) { return x == null ? '—' : `${x.toLocaleString()} obs/s`; }

function main() {
  if (!fs.existsSync(PY)) {
    console.error(`[v74-bench] venv Python 不存在：${PY}`);
    process.exit(1);
  }
  if (!fs.existsSync(BENCH)) {
    console.error(`[v74-bench] 基准脚本不存在：${BENCH}`);
    process.exit(1);
  }

  const args = process.argv.slice(2);
  const res = spawnSync(PY, [BENCH, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 300000,
    env: { ...process.env, TEMP: path.join(ROOT, '.tmp'), TMP: path.join(ROOT, '.tmp') },
  });

  if (res.error) {
    console.error(`[v74-bench] 启动失败：${res.error.message}`);
    process.exit(1);
  }
  const out = (res.stdout || '').trim();
  const err = (res.stderr || '').trim();
  if (res.status !== 0) {
    console.error(`[v74-bench] 退出码 ${res.status}\n${err || out}`);
    process.exit(1);
  }

  // 取最后一段 JSON（bench.py 在 stdout 打印完整 JSON）
  let json = null;
  try {
    const start = out.indexOf('{');
    json = JSON.parse(out.slice(start));
  } catch (e) {
    console.error(`[v74-bench] JSON 解析失败：${e.message}\n${err || out}`);
    process.exit(1);
  }

  const { backends, gpu, dmlSpeedup, model, params } = json;
  console.log('=== KAMIDAI v74 GPU 基准 ===');
  console.log(`模型：${model.arch}（IR ${model.irVersion} / opset ${model.opset}）`);
  console.log(`参数：batch=${params.batch} iters=${params.iters} warmup=${params.warmup}`);
  console.log('');
  for (const [key, label] of [['cpu', 'CPU'], ['dml', 'DirectML']]) {
    const b = backends[key];
    if (!b) continue;
    console.log(`[${label}] provider=${b.providers.join(',')}`);
    console.log(`  均值 ${fmtMs(b.meanMs)}  p50 ${fmtMs(b.p50Ms)}  p95 ${fmtMs(b.p95Ms)}  最大 ${fmtMs(b.maxMs)}`);
    console.log(`  吞吐 ${fmtRate(b.obsPerSec)}`);
  }
  console.log('');
  console.log(`DML / CPU 加速比：${dmlSpeedup == null ? '—' : `${dmlSpeedup}×`}`);
  if (gpu && gpu.before) {
    console.log(`GPU 基线：利用率 ${gpu.before.util}%  显存 ${gpu.before.memMiB} MiB  温度 ${gpu.before.tempC}℃  功耗 ${gpu.before.powerW} W`);
  }
  if (gpu && gpu.during && gpu.during.samples) {
    console.log(`GPU 循环期间：均值 ${gpu.during.utilMean}%  峰值 ${gpu.during.utilMax}%  显存峰值 ${gpu.during.memMax} MiB（采样 ${gpu.during.samples} 次）`);
  }
  if (err) console.error(`[stderr] ${err.slice(0, 300)}`);
}

main();
