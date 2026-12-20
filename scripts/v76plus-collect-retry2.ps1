# v7.6 二次重试：剩余 OOM 槽位按 500 局分片，单进程内存占用降到约 1/3；2 进程并发，2 线程。
# 分片产物先写 tmp，再合并回 obs-i.jsonl / games-i.jsonl；不读取 truth sidecar。
# 用法：pwsh scripts/v76plus-collect-retry2.ps1
param(
  [int]$Chunks = 3,
  [int]$ChunkGames = 500,
  [int]$Procs = 1,
  [int]$Workers = 2,
  [int]$SeedBase = 9600000
)
$root = 'D:\DSH\Future\kamidai'
$exe = Join-Path $root '.tmp\hssim-v74\HsSim.exe'
$base = Join-Path $root '.tmp\v75plus-data'
$log = Join-Path $base 'collect-v76-retry2.log'

$failed = @(
  @(7,2), @(9,0), @(10,0), @(10,3),
  @(11,1), @(12,2), @(12,5)
)

function Run-Chunk($w, $i, $k, $seed, $games) {
  $dir = Join-Path $base ("w{0}" -f $w)
  $tmpObs = Join-Path $dir ("tmp-obs-$i-$k.jsonl")
  $tmpG = Join-Path $dir ("tmp-games-$i-$k.jsonl")
  foreach ($f in @($tmpObs, $tmpG)) { if (Test-Path $f) { Remove-Item $f -Force } }
  $a = @('hidden','--suite','classic','--games',"$games",'--seeds',"$seed..$($seed + $games - 1)",'--workers',"$Workers",'--policy','greedy','--obs-games',"$games",'--obs-out',$tmpObs,'--games-out',$tmpG,'--light')
  $p = Start-Process -FilePath $exe -ArgumentList $a -WorkingDirectory $root -Wait -PassThru -WindowStyle Hidden
  return [pscustomobject]@{ exit=$p.ExitCode; obs=$tmpObs; games=$tmpG }
}

# 先清掉上一轮残缺主文件
foreach ($slot in $failed) {
  $w=$slot[0]; $i=$slot[1]; $dir=Join-Path $base ("w{0}" -f $w)
  foreach ($tail in @("obs-$i.jsonl","games-$i.jsonl","games-$i.jsonl.truth.jsonl")) {
    $p=Join-Path $dir $tail; if (Test-Path $p) { Remove-Item $p -Force }
  }
}

$idx=0
foreach ($slot in $failed) {
  $w=$slot[0]; $i=$slot[1]; $dir=Join-Path $base ("w{0}" -f $w)
  $seed0 = $SeedBase + $w*100000 + $i*2000
  $okAll = $true
  for ($k=0; $k -lt $Chunks; $k++) {
    $r = Run-Chunk $w $i $k ($seed0 + $k*$ChunkGames) $ChunkGames
    if ($r.exit -ne 0) { $okAll = $false }
    Add-Content $log ("[{0}] w{1} i{2} k{3} exit={4}" -f (Get-Date -Format 'HH:mm:ss'), $w, $i, $k, $r.exit)
  }
  if ($okAll) {
    $obsFiles = 0..($Chunks-1) | ForEach-Object { Join-Path $dir ("tmp-obs-$i-$_.jsonl") } | Where-Object { Test-Path $_ }
    $gFiles = 0..($Chunks-1) | ForEach-Object { Join-Path $dir ("tmp-games-$i-$_.jsonl") } | Where-Object { Test-Path $_ }
    $obsOut = Join-Path $dir "obs-$i.jsonl"
    $gOut = Join-Path $dir "games-$i.jsonl"
    [IO.File]::WriteAllLines($obsOut, ($obsFiles | ForEach-Object { [IO.File]::ReadAllLines($_) }))
    [IO.File]::WriteAllLines($gOut, ($gFiles | ForEach-Object { [IO.File]::ReadAllLines($_) }))
  }
  foreach ($f in (Get-ChildItem $dir -Filter "tmp-*-$i-*.jsonl")) { Remove-Item $f.FullName -Force }
  $idx++
  Write-Host ("[{0}] slot {1}/{2} w{3} i{4} ok={5}" -f (Get-Date -Format 'HH:mm:ss'), $idx, $failed.Count, $w, $i, $okAll)
}

# 汇总
$obsDec = 0; $gameTot = 0
for ($w=6; $w -le 13; $w++) {
  $dir=Join-Path $base ("w{0}" -f $w)
  if (-not (Test-Path $dir)) { continue }
  Get-ChildItem $dir -Filter 'obs-*.jsonl' | ForEach-Object { $obsDec += [IO.File]::ReadAllLines($_.FullName).Count }
  Get-ChildItem $dir -Filter 'games-*.jsonl' | Where-Object { $_.Name -notlike '*.truth.*' } | ForEach-Object { $gameTot += [IO.File]::ReadAllLines($_.FullName).Count }
}
Add-Content $log ("[{0}] retry2 done obsLines={1} games={2}" -f (Get-Date -Format 'HH:mm:ss'), $obsDec, $gameTot)
Write-Host "[retry2] obsLines=$obsDec games=$gameTot"
