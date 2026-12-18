# KAMIDAI v5.6 · 实时天梯牌表全自动更新 + 双端打包 + GitHub Release 发布流水线
# 依次执行：爬取 Vicious Syndicate 最新标准/狂野周报 -> 重算 AI 熟练度 -> 构建 Web zip + Android APK
#          -> 提交刷新后的天梯数据到 GitHub -> 创建新的 GitHub Release（游戏内自动检测并下载更新）
# 用法：powershell -ExecutionPolicy Bypass -File scripts\v5-auto-update.ps1 [-SkipBuild] [-SkipTrain] [-SkipGit] [-SkipPublish] [-Games 48]
param(
  [switch]$SkipBuild,
  [switch]$SkipTrain,
  [switch]$SkipGit,
  [switch]$SkipPublish,
  [int]$Games = 48,
  [int]$Gens = 0,
  [string]$Repo = 'Lucy2025-creator/kamidai'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $root 'data\hearthstone'
New-Item -ItemType Directory -Force $logDir | Out-Null
$log = Join-Path $logDir 'auto-update.log'

function Log([string]$msg) {
  $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $msg
  Write-Output $line
  Add-Content -Path $log -Value $line -Encoding utf8
}
function Find-Node() {
  if ($env:KAMIDAI_NODE -and (Test-Path $env:KAMIDAI_NODE)) { return $env:KAMIDAI_NODE }
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($p in @('C:\Program Files\nodejs\node.exe', 'C:\Users\Admir\.dsh\dsh-runtimes\dsh-next-primary-runtime\dependencies\node\bin\node.exe')) {
    if (Test-Path $p) { return $p }
  }
  return $null
}
function Find-Git() {
  $cmd = Get-Command git -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($p in @('C:\Program Files\Git\cmd\git.exe', 'C:\Program Files\Git\bin\git.exe')) { if (Test-Path $p) { return $p } }
  return $null
}
function RunLogged([string]$exe, [string[]]$argList, [string]$label) {
  & $exe @argList 2>&1 | ForEach-Object { $s = "$_"; Write-Output $s; Add-Content -Path $log -Value $s -Encoding utf8 }
  if ($LASTEXITCODE -ne 0) { Log ("ERROR " + $label + " exit " + $LASTEXITCODE); throw ($label + ' failed') }
}

$node = Find-Node
if (-not $node) { Log 'ERROR node.exe not found'; exit 1 }
$git = Find-Git
$env:TEMP = Join-Path $root '.tmp'; $env:TMP = $env:TEMP
New-Item -ItemType Directory -Force $env:TEMP | Out-Null
Push-Location $root
try {
  Log '=== KAMIDAI 实时天梯自动更新开始 ==='

  Log '[1/6] 爬取 Data Reaper 最新标准/狂野周报并译制...'
  RunLogged $node @('scripts/v5-hs-ladder.mjs') 'ladder crawler'

  if (-not $SkipTrain) {
    Log "[2/6] 重算 AI 全卡组熟练度与权重 (gens=$Gens games=$Games)..."
    RunLogged $node @('scripts/v5-hs-train.mjs', '--gens', "$Gens", '--games', "$Games") 'ai train'
  } else { Log '[2/6] 跳过训练' }

  if (-not $SkipBuild) {
    Log '[3/6] 构建网页版（vite build + release/KAMIDAI-v5.6-web.zip）...'
    RunLogged 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'build-web.ps1')) 'build-web'
    Log '[4/6] 构建 Android APK（vite build + 签名 release/KAMIDAI-v5.6-android.apk）...'
    RunLogged 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'build-android.ps1')) 'build-android'
  } else { Log '[3/6][4/6] 跳过构建' }

  if (-not $SkipGit -and $git) {
    Log '[5/6] 提交刷新后的天梯数据并推送到 GitHub...'
    if (-not (Test-Path (Join-Path $root '.git'))) { Log 'WARN 非 git 仓库，跳过推送' }
    else {
      & $git -C $root add public/v5/hs src/v5/hs-ladder-data.js data/hearthstone public/v5/hero_*.jpg public/v5/art_*.jpg 2>$null | Out-Null
      & $git -C $root diff --cached --quiet
      if ($LASTEXITCODE -ne 0) {
        & $git -C $root commit -m ("chore(auto): 自动更新天梯牌表与 AI 熟练度 " + (Get-Date -Format 'yyyy-MM-dd')) 2>&1 | ForEach-Object { Write-Output "$_"; Add-Content -Path $log -Value "$_" -Encoding utf8 }
        & $git -C $root pull --rebase origin main 2>&1 | ForEach-Object { Write-Output "$_"; Add-Content -Path $log -Value "$_" -Encoding utf8 }
        & $git -C $root push origin HEAD:main 2>&1 | ForEach-Object { Write-Output "$_"; Add-Content -Path $log -Value "$_" -Encoding utf8 }
        if ($LASTEXITCODE -ne 0) { Log 'WARN git push 失败（继续发布 Release）' } else { Log '已推送天梯数据提交' }
      } else { Log '天梯数据无变化，无需提交' }
    }
  } else { Log '[5/6] 跳过 git 推送' }

  if (-not $SkipPublish) {
    Log '[6/6] 发布 GitHub Release...'
    $apk = Join-Path $root 'release\KAMIDAI-v5.6-android.apk'
    $zip = Join-Path $root 'release\KAMIDAI-v5.6-web.zip'
    $files = @()
    if (Test-Path $apk) { $files += $apk }
    if (Test-Path $zip) { $files += $zip }
    if ($files.Count -eq 0) { Log 'WARN 未找到发布资产（跳过 Release）' }
    else {
      & (Join-Path $PSScriptRoot 'v5-publish-release.ps1') -Repo $Repo -Files $files 2>&1 | ForEach-Object { $s = "$_"; Write-Output $s; Add-Content -Path $log -Value $s -Encoding utf8 }
      if ($LASTEXITCODE -ne 0 -and $null -ne $LASTEXITCODE) { Log ("WARN publish exit " + $LASTEXITCODE) }
    }
  } else { Log '[6/6] 跳过 Release 发布' }

  Log '=== 自动更新完成 ==='
} catch {
  Log ("ERROR " + $_.Exception.Message)
  exit 1
} finally { Pop-Location }