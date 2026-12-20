# v7.7 教师数据扩采：低并发（2 进程 × 2 线程），避免抢 v3 训练 / fast pipeline 的 CPU。
# 教师轮转：score(35%) / mcts(30%) / v74sample(25%) / greedy(10%)；raw 落 .tmp/v77-teacher-data/t{policy}/
# 不读取 truth sidecar；0 泄漏审计在 prepare 脚本落盘后复扫。
# 用法：pwsh scripts/v77-collect-teacher.ps1 -Waves 35 -StartWave 6 -PerProc 1500 -Procs 2 -Workers 2
param(
  [int]$Waves = 35,
  [int]$StartWave = 6,
  [int]$PerProc = 1500,
  [int]$Procs = 2,
  [int]$Workers = 2,
  [int]$SeedBase = 9800000
)
$root = 'D:\DSH\Future\kamidai'
$exe = Join-Path $root '.tmp\hssim-v74\HsSim.exe'
$base = Join-Path $root '.tmp\v77-teacher-data'
$log = Join-Path $base 'collect-v77-progress.log'
if (-not (Test-Path $exe)) { Write-Error "HsSim 未找到: $exe"; exit 1 }

# 加权轮转表（顺序重复即权重）：v77 以非 greedy 的 score/mcts 为主
$rotation = @('score','score','mcts')

for ($w = $StartWave; $w -lt $StartWave + $Waves; $w++) {
  $teacher = $rotation[($w - $StartWave) % $rotation.Count]
  $dir = Join-Path $base $teacher
  New-Item -ItemType Directory -Force $dir | Out-Null
  $ps = @()
  for ($i = 0; $i -lt $Procs; $i++) {
    $seed = $SeedBase + $w * 100000 + $i * 2000
    $a = @('hidden','--suite','classic','--policy',$teacher,'--games',"$PerProc",'--seeds',"$seed..$($seed + $PerProc - 1)",'--workers',"$Workers",'--obs-games',"$PerProc",'--obs-out',(Join-Path $dir "obs-$w-$i.jsonl"),'--games-out',(Join-Path $dir "games-$w-$i.jsonl"),'--light')
    $p = Start-Process -FilePath $exe -ArgumentList $a -WorkingDirectory $root -RedirectStandardOutput (Join-Path $dir "out-$w-$i.log") -RedirectStandardError (Join-Path $dir "err-$w-$i.log") -WindowStyle Hidden -PassThru
    $ps += $p
  }
  foreach ($p in $ps) { $p.WaitForExit() }
  $ok = ($ps | Where-Object ExitCode -eq 0).Count; $fail = $ps.Count - $ok
  $games = 0; $decisions = 0
  Get-ChildItem $dir -Filter 'games-*.jsonl' -ErrorAction SilentlyContinue | Where-Object {$_.Name -notlike '*.truth.*'} | ForEach-Object { $games += [IO.File]::ReadAllLines($_.FullName).Count }
  Get-ChildItem $dir -Filter 'err-*.log' -ErrorAction SilentlyContinue | ForEach-Object {
    foreach ($ln in [IO.File]::ReadAllLines($_.FullName)) { if ($ln -match '"decisions":(\d+)') { $decisions += [int]$Matches[1] } }
  }
  Add-Content $log ("[{0}] wave={1} teacher={2} ok={3} fail={4} games={5} decisions={6}" -f (Get-Date -Format 'HH:mm:ss'), $w, $teacher, $ok, $fail, $games, $decisions)
  Write-Host ("[{0}] wave={1} teacher={2} ok={3} fail={4} games={5} decisions={6}" -f (Get-Date -Format 'HH:mm:ss'), $w, $teacher, $ok, $fail, $games, $decisions)
}
