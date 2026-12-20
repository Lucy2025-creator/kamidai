// KAMIDAI v73 · A4 牌组外推评测 —— fork HsBench 构建脚本
//
// 在隔离的临时分支 .tmp/v73-deckpool/HsBench 上构建 HsBenchDeckPool.exe（支持 --deck-file
// 自定义牌组），不修改 third_party/SoloStone 共享 harness。fork 源码由本目录的评测脚本
// 同批维护；若 .tmp 被清理，需从 third_party/SoloStone/sim/HsBench 源码重新拷贝并应用
// DeckFileLoader.cs 与 --deck-file 接线（见 docs/v73-deckpool-eval.md 附录）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FORK_DIR = path.join(ROOT, '.tmp/v73-deckpool/HsBench');
const CSPROJ = path.join(FORK_DIR, 'HsBench.csproj');

if (!fs.existsSync(CSPROJ)) {
  console.error(`[build] 找不到 fork 工程: ${CSPROJ}`);
  console.error('[build] 请先按 docs/v73-deckpool-eval.md 附录恢复 fork 源码。');
  process.exit(1);
}

const env = {
  ...process.env,
  DOTNET_ROOT: path.join(ROOT, '.tmp/dotnet-sdk'),
  DOTNET_CLI_HOME: path.join(ROOT, '.tmp/dotnet-home'),
  NUGET_PACKAGES: path.join(ROOT, '.tmp/nuget-packages'),
  DOTNET_CLI_TELEMETRY_OPTOUT: '1',
  DOTNET_NOLOGO: '1',
  TEMP: path.join(ROOT, '.tmp/t'),
  TMP: path.join(ROOT, '.tmp/t'),
};

const dotnet = process.env.DOTNET_ROOT
  ? path.join(env.DOTNET_ROOT, 'dotnet.exe')
  : 'dotnet';

spawn(dotnet, ['build', CSPROJ, '-c', 'Release', '--nologo'], { env, stdio: 'inherit' })
  .on('exit', (code) => process.exit(code ?? 1));
