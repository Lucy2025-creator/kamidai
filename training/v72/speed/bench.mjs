// v72 SoloStone 性能基准 harness（隔离目录，不写正式 state/ledger/obs-stream）
// 用法: node bench.mjs <config.json> [out.json]
// config: {processes, workers, batch, policy, decks, seedStart, obsGames, deckEvery, waves, label}
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..', '..');
const TMP = path.join(ROOT, '.tmp');

function resolveHsSim() {
  const exe = path.join(TMP, 'hssim', 'bin', 'Release', 'net10.0', 'HsSim.exe');
  if (fs.existsSync(exe)) return { exe, mode: 'exe' };
  const dll = path.join(TMP, 'hssim', 'bin', 'HsSim', 'release', 'HsSim.dll');
  if (fs.existsSync(dll)) return { exe: path.join(TMP, 'dotnet-sdk', 'dotnet.exe'), mode: 'dll', dll };
  throw new Error('HsSim 未构建');
}

function dotnetEnv() {
  return {
    ...process.env,
    DOTNET_ROOT: path.join(TMP, 'dotnet-sdk'),
    PATH: path.join(TMP, 'dotnet-sdk') + ';' + (process.env.PATH || ''),
    DOTNET_CLI_HOME: path.join(TMP, 'dotnet-home'),
    NUGET_PACKAGES: path.join(TMP, 'nuget-packages'),
    TEMP: path.join(TMP, 't'), TMP: path.join(TMP, 't'),
    APPDATA: path.join(TMP, 'appdata'),
    LOCALAPPDATA: path.join(TMP, 'appdata/Local'),
    DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    DOTNET_NOLOGO: '1',
  };
}

function runWorker(cfg, workerIdx, batchIndex, startSeed, policy, outDir) {
  const batchId = `b${String(batchIndex).padStart(7, '0')}`;
  const statsPath = path.join(outDir, `worker-${batchId}.json`);
  const obsTmp = path.join(outDir, `solo-obs-${batchId}.jsonl`);
  const deckTmp = path.join(outDir, `solo-deck-${batchId}.jsonl`);
  const { exe, mode, dll } = resolveHsSim();
  const hiddenArgs = ['hidden', '--suite', 'classic', '--decks', cfg.decks.join(','),
    '--games', String(cfg.batch), '--seeds', `${startSeed}..${startSeed + cfg.batch - 1}`,
    '--policy', policy, '--workers', String(cfg.workers),
    '--obs-out', obsTmp, '--obs-games', String(cfg.obsGames),
    '--deck-out', deckTmp, '--deck-every', String(cfg.deckEvery),
    '--light', '--out', statsPath];
  const args = mode === 'dll' ? [dll, ...hiddenArgs] : hiddenArgs;
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(exe, args, { cwd: ROOT, env: dotnetEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    const procInfo = { pid: child.pid, cpuSec: 0, peakMemMB: 0 };
    const poller = setInterval(() => {
      try {
        const p = process.openStdin(); // noop
        // CPU/mem 由外部 PowerShell 采样；这里仅记录 pid
      } catch { /* ignore */ }
    }, 50);
    child.on('error', (err) => resolve({ batchId, policy, startSeed, exitCode: -1, error: String(err), stderr, statsPath, games: 0, decisions: 0, positions: 0, failures: cfg.batch, wallSec: 0 }));
    child.on('close', (code) => {
      clearInterval(poller);
      let stats = null;
      try { if (fs.existsSync(statsPath)) stats = JSON.parse(fs.readFileSync(statsPath, 'utf8')); } catch { stats = null; }
      const summaryLine = stderr.split('\n').find((l) => l.startsWith('hidden:'));
      let summary = null;
      try { summary = summaryLine ? JSON.parse(summaryLine.slice(7)) : null; } catch { summary = null; }
      resolve({
        batchId, policy, startSeed, exitCode: code, stderr, statsPath,
        games: stats?.games ?? summary?.games ?? 0,
        decisions: stats?.decisions ?? summary?.decisions ?? 0,
        positions: stats?.positionSamples ?? summary?.positionSamples ?? 0,
        failures: stats?.failures ?? summary?.failures ?? 0,
        wallSec: (Date.now() - t0) / 1000,
        pid: child.pid,
      });
    });
  });
}

async function main() {
  const cfg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const outDir = path.join(__dirname, cfg.label || 'baseline');
  fs.mkdirSync(outDir, { recursive: true });
  const waves = cfg.waves || 1;
  const policyFor = (bi) => cfg.policy === 'mix' ? (bi % 4 === 3 ? 'random' : 'greedy') : cfg.policy;
  const all = { config: cfg, waves: [], startedAt: new Date().toISOString() };

  for (let w = 0; w < waves; w++) {
    const waveStarted = Date.now();
    const jobs = [];
    for (let p = 0; p < cfg.processes; p++) {
      const bi = w * cfg.processes + p;
      const startSeed = (cfg.seedStart || 1) + p * cfg.batch;
      jobs.push(runWorker(cfg, p, bi, startSeed, policyFor(bi), outDir));
    }
    const results = await Promise.all(jobs);
    const wallSec = (Date.now() - waveStarted) / 1000;
    const waveGames = results.reduce((a, r) => a + r.games, 0);
    const waveDec = results.reduce((a, r) => a + r.decisions, 0);
    const wavePos = results.reduce((a, r) => a + r.positions, 0);
    const waveFail = results.reduce((a, r) => a + r.failures, 0);
    all.waves.push({ wave: w + 1, games: waveGames, decisions: waveDec, positions: wavePos, failures: waveFail, wallSec, gamesPerSec: +(waveGames / wallSec).toFixed(3), perGameMs: +(wallSec / waveGames * 1000).toFixed(3), results: results.map(r => ({ batchId: r.batchId, policy: r.policy, games: r.games, decisions: r.decisions, positions: r.positions, failures: r.failures, wallSec: r.wallSec, pid: r.pid, exitCode: r.exitCode })) });
    console.log(`wave ${w + 1}: games=${waveGames} wall=${wallSec.toFixed(2)}s gps=${(waveGames / wallSec).toFixed(1)} fail=${waveFail}`);
  }

  const totalGames = all.waves.reduce((a, wv) => a + wv.games, 0);
  const totalWall = all.waves.reduce((a, wv) => a + wv.wallSec, 0);
  all.endedAt = new Date().toISOString();
  all.summary = {
    totalGames, totalWallSec: +totalWall.toFixed(3),
    gamesPerSec: +(totalGames / totalWall).toFixed(3),
    perGameMs: +(totalWall / totalGames * 1000).toFixed(3),
    avgWaveWallSec: +(totalWall / waves).toFixed(3),
  };
  const outPath = process.argv[3] || path.join(outDir, 'bench-result.json');
  fs.writeFileSync(outPath, JSON.stringify(all, null, 2));
  console.log('summary:', JSON.stringify(all.summary));
}

main().catch((e) => { console.error(e); process.exit(1); });
