# v7.5+ 高速带标签观测采集：12 个内存安全分片 ×1500 局/片 × waves，每波约 25s/18k 局
# 输出: .tmp/v75plus-data/w{wave}/obs-{i}.jsonl + games-{i}.jsonl（含 truth sidecar 但训练侧不读取）
param([int]$Waves = 5, [int]$StartWave = 1, [int]$PerProc = 1500, [int]$Procs = 12, [int]$Workers = 6)
$root = 'D:\DSH\Future\kamidai'
$exe = Join-Path $root '.tmp\hssim-v74\HsSim.exe'
$base = Join-Path $root '.tmp\v75plus-data'
for ($w = $StartWave; $w -lt $StartWave + $Waves; $w++) {
  $dir = Join-Path $base ("w{0}" -f $w)
  New-Item -ItemType Directory -Force $dir | Out-Null
  $ps = @()
  for ($i = 0; $i -lt $Procs; $i++) {
    $seed = 9000000 + $w * 100000 + $i * 2000
    $a = @('hidden','--suite','classic','--games',"$PerProc",'--seeds',"$seed..$($seed + $PerProc - 1)",'--workers',"$Workers",'--policy','greedy','--obs-games',"$PerProc",'--obs-out',(Join-Path $dir "obs-$i.jsonl"),'--games-out',(Join-Path $dir "games-$i.jsonl"),'--light')
    $p = Start-Process -FilePath $exe -ArgumentList $a -WorkingDirectory $root -RedirectStandardOutput (Join-Path $dir "out-$i.log") -RedirectStandardError (Join-Path $dir "err-$i.log") -WindowStyle Hidden -PassThru
    $ps += $p
  }
  $ok = 0; $fail = 0
  foreach ($p in $ps) { $p.WaitForExit(); if ($p.ExitCode -eq 0) { $ok++ } else { $fail++ } }
  $lines = 0
  Get-ChildItem $dir -Filter 'obs-*.jsonl' -ErrorAction SilentlyContinue | ForEach-Object { $lines += (Get-Content $_.FullName -ReadCount 0 | Measure-Object -Line).Lines }
  Add-Content (Join-Path $base 'collect-progress.log') ("[{0}] wave={1} ok={2} fail={3} obsLines={4}" -f (Get-Date -Format 'HH:mm:ss'), $w, $ok, $fail, $lines)
}