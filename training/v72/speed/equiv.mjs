// 等价性对比：同一组固定 seed/牌组/策略，分别跑基线与优化版 HsSim hidden，
// 逐局对比 winner/turns/actions/playedCards，逐行对比 obs 公开观测字段与 truth 字段、
// deck 摘要；输出 diff 报告。不写正式 state/ledger/obs-stream。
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

function runHidden(exeDir, cfg, outDir, label) {
  fs.mkdirSync(outDir, { recursive: true });
  const exe = path.join(exeDir, 'HsSim.exe');
  const stats = path.join(outDir, `stats-${label}.json`);
  const obs = path.join(outDir, `obs-${label}.jsonl`);
  const deck = path.join(outDir, `deck-${label}.jsonl`);
  const rec = path.join(outDir, `records-${label}.jsonl`);
  const args = ['hidden', '--suite', 'classic', '--decks', cfg.decks.join(','),
    '--games', String(cfg.games), '--seeds', `${cfg.seedStart}..${cfg.seedStart + cfg.games - 1}`,
    '--policy', cfg.policy, '--workers', String(cfg.workers),
    '--obs-out', obs, '--obs-games', String(cfg.obsGames),
    '--deck-out', deck, '--deck-every', String(cfg.deckEvery),
    '--records-out', rec,
    '--light', '--out', stats];
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(exe, args, { cwd: ROOT, env: env(), stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', d => stderr += d);
    child.on('close', code => {
      const wall = (Date.now() - t0) / 1000;
      let statsObj = null;
      try { statsObj = JSON.parse(fs.readFileSync(stats, 'utf8')); } catch { statsObj = null; }
      let obsLines = [];
      try { obsLines = fs.existsSync(obs) ? fs.readFileSync(obs, 'utf8').split('\n').filter(Boolean).map(JSON.parse) : []; } catch { obsLines = []; }
      let deckLines = [];
      try { deckLines = fs.existsSync(deck) ? fs.readFileSync(deck, 'utf8').split('\n').filter(Boolean).map(JSON.parse) : []; } catch { deckLines = []; }
      let records = [];
      try { records = fs.existsSync(rec) ? fs.readFileSync(rec, 'utf8').split('\n').filter(Boolean).map(JSON.parse) : []; } catch { records = []; }
      resolve({ label, exit: code, wall, stderr, stats: statsObj, obsLines, deckLines, records, obsPath: obs, deckPath: deck, statsPath: stats, recPath: rec });
    });
  });
}

function cmpRecords(a, b) {
  const diffs = [];
  const mapA = new Map(a.map(r => [r.id, r]));
  const mapB = new Map(b.map(r => [r.id, r]));
  if (mapA.size !== mapB.size) diffs.push(`record-count A=${mapA.size} B=${mapB.size}`);
  for (const [id, ra] of mapA) {
    const rb = mapB.get(id);
    if (!rb) { diffs.push(`${id}: missing in B`); continue; }
    for (const f of ['winner', 'turns', 'actions', 'playedCards', 'failure']) {
      if (JSON.stringify(ra[f]) !== JSON.stringify(rb[f])) diffs.push(`${id}.${f}: A=${JSON.stringify(ra[f])} B=${JSON.stringify(rb[f])}`);
    }
  }
  return diffs;
}

function canonical(v) {
  if (v == null) return v;
  if (Array.isArray(v)) return v.map(canonical);
  if (typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])]));
  return v;
}

function cmpLines(a, b, kind) {
  const diffs = [];
  if (a.length !== b.length) diffs.push(`${kind}-line-count A=${a.length} B=${b.length}`);
  const key = (r) => r.gameId + '#' + (r.decisionIndex ?? '');
  const ma = new Map(a.map(r => [key(r), r]));
  const mb = new Map(b.map(r => [key(r), r]));
  for (const k of new Set([...ma.keys(), ...mb.keys()])) {
    const ra = ma.get(k);
    const rb = mb.get(k);
    if (!ra || !rb) { diffs.push(`${kind} ${k} 缺失 A=${!!ra} B=${!!rb}`); continue; }
    if (JSON.stringify(canonical(ra)) !== JSON.stringify(canonical(rb))) {
      diffs.push(`${kind} ${k} 不一致`);
    }
  }
  return diffs;
}

async function main() {
  const cfg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const baseExe = path.join(TMP, 'hssim-base', 'bin', 'Release', 'net10.0');
  const optExe = path.join(TMP, 'hssim-opt', 'bin', 'Release', 'net10.0');
  const workDir = path.join(__dirname, cfg.label || 'equiv');
  fs.mkdirSync(workDir, { recursive: true });

  const report = { config: cfg, cases: [], startedAt: new Date().toISOString() };
  for (const policy of cfg.policies) {
    const caseCfg = { ...cfg, policy };
    const wa = await runHidden(baseExe, caseCfg, path.join(workDir, 'base'), policy);
    const wb = await runHidden(optExe, caseCfg, path.join(workDir, 'opt'), policy);
    const gameDiffs = cmpRecords(wa.records, wb.records);
    const obsDiffs = cmpLines(wa.obsLines, wb.obsLines, 'obs');
    const deckDiffs = cmpLines(wa.deckLines, wb.deckLines, 'deck');
    const caseReport = {
      policy,
      base: { exit: wa.exit, wallSec: wa.wall, games: wa.stats?.games, records: wa.records.length, decisions: wa.stats?.decisions, failures: wa.stats?.failures, winner1: wa.stats?.winner1, winner2: wa.stats?.winner2, draw: wa.stats?.draw },
      opt: { exit: wb.exit, wallSec: wb.wall, games: wb.stats?.games, records: wb.records.length, decisions: wb.stats?.decisions, failures: wb.stats?.failures, winner1: wb.stats?.winner1, winner2: wb.stats?.winner2, draw: wb.stats?.draw },
      gameDiffs, obsDiffs, deckDiffs,
      totalDiffs: gameDiffs.length + obsDiffs.length + deckDiffs.length,
    };
    report.cases.push(caseReport);
    console.log(`${policy}: base=${wa.wall.toFixed(2)}s opt=${wb.wall.toFixed(2)}s gameDiff=${gameDiffs.length} obsDiff=${obsDiffs.length} deckDiff=${deckDiffs.length}`);
  }
  report.endedAt = new Date().toISOString();
  report.totalDiffs = report.cases.reduce((a, c) => a + c.totalDiffs, 0);
  fs.writeFileSync(path.join(workDir, 'equiv-report.json'), JSON.stringify(report, null, 2));
  console.log('total diffs:', report.totalDiffs);
}

main().catch(e => { console.error(e); process.exit(1); });
