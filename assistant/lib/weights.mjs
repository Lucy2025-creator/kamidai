// KAMIDAI v7.4 · 辅助面板 · 权重注册表（只读加载，支持热切换）
//
// 权重来源:
//   1) src/v5/expert-weights.js（默认专家模型 EXPERT_MODEL / EXPERT_META）
//   2) training/v72/versions/*.json（候选权重版本，manifest 索引）
//   3) training/v73/train/checkpoint-iter-3.json（v73 价值模型检查点，若存在）
//
// 安全边界: 本模块只读取本地权重 JSON/JS，不联网、不回写训练产物。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { initModel, deserialize } from '../../src/v5/v73-model.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '../..');

const V73_CHECKPOINT = path.join(ROOT, 'training/v73/train/checkpoint-iter-3.json');
const EXPERT_WEIGHTS = path.join(ROOT, 'src/v5/expert-weights.js');
const V72_MANIFEST = path.join(ROOT, 'training/v72/versions/manifest.json');

function readJsonSafe(p) {
  try {
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

function metaFromExpert(exp) {
  const m = exp && exp.EXPERT_META ? exp.EXPERT_META : {};
  return {
    version: m.version || 'v6.5',
    tag: m.tag || 'v65-final',
    trainedAt: m.trainedAt || null,
    trainedGames: m.games ?? m.trainedGames ?? 0,
    samples: m.samples ?? 0,
    featureDim: m.featureDim || 20,
    source: 'src/v5/expert-weights.js',
    note: '专家 AI 世代自对弈训练（隐藏信息 + 对手卡组推断 + 场景化权重）',
  };
}

async function buildRegistry() {
  const entries = [];

  // 1) 默认专家权重（ESM 动态导入）
  try {
    const exp = await import(pathToFileURL(EXPERT_WEIGHTS).href);
    const model = initModel({ head20: exp.EXPERT_MODEL });
    const meta = metaFromExpert(exp);
    entries.push({
      id: 'expert-v65',
      label: '默认专家权重 (v6.5 / v65-final)',
      kind: 'expert-esm',
      model,
      meta,
      sourceFile: path.relative(ROOT, EXPERT_WEIGHTS),
    });
  } catch (e) {
    entries.push({
      id: 'expert-v65',
      label: '默认专家权重（加载失败回退）',
      kind: 'fallback-init',
      model: initModel(),
      meta: { version: 'fallback', tag: 'init', trainedAt: null, trainedGames: 0, samples: 0, featureDim: 20, source: 'initModel', note: String(e && e.message || e) },
      sourceFile: path.relative(ROOT, EXPERT_WEIGHTS),
    });
  }

  // 2) v72 候选版本 JSON
  const manifest = readJsonSafe(V72_MANIFEST) || [];
  for (const item of manifest) {
    const file = path.join(ROOT, item.file || '');
    const raw = readJsonSafe(file);
    if (!raw) continue;
    const vModel = raw.vModel || raw.head20 || null;
    const model = vModel ? initModel({ head20: vModel }) : initModel();
    entries.push({
      id: `v72-${item.version}`,
      label: `候选版本 ${item.version}（${item.tag || 'candidate'}）`,
      kind: 'v72-version-json',
      model,
      meta: {
        version: item.version,
        tag: item.tag || null,
        trainedAt: item.trainedAt || raw.generatedAt || null,
        trainedGames: 0,
        samples: 0,
        featureDim: item.wLen || 20,
        source: item.source || item.file,
        hasPolicyModel: !!item.hasPolicyModel,
        note: 'v72 训练候选权重；价值头为 20 维 LR，MLP 残差未在本面板复算。',
      },
      sourceFile: item.file,
    });
  }

  // 3) v73 检查点（若存在）
  const v73 = readJsonSafe(V73_CHECKPOINT);
  if (v73) {
    try {
      const model = deserialize(v73.cand || v73);
      entries.push({
        id: 'v73-checkpoint',
        label: 'v73 价值模型检查点 (iter-3)',
        kind: 'v73-checkpoint',
        model,
        meta: { version: 'v73', trainedGames: 0, samples: 0, featureDim: 20, ...(model.meta || {}) },
        sourceFile: path.relative(ROOT, V73_CHECKPOINT),
      });
    } catch { /* 忽略损坏检查点 */ }
  }

  return entries;
}

// 顶层 await 构建注册表（本模块被 server / test 导入时一次性加载）
export const REGISTRY = await buildRegistry();

export function listWeights() {
  return REGISTRY.map((e) => ({
    id: e.id,
    label: e.label,
    kind: e.kind,
    sourceFile: e.sourceFile,
    meta: e.meta,
  }));
}

export function getWeight(id) {
  return REGISTRY.find((e) => e.id === id) || null;
}

export function defaultWeightId() {
  return REGISTRY[0] ? REGISTRY[0].id : null;
}
