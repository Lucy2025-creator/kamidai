# KAMIDAI SoloStone 观战台 · 停止（只清理观战台自身进程）
$ErrorActionPreference = 'Continue'
$TaskName = 'KAMIDAI-SoloStone-Watch'
try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue } catch { }

# 只清理本 worktree 的 server 与其 CPU 侧车，不触碰训练线 / 5190 监控 / llama-server
Get-CimInstance Win32_Process | Where-Object {
  $_.CommandLine -and (
    $_.CommandLine -match 'kamidai-watch\\watch\\server\.mjs' -or
    $_.CommandLine -match 'v79_ss_sidecar\.py.*--tag watch-v78'
  )
} | ForEach-Object {
  try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch { }
}
Write-Host '观战台已停止（训练线与其他监控未改动）。'