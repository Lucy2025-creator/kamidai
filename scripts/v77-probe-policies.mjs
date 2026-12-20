// v7.7 探针：逐个测 HsSim hidden 原生策略，落小批量公开观测并汇总字段/教师分布/候选软标签口径。
// 不改动在跑 v3 / fast pipeline；仅 1 worker、每策略 20 局。
// 用法：node scripts/v77-probe-policies.mjs
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const EXE = path.join(ROOT, '.tmp', 'hssim-v74', 'HsSim.exe');
const OUT = path.join(ROOT, '.tmp', 'v77-probe');
fs.mkdirSync(OUT, { recursive: true });

const POLICIES = ['greedy', 'score', 'mcts', 'v74sample', 'oracle', 'random', 'first'];

function run(policy, games, seed) {
  return new Promise((resolve) => {
    const obsOut = path.join(OUT, `${policy}.obs.jsonl`);
    const gamesOut = path.join(OUT, `${policy}.games.jsonl`);
    for (const f of [obsOut, gamesOut]) { try { fs.unlinkSync(f); } catch { } }
    const args = ['hidden', '--policy', policy, '--games', String(games), '--seeds', `${seed}..${seed + games - 1}`,
      '--workers', '1', '--obs-games', String(games), '--obs-out', obsOut, '--games-out', gamesOut, '--light'];
    const t0 = Date.now();
    const child = spawn(EXE, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (code) => {
      const read = (f) => fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((s) => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean) : [];
      const gameRows = read(gamesOut);
      const obsRows = read(obsOut);
      const truth = gamesOut + '.truth.jsonl';
      try { if (fs.existsSync(truth)) fs.unlinkSync(truth); } catch { }
      const sample = obsRows[0] || null;
      resolve({ policy, code, games: gameRows.length, obs: obsRows.length, wallMs: Date.now() - t0,
        sampleKeys: sample ? Object.keys(sample) : [],
        candidateKeys: sample?.candidates?.[0] ? Object.keys(sample.candidates[0]) : [],
        sample, stderr: stderr.slice(-200) });
    });
  });
}

const results = [];
for (const p of POLICIES) {
  const r = await run(p, 20, 9700001 + POLICIES.indexOf(p) * 20);
  results.push(r);
  console.log(`[probe] ${r.policy} exit=${r.code} games=${r.games} obs=${r.obs} wall=${r.wallMs}ms candKeys=${JSON.stringify(r.candidateKeys)}`);
}
const summary = results.map(({ sample, ...r }) => r);
fs.writeFileSync(path.join(OUT, 'probe-summary.json'), JSON.stringify(summary, null, 2));
const samplePick = results.find((r) => r.sample)?.sample;
fs.writeFileSync(path.join(OUT, 'probe-sample.json'), JSON.stringify(samplePick, null, 2));
console.log(`[probe] DONE -> ${path.join(OUT, 'probe-summary.json')}`);
