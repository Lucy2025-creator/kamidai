# v7.6 扩采失败槽位重试：仅重跑首轮 OOM 的 wave/idx；清掉残缺 obs/games/truth 后按原种子段重跑。
# 并发压到 4 进程 × 3 线程，避免与 fast pipeline / 14M 训练抢内存。
# 用法：pwsh scripts/v76plus-collect-retry.ps1
param(
  [int]$PerProc = 1500,
  [int]$Procs = 4,
  [int]$Workers = 3,
  [int]$SeedBase = 9600000
)
$root = 'D:\DSH\Future\kamidai'
$exe = Join-Path $root '.tmp\hssim-v74\HsSim.exe'
$base = Join-Path $root '.tmp\v75plus-data'
$log = Join-Path $base 'collect-v76-retry.log'

$failed = @(
  @(7,2), @(7,3), @(7,4),
  @(9,0), @(9,3),
  @(10,0), @(10,3), @(10,4),
  @(11,1),
  @(12,0), @(12,2), @(12,5)
)

# 分批并发，每批 $Procs 个槽位
for ($b = 0; $b -lt $failed.Count; $b += $Procs) {
  $batch = $failed[$b..([Math]::Min($b + $Procs - 1, $failed.Count - 1))]
  $ps = @()
  foreach ($slot in $batch) {
    $w = $slot[0]; $i = $slot[1]
    $dir = Join-Path $base ("w{0}" -f $w)
    $seed = $SeedBase + $w * 100000 + $i * 2000
    foreach ($tail in @("obs-$i.jsonl", "games-$i.jsonl", "games-$i.jsonl.truth.jsonl", "err-$i.log", "out-$i.log")) {
      $p = Join-Path $dir $tail; if (Test-Path $p) { Remove-Item $p -Force }
    }
    $a = @('hidden','--suite','classic','--games',"$PerProc",'--seeds',"$seed..$($seed + $PerProc - 1)",'--workers',"$Workers",'--policy','greedy','--obs-games',"$PerProc",'--obs-out',(Join-Path $dir "obs-$i.jsonl"),'--games-out',(Join-Path $dir "games-$i.jsonl"),'--light')
    $p = Start-Process -FilePath $exe -ArgumentList $a -WorkingDirectory $root -RedirectStandardOutput (Join-Path $dir "out-$i.log") -RedirectStandardError (Join-Path $dir "err-$i.log") -WindowStyle Hidden -PassThru
    $ps += $p
  }
  foreach ($p in $ps) { $p.WaitForExit() }
  $ok = ($ps | Where-Object ExitCode -eq 0).Count; $fail = $ps.Count - $ok
  Add-Content $log ("[{0}] batch={1} ok={2} fail={3}" -f (Get-Date -Format 'HH:mm:ss'), ($b/$Procs), $ok, $fail)
  Write-Host ("[{0}] batch={1} ok={2} fail={3}" -f (Get-Date -Format 'HH:mm:ss'), ($b/$Procs), $ok, $fail)
}

# 汇总 decisions
$decisions = 0
for ($w = 6; $w -le 13; $w++) {
  $dir = Join-Path $base ("w{0}" -f $w)
  if (-not (Test-Path $dir)) { continue }
  Get-ChildItem $dir -Filter 'err-*.log' | ForEach-Object {
    foreach ($ln in [IO.File]::ReadAllLines($_.FullName)) {
      if ($ln -match '"decisions":(\d+)') { $decisions += [int]$Matches[1] }
    }
  }
}
Add-Content $log ("[{0}] retry done decisions={1}" -f (Get-Date -Format 'HH:mm:ss'), $decisions)
Write-Host "[retry] decisions=$decisions"
