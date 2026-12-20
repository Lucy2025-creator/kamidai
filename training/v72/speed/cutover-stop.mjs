// 优雅停止 v71 编排器：SIGTERM，等待当前 wave/子进程退出并写完 state；不使用 kill -9。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..', '..');
const SOLO_DIR = process.env.SS_SOLO_DIR || path.join(ROOT, 'training', 'v71', 'solo');
const statePath = path.join(SOLO_DIR, 'state.json');
const pidsPath = path.join(SOLO_DIR, 'pids.json');

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const stateBefore = readJson(statePath);
const pids = readJson(pidsPath) || {};
const pid = pids.orchestratorPid;
console.log(`before: cumGames=${stateBefore?.cumGames} nextSeed=${stateBefore?.nextSeed} failures=${stateBefore?.failures} orchestratorPid=${pid}`);

function alive(p) {
  try { process.kill(p, 0); return true; } catch { return false; }
}

if (pid && alive(pid)) {
  console.log(`sending SIGTERM to orchestrator ${pid}`);
  process.kill(pid, 'SIGTERM');
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 1000));
    if (!alive(pid)) { console.log('orchestrator exited.'); break; }
  }
  if (alive(pid)) console.log('WARNING: orchestrator still alive after 120s (not force-killed).');
} else {
  console.log('orchestrator already gone.');
}

const stateAfter = readJson(statePath);
console.log(`after:  cumGames=${stateAfter?.cumGames} nextSeed=${stateAfter?.nextSeed} failures=${stateAfter?.failures} batches=${stateAfter?.batches?.length}`);
fs.writeFileSync(path.join(__dirname, 'cutover-stop.json'), JSON.stringify({
  before: { cumGames: stateBefore?.cumGames, nextSeed: stateBefore?.nextSeed, failures: stateBefore?.failures },
  after: { cumGames: stateAfter?.cumGames, nextSeed: stateAfter?.nextSeed, failures: stateAfter?.failures, batches: stateAfter?.batches?.length },
  orchestratorPid: pid,
  stoppedAt: new Date().toISOString(),
}, null, 2));
