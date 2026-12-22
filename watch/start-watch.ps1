# KAMIDAI SoloStone 观战台 · 启动 / 保活
# 用法：powershell -ExecutionPolicy Bypass -File D:\DSH\Future\kamidai-watch\watch\start-watch.ps1
# 说明：优先注册计划任务；无权限时自动改用「启动文件夹 VBS + 后台隐藏进程」实现登录自启。
param(
  [int]$Port = 5192,
  [switch]$NoBrowser,
  [switch]$Restart
)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$TaskName = 'KAMIDAI-SoloStone-Watch'
$VbsName = 'KAMIDAI-SoloStone-Watch.vbs'
$Url = "http://127.0.0.1:$Port/"

function Get-Health {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$Port/healthz" -TimeoutSec 2
    if ($r.StatusCode -eq 200) { return ($r.Content | ConvertFrom-Json) }
  } catch { }
  return $null
}

if ($Restart) {
  & (Join-Path $PSScriptRoot 'stop-watch.ps1') | Out-Null
  Start-Sleep -Seconds 1
}

$health = Get-Health
if ($health -and $health.ok) {
  Write-Host "观战台已在运行：$Url（phase=$($health.phase)，第 $($health.gameIndex) 局）"
  if (-not $NoBrowser) { Start-Process $Url }
  exit 0
}

$runScript = Join-Path $PSScriptRoot 'run-watch.ps1'
$psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$startedByTask = $false

# 1) 优先尝试计划任务（需要权限；失败则走启动文件夹）
try {
  $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($task) { Start-ScheduledTask -TaskName $TaskName -ErrorAction Stop }
  else {
    $action = New-ScheduledTaskAction -Execute $psExe -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$runScript`""
    $trigger = New-ScheduledTaskTrigger -AtLogOn
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Description 'KAMIDAI SoloStone V78 AI 观战台（纯旁观，不影响训练）' -Force -ErrorAction Stop | Out-Null
    Start-ScheduledTask -TaskName $TaskName -ErrorAction Stop
  }
  $startedByTask = $true
} catch {
  $startedByTask = $false
}

if (-not $startedByTask) {
  # 2) 兜底：启动文件夹写入隐藏 VBS，并立即启动
  $startup = [Environment]::GetFolderPath('Startup')
  New-Item -ItemType Directory -Force $startup | Out-Null
  $vbsPath = Join-Path $startup $VbsName
  $vbs = @"
Set sh = CreateObject("WScript.Shell")
sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""$runScript""", 0, False
"@
  Set-Content -LiteralPath $vbsPath -Value $vbs -Encoding ASCII
  Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\wscript.exe') -ArgumentList "`"$vbsPath`"" -WindowStyle Hidden
}

$health = $null
for ($i = 0; $i -lt 50; $i++) {
  Start-Sleep -Milliseconds 500
  $health = Get-Health
  if ($health -and $health.ok) { break }
}
if (-not $health -or -not $health.ok) {
  throw "观战台启动超时，请查看 $Root\.watch-runtime\watch.log"
}
Write-Host "观战台已启动：$Url（V78 最强权重 · SoloStone 真实引擎 · 纯旁观）"
Write-Host ("启动方式：" + $(if ($startedByTask) { '计划任务' } else { '启动文件夹 VBS（登录自启）' }))
if (-not $NoBrowser) { Start-Process $Url }