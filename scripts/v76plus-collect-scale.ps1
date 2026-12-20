# v7.6 scaling 扩采：新 wave（默认 w6 起），分片 1500 局/进程，保守并行避免与 14M 训练 / fast pipeline 抢满 24 核。
# 不修改 v75plus-collect-scale.ps1；原始观测落 .tmp/v75plus-data/w{wave}/obs-{i}.jsonl + games-{i}.jsonl（truth sidecar 训练侧不读取）。
# 用法：pwsh scripts/v76plus-collect-scale.ps1 -Waves 8 -StartWave 6 -PerProc 1500 -Procs 6 -Workers 4
param(
  [int]$Waves = 8,
  [int]$StartWave = 6,
  [int]$PerProc = 1500,
  [int]$Procs = 6,
  [int]$Workers = 4,
  [int]$SeedBase = 9600000
)
$root = 'D:\DSH\Future\kamidai'
$exe = Join-Path $root '.tmp\hssim-v74\HsSim.exe'
$base = Join-Path $root '.tmp\v75plus-data'
$log = Join-Path $base 'collect-v76-progress.log'
if (-not (Test-Path $exe)) { Write-Error "HsSim 未找到: $exe"; exit 1 }

for ($w = $StartWave; $w -lt $StartWave + $Waves; $w++) {
  $dir = Join-Path $base ("w{0}" -f $w)
  New-Item -ItemType Directory -Force $dir | Out-Null
  $ps = @()
  for ($i = 0; $i -lt $Procs; $i++) {
    $seed = $SeedBase + $w * 100000 + $i * 2000
    $a = @('hidden','--suite','classic','--games',"$PerProc",'--seeds',"$seed..$($seed + $PerProc - 1)",'--workers',"$Workers",'--policy','greedy','--obs-games',"$PerProc",'--obs-out',(Join-Path $dir "obs-$i.jsonl"),'--games-out',(Join-Path $dir "games-$i.jsonl"),'--light')
    $p = Start-Process -FilePath $exe -ArgumentList $a -WorkingDirectory $root -RedirectStandardOutput (Join-Path $dir "out-$i.log") -RedirectStandardError (Join-Path $dir "err-$i.log") -WindowStyle Hidden -PassThru
    $ps += $p
  }
  $ok = 0; $fail = 0
  foreach ($p in $ps) { $p.WaitForExit(); if ($p.ExitCode -eq 0) { $ok++ } else { $fail++ } }
  $games = 0; $decisions = 0
  Get-ChildItem $dir -Filter 'games-*.jsonl' -ErrorAction SilentlyContinue | ForEach-Object { $games += [IO.File]::ReadAllLines($_.FullName).Count }
  Get-ChildItem $dir -Filter 'err-*.log' -ErrorAction SilentlyContinue | ForEach-Object {
    foreach ($ln in [IO.File]::ReadAllLines($_.FullName)) {
      if ($ln -match '"decisions":(\d+)') { $decisions += [int]$Matches[1] }
    }
  }
  Add-Content $log ("[{0}] wave={1} ok={2} fail={3} games={4} decisions={5}" -f (Get-Date -Format 'HH:mm:ss'), $w, $ok, $fail, $games, $decisions)
  Write-Host ("[{0}] wave={1} ok={2} fail={3} games={4} decisions={5}" -f (Get-Date -Format 'HH:mm:ss'), $w, $ok, $fail, $games, $decisions)
}
