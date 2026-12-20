// 测量 HsSim 冷启动：进程拉起 + Cards 静态初始化 + 1 局对局的墙钟分解。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..', '..');
const TMP = path.join(ROOT, '.tmp');
const exe = path.join(TMP, 'hssim', 'bin', 'Release', 'net10.0', 'HsSim.exe');
const decks = ['mage','warrior','priest','mage-frost','warrior-control','priest-combo','paladin','paladin-control'].join(',');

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

function run(games, label, workers = 1) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const out = path.join(__dirname, 'baseline', `startup-${label}.json`);
    const args = ['hidden','--suite','classic','--decks',decks,'--games',String(games),'--seeds',`1..${games}`,'--policy','greedy',`--workers`,String(workers),'--out',out];
    const child = spawn(exe, args, { cwd: ROOT, env: env(), stdio: ['ignore','pipe','pipe'] });
    let stderr = '';
    child.stderr.on('data', d => stderr += d);
    child.on('close', code => {
      const wall = (Date.now() - t0) / 1000;
      console.log(`${label}: games=${games} wall=${wall.toFixed(3)}s exit=${code}`);
      resolve({ label, games, wall, stderr: stderr.slice(-400) });
    });
  });
}

const rows = [];
for (let i = 1; i <= 3; i++) rows.push(await run(1, `cold${i}`));
await run(2000, 'batch2000', 4);
fs.writeFileSync(path.join(__dirname, 'baseline', 'startup-probe.json'), JSON.stringify(rows, null, 2));
