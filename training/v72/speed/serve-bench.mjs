// 常驻 serve 模式吞吐基准：编排器拉起 N 个长驻 HsSim 进程，按批次喂任务，
// 测量 gps / 单局 ms / 分区 profile。隔离目录，不写正式 state/ledger/obs-stream。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..', '..');
const TMP = path.join(ROOT, '.tmp');

function env() {
  return {
    ...process.env,
    DOTNET_ROOT: path.join(TMP, 'dotnet-sdk'),
    PATH: path.join(TMP, 'dotnet-sdk') + ';' + (process.env.PATH || ''),
    DOTNET_CLI_HOME: path.join(TMP, 'dotnet-home'),
    NUGET_PACKAGES: path.join(TMP, 'nuget-packages'),
    TEMP: path.join(TMP, 't'), TMP: path.join(TMP, 't'),
    APPDATA: path.join(TMP, 'appdata'),
    LOCALAPPDATA: path.join(TMP, 'appdata/Local'),
    DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1',
  };
}

function policyFor(bi, policy) {
  if (policy === 'greedy') return 'greedy';
  if (policy === 'random') return 'random';
  return bi % 4 === 3 ? 'random' : 'greedy';
}

function main() {
  const cfg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const outDir = path.join(__dirname, cfg.label || 'serve');
  fs.mkdirSync(outDir, { recursive: true });
  const exeDir = cfg.exeDir || path.join(TMP, 'hssim-opt', 'bin', 'Release', 'net10.0');
  const exe = path.join(exeDir, 'HsSim.exe');

  const children = [];
  for (let p = 0; p < cfg.processes; p++) {
    const child = spawn(exe, ['serve'], { cwd: ROOT, env: env(), stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '';
    const slot = { child, p, busy: false, pending: null, stderr: '' };
    child.stderr.on('data', d => { slot.stderr += d; });
    child.stdout.on('data', d => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let resp;
        try { resp = JSON.parse(line); } catch { continue; }
        if (slot.pending) { const r = slot.pending; slot.pending = null; slot.busy = false; r(resp); }
      }
    });
    child.on('close', code => { if (slot.pending) { const r = slot.pending; slot.pending = null; r({ ok: false, error: `child closed ${code}` }); } });
    children.push(slot);
  }

  function dispatch(batchIndex, startSeed, policy) {
    const slot = children.find(s => !s.busy);
    if (!slot) return Promise.reject(new Error('no free slot'));
    slot.busy = true;
    const batchId = `b${String(batchIndex).padStart(7, '0')}`;
    const obsOut = path.join(outDir, `obs-${batchId}.jsonl`);
    const deckOut = path.join(outDir, `deck-${batchId}.jsonl`);
    const statsOut = path.join(outDir, `stats-${batchId}.json`);
    const req = {
      cmd: 'batch', batchId, startSeed, games: cfg.batch, policy,
      decks: cfg.decks, workers: cfg.workers, obsGames: cfg.obsGames, deckEvery: cfg.deckEvery,
      obsOut, deckOut, statsOut,
    };
    return new Promise((resolve) => {
      slot.pending = resolve;
      slot.child.stdin.write(JSON.stringify(req) + '\n');
    });
  }

  (async () => {
    const waves = cfg.waves || 1;
    const startedAt = Date.now();
    const report = { config: cfg, startedAt: new Date().toISOString(), waves: [] };
    for (let w = 0; w < waves; w++) {
      const waveStarted = Date.now();
      const jobs = [];
      for (let p = 0; p < cfg.processes; p++) {
        const bi = w * cfg.processes + p;
        const startSeed = (cfg.seedStart || 1) + bi * cfg.batch;
        jobs.push(dispatch(bi, startSeed, policyFor(bi, cfg.policy)));
      }
      const results = await Promise.all(jobs);
      const wallSec = (Date.now() - waveStarted) / 1000;
      const games = results.reduce((a, r) => a + (r.games || 0), 0);
      const decisions = results.reduce((a, r) => a + (r.decisions || 0), 0);
      const positions = results.reduce((a, r) => a + (r.positions || 0), 0);
      const failures = results.reduce((a, r) => a + (r.failures || 0), 0);
      const profiles = results.map(r => r.profile).filter(Boolean);
      report.waves.push({ wave: w + 1, games, decisions, positions, failures, wallSec, gps: +(games / wallSec).toFixed(3), perGameMs: +(wallSec / games * 1000).toFixed(3), results: results.map(r => ({ batchId: r.batchId, ok: r.ok, games: r.games, decisions: r.decisions, positions: r.positions, failures: r.failures, wallSeconds: r.wallSeconds, gps: r.gamesPerSecond, profile: r.profile, error: r.error })) });
      console.log(`wave ${w + 1}: games=${games} wall=${wallSec.toFixed(2)}s gps=${(games / wallSec).toFixed(1)} fail=${failures}`);
    }
    const totalWall = (Date.now() - startedAt) / 1000;
    const totalGames = report.waves.reduce((a, w) => a + w.games, 0);
    // 聚合分区 profile（按 ticks 求和，便于热点分解）。
    const agg = {};
    for (const w of report.waves) for (const r of w.results) {
      if (!r.profile) continue;
      let prof;
      try { prof = typeof r.profile === 'string' ? JSON.parse(r.profile) : r.profile; } catch { continue; }
      for (const [k, v] of Object.entries(prof)) {
        agg[k] = agg[k] || { ticks: 0, count: 0, ms: 0 };
        agg[k].ticks += v.ticks; agg[k].count += v.count; agg[k].ms += v.ms;
      }
    }
    report.partitions = Object.fromEntries(Object.entries(agg).map(([k, v]) => [k, { ticks: v.ticks, count: v.count, ms: +v.ms.toFixed(3) }]));
    report.summary = {
      totalGames, totalWallSec: +totalWall.toFixed(3),
      gps: +(totalGames / totalWall).toFixed(3),
      perGameMs: +(totalWall / totalGames * 1000).toFixed(3),
    };
    report.endedAt = new Date().toISOString();
    fs.writeFileSync(path.join(outDir, 'serve-result.json'), JSON.stringify(report, null, 2));
    console.log('summary:', JSON.stringify(report.summary));
    for (const s of children) { try { s.child.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n'); } catch { } }
    setTimeout(() => { for (const s of children) { try { s.child.kill(); } catch { } } process.exit(0); }, 500);
  })();
}

main();
