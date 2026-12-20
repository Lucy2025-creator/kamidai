// KAMIDAI v7.3 · GPU 探测脚本（sidecar 配套）
//
// 探测项：nvidia-smi（型号 / 显存 / 驱动 / 算力）、torch.cuda.is_available()、设备名；
// 无 GPU 或 torch 为 CPU 版时，在 gpu.json 中明确记录并给出 CPU 优化方案。
// 不安装重型依赖；侧车推理本身为纯 JS 轻量实现，GPU 仅作为未来价值头加速的可选项。
//
// 用法: node training/v73/sidecar/gpu-probe.mjs [--out <gpu.json>]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function runSafe(cmd, args) {
  try {
    return { ok: true, stdout: execFileSync(cmd, args, { encoding: 'utf8', timeout: 15000 }) };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
}

function probeNvidiaSmi() {
  const r = runSafe('nvidia-smi', [
    '--query-gpu=name,memory.total,driver_version,compute_cap',
    '--format=csv,noheader',
  ]);
  if (!r.ok) return { available: false, reason: r.error, gpus: [] };
  const gpus = r.stdout.split(/\r?\n/).filter(Boolean).map((line) => {
    const parts = line.split(',').map((s) => s.trim());
    return {
      name: parts[0] || null,
      memoryTotalMiB: parts[1] ? Number(parts[1].replace(/[^\d.]/g, '')) : null,
      driverVersion: parts[2] || null,
      computeCapability: parts[3] || null,
    };
  });
  return { available: gpus.length > 0, gpus };
}

function probeTorch() {
  const candidates = process.platform === 'win32'
    ? [
        'C:\\Users\\Admir\\AppData\\Local\\Programs\\Python\\Python312\\python.exe',
        'python',
        'python3',
      ]
    : ['python3', 'python'];
  const code = [
    'import json, sys',
    'try:',
    '    import torch',
    '    print(json.dumps({"version": torch.__version__, "cuda": torch.cuda.is_available(), "name": (torch.cuda.get_device_name(0) if torch.cuda.is_available() else None), "torchCuda": torch.version.cuda}))',
    'except Exception as e:',
    '    print(json.dumps({"unavailable": True, "error": str(e)}))',
  ].join('\n');
  let last = null;
  for (const py of candidates) {
    const r = runSafe(py, ['-c', code]);
    if (r.ok) {
      try {
        return JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
      } catch (e) {
        last = { available: false, reason: 'parse failed: ' + ((e && e.message) || e), raw: r.stdout };
      }
    } else {
      last = { available: false, reason: r.error };
    }
  }
  return last || { available: false, reason: 'no python interpreter' };
}

function main() {
  const argv = process.argv.slice(2);
  let out = path.join(__dirname, 'gpu.json');
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') out = argv[++i];
  }

  const nvidia = probeNvidiaSmi();
  const torch = probeTorch();
  const torchPresent = !torch.unavailable;
  const torchCpuOnly = torchPresent && torch.cuda === false;

  const torchNotes = [];
  if (!torchPresent) torchNotes.push('未在候选 Python 环境中检测到 torch；侧车当前纯 JS 实现，不依赖 torch 运行时。');
  else if (torchCpuOnly) torchNotes.push(`torch ${torch.version} 为 CPU-only wheel，torch.cuda.is_available()=false，即使 nvidia-smi 可见 GPU。`);
  torchNotes.push('侧车自身不依赖 GPU；GPU 仅用于未来大规模价值网络训练 / 批量推理加速。');

  const report = {
    schema: 'kamidai-v73-gpu-probe/1',
    probedAt: new Date().toISOString(),
    host: {
      platform: process.platform,
      arch: process.arch,
      cpuModel: os.cpus()[0]?.model || null,
      logicalCores: os.cpus().length,
    },
    nvidiaSmi: nvidia,
    torch: torch,
    detection: {
      gpuDetected: nvidia.available,
      torchInstalled: torchPresent,
      torchCudaAvailable: torch.cuda === true,
      torchCpuOnlyWheel: torchCpuOnly,
      effectiveMode: nvidia.available && torch.cuda === true ? 'gpu' : 'cpu',
    },
    recommendation: {
      mode: nvidia.available && torch.cuda === true ? 'gpu' : 'cpu',
      cpuOptimizations: [
        '批处理推理：按 batch-size 聚合观测，摊还特征构造与序列化开销（侧车 --batch-size）。',
        '并行预留：--workers 预留多进程/多线程扩展；当前 v73 侧车为轻量同步推理，默认 1。',
        '量化 / ONNX Runtime 评估（可选，不强制安装）：价值头未来可导出 ONNX，用 onnxruntime CPU/GPU 执行；侧车协议不变。',
        '避免重型 ML 依赖：侧车当前纯 JS 实现，不引入 torch/tensorflow 运行时；模型以 checkpoint JSON 注入。',
        '离线旁路：侧车失败不回灌引擎，CPU 紧张时可降频 / 降批处理，不影响 SoloStone 对局 gps。',
      ],
      gpuUpgradePath: nvidia.available
        ? '本机存在 NVIDIA GPU；如需 GPU 加速价值头，安装 CUDA 对应版本的 torch（或 onnxruntime-gpu），侧车推理协议与输出 schema 保持不变。'
        : '本机未探测到 NVIDIA GPU；保持 CPU 方案。',
      notes: torchNotes,
    },
  };

  fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n', 'utf8');
  process.stdout.write('[gpu-probe] wrote ' + out + '\n');
  process.stdout.write('effectiveMode=' + report.detection.effectiveMode +
    ' gpuDetected=' + report.detection.gpuDetected +
    ' torchCuda=' + report.detection.torchCudaAvailable + '\n');
}

main();
