// KAMIDAI v7.4 · 辅助面板 · 视觉识别封装（只读）
//
// 调用 Python 识别器（OpenCV/PIL/numpy）解析截图；输入支持:
//   - imageBase64: dataURL 或纯 base64 PNG
//   - filePath:    本地截图路径
//   - dir:          目录轮询（取最新一张 PNG/JPG）
//   - sample:       内置合成样例图名（board-trade / board-aggro）
//
// 任何失败都回退到中性公开状态 + 低置信度，绝不抛断服务。
// 合规: 仅解码画面像素；不读取进程内存、不注入、不模拟输入、不自动出牌。

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSISTANT_DIR = path.resolve(__dirname, '..');
const SAMPLES_DIR = path.join(ASSISTANT_DIR, 'samples');
const ROOT = path.resolve(ASSISTANT_DIR, '..');
const TMP_DIR = path.join(ROOT, '.tmp', 'assistant');

const PYTHON = process.env.KAMIDAI_PYTHON || 'C:\\Users\\Admir\\AppData\\Local\\Programs\\Python\\Python312\\python.exe';
const RECOGNIZE_PY = path.join(ASSISTANT_DIR, 'recognize.py');

function ensureTmp() {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  return TMP_DIR;
}

export const SAMPLES = fs.existsSync(SAMPLES_DIR)
  ? fs.readdirSync(SAMPLES_DIR).filter((f) => /\.(png|jpg|jpeg)$/i.test(f))
  : [];

function fallbackState(warnings, reason) {
  return {
    state: {
      self: { hp: 30, armor: 0, mana: 0, hand: [], handCount: 0, deckCount: 30, board: [], secrets: [], weapon: null },
      opponent: { heroClass: null, hp: 30, armor: 0, mana: 0, handCount: 0, deckCount: 30, board: [], secrets: [], weapon: null, played: [] },
      meta: { fieldsParsed: {}, simulated: true, source: 'fallback', note: reason || '识别回退' },
    },
    confidence: 'low',
    fallback: true,
    warnings: [...warnings, reason || '进入低置信回退；请在面板手动修正 JSON。'],
    recognizer: { engine: 'none', layout: 'fallback' },
  };
}

function runRecognizer(imagePath) {
  const res = spawnSync(PYTHON, [RECOGNIZE_PY, imagePath], {
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  });
  if (res.error) {
    return { ok: false, warnings: [`Python 识别器不可用: ${res.error.message}`], raw: null };
  }
  const line = (res.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop();
  if (!line) {
    return { ok: false, warnings: [`识别器无输出: ${(res.stderr || '').slice(0, 200)}`], raw: null };
  }
  try {
    return { ok: true, warnings: [], raw: JSON.parse(line) };
  } catch (e) {
    return { ok: false, warnings: [`识别结果 JSON 解析失败: ${e.message}`], raw: null };
  }
}

function resolveSample(sample) {
  const name = String(sample || 'board-trade.png');
  const p = path.join(SAMPLES_DIR, name);
  return fs.existsSync(p) ? p : null;
}

function latestInDir(dir) {
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir)
    .filter((f) => /\.(png|jpg|jpeg)$/i.test(f))
    .map((f) => ({ f, p: path.join(dir, f), m: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.m - a.m);
  return files.length ? files[0].p : null;
}

/**
 * 识别入口。
 * @param {{imageBase64?:string, filePath?:string, dir?:string, sample?:string}} input
 * @returns {object} recognize 结果（state/confidence/fallback/warnings/recognizer）
 */
export function recognize(input = {}) {
  const warnings = [];
  let imagePath = null;
  let tempFile = null;

  try {
    if (input.sample) {
      imagePath = resolveSample(input.sample);
      if (!imagePath) warnings.push(`样例图不存在: ${input.sample}`);
    } else if (input.dir) {
      imagePath = latestInDir(input.dir);
      if (!imagePath) warnings.push(`目录中无截图: ${input.dir}`);
    } else if (input.filePath) {
      imagePath = path.isAbsolute(input.filePath) ? input.filePath : path.join(ROOT, input.filePath);
      if (!fs.existsSync(imagePath)) warnings.push(`截图不存在: ${imagePath}`);
    } else if (input.imageBase64) {
      const b64 = String(input.imageBase64).replace(/^data:image\/\w+;base64,/, '');
      ensureTmp();
      tempFile = path.join(TMP_DIR, `shot-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`);
      fs.writeFileSync(tempFile, Buffer.from(b64, 'base64'));
      imagePath = tempFile;
    } else {
      return fallbackState(warnings, '未提供截图（base64 / 路径 / 目录 / 样例）');
    }

    if (!imagePath) return fallbackState(warnings, '截图来源无法解析');

    const r = runRecognizer(imagePath);
    if (!r.ok) return fallbackState([...warnings, ...r.warnings], '识别器执行失败');

    const out = r.raw;
    if (out.error || out.fallback) {
      return fallbackState([...warnings, ...(out.warnings || [])], out.error || '识别器回退');
    }
    out.warnings = [...warnings, ...(out.warnings || [])];
    out.imagePath = path.relative(ROOT, imagePath);
    return out;
  } catch (e) {
    return fallbackState([...warnings, `异常: ${e.message}`], '识别过程异常');
  } finally {
    if (tempFile) {
      try { fs.rmSync(tempFile, { force: true }); } catch { /* 忽略 */ }
    }
  }
}
