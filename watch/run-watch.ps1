# KAMIDAI SoloStone 观战台 · 后台常驻入口（计划任务调用）
# 只读取主仓库的 V78 权重 / SoloStone / 卡面，不写入主仓库训练目录。
$ErrorActionPreference = 'Continue'
$Root = Split-Path -Parent $PSScriptRoot
$LogDir = Join-Path $Root '.watch-runtime'
New-Item -ItemType Directory -Force $LogDir | Out-Null
$Log = Join-Path $LogDir 'watch.log'

$nodeCandidates = @(
  (Get-Command node -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue),
  'C:\Users\Admir\AppData\Local\Doubao\User Data\sandbox_runtime\bases\443d029cf52a32ab98529bf54f395ce1\node\node.exe'
) | Where-Object { $_ -and (Test-Path $_) }
$Node = $nodeCandidates | Select-Object -First 1
if (-not $Node) { "[watch-task] $(Get-Date -Format o) node.exe not found" | Add-Content $Log; exit 1 }

if (-not $env:KAMIDAI_WATCH_PORT) { $env:KAMIDAI_WATCH_PORT = '5192' }
Set-Location -LiteralPath $Root
$Server = Join-Path $PSScriptRoot 'server.mjs'

while ($true) {
  "[watch-task] $(Get-Date -Format o) starting: $Node $Server (port=$env:KAMIDAI_WATCH_PORT)" | Add-Content $Log
  & $Node $Server *>> $Log
  $code = $LASTEXITCODE
  "[watch-task] $(Get-Date -Format o) exited code=$code; restart in 3s" | Add-Content $Log
  Start-Sleep -Seconds 3
}