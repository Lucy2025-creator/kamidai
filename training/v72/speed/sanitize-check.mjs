// 把优化版原始 obs 剥离 truth（与 v71 编排器 sanitizeObs 同口径），写入独立目录供泄漏检查。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(__dirname, 'equiv', 'opt');
const outDir = path.join(__dirname, 'equiv', 'obs-check');
fs.mkdirSync(outDir, { recursive: true });

let kept = 0;
for (const f of ['obs-greedy.jsonl', 'obs-random.jsonl']) {
  const p = path.join(srcDir, f);
  if (!fs.existsSync(p)) continue;
  const lines = fs.readFileSync(p, 'utf8').trim().split('\n').filter(Boolean);
  const out = [];
  for (const line of lines) {
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    delete rec.truth;
    out.push(JSON.stringify(rec));
    kept++;
  }
  fs.writeFileSync(path.join(outDir, f), out.join('\n') + '\n');
}
console.log(`sanitized ${kept} obs lines -> ${outDir}`);
