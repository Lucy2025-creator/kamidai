# v7.6 三次重试：剩余槽位 500 局分片，stdout/stderr 重定向到文件（避免管道缓冲挂起），单进程顺序执行，2 线程。
# 用法：pwsh scripts/v76plus-collect-retry3.ps1
param(
  [int]$Chunks = 3,
  [int]$ChunkGames = 500,
  [int]$Workers = 2,
  [int]$SeedBase = 9600000
)
$root = 'D:\DSH\Future\kamidai'
$exe = Join-Path $root '.tmp\hssim-v74\HsSim.exe'
$base = Join-Path $root '.tmp\v75plus-data'
$log = Join-Path $base 'collect-v76-retry3.log'

$failed = @(
  @(9,0), @(10,0), @(10,3),
  @(11,1), @(12,2), @(12,5)
)

# 清残缺主文件与 tmp
foreach ($slot in $failed) {
  $w=$slot[0]; $i=$slot[1]; $dir=Join-Path $base ("w{0}" -f $w)
  foreach ($tail in @("obs-$i.jsonl","games-$i.jsonl","games-$i.jsonl.truth.jsonl")) {
    $p=Join-Path $dir $tail; if (Test-Path $p) { Remove-Item $p -Force }
  }
  Get-ChildItem $dir -Filter "tmp-*-$i-*.jsonl" -ErrorAction SilentlyContinue | Remove-Item -Force
}

$slotNo = 0
foreach ($slot in $failed) {
  $w=$slot[0]; $i=$slot[1]; $dir=Join-Path $base ("w{0}" -f $w)
  $seed0 = $SeedBase + $w*100000 + $i*2000
  $okAll = $true
  for ($k=0; $k -lt $Chunks; $k++) {
    $tmpObs = Join-Path $dir ("tmp-obs-$i-$k.jsonl")
    $tmpG = Join-Path $dir ("tmp-games-$i-$k.jsonl")
    $outF = Join-Path $dir ("tmp-out-$i-$k.log")
    $errF = Join-Path $dir ("tmp-err-$i-$k.log")
    foreach ($f in @($tmpObs,$tmpG,$outF,$errF)) { if (Test-Path $f) { Remove-Item $f -Force } }
    $a = @('hidden','--suite','classic','--games',"$ChunkGames",'--seeds',"$($seed0 + $k*$ChunkGames)..$($seed0 + $k*$ChunkGames + $ChunkGames - 1)",'--workers',"$Workers",'--policy','greedy','--obs-games',"$ChunkGames",'--obs-out',$tmpObs,'--games-out',$tmpG,'--light')
    $p = Start-Process -FilePath $exe -ArgumentList $a -WorkingDirectory $root -Wait -PassThru -WindowStyle Hidden `
      -RedirectStandardOutput $outF -RedirectStandardError $errF
    if ($p.ExitCode -ne 0) { $okAll = $false }
    Add-Content $log ("[{0}] w{1} i{2} k{3} exit={4}" -f (Get-Date -Format 'HH:mm:ss'), $w, $i, $k, $p.ExitCode)
  }
  if ($okAll) {
    $obsFiles = 0..($Chunks-1) | ForEach-Object { Join-Path $dir ("tmp-obs-$i-$_.jsonl") } | Where-Object { Test-Path $_ }
    $gFiles = 0..($Chunks-1) | ForEach-Object { Join-Path $dir ("tmp-games-$i-$_.jsonl") } | Where-Object { Test-Path $_ }
    [IO.File]::WriteAllLines((Join-Path $dir "obs-$i.jsonl"), ($obsFiles | ForEach-Object { [IO.File]::ReadAllLines($_) }))
    [IO.File]::WriteAllLines((Join-Path $dir "games-$i.jsonl"), ($gFiles | ForEach-Object { [IO.File]::ReadAllLines($_) }))
  }
  Get-ChildItem $dir -Filter "tmp-*-$i-*.jsonl" -ErrorAction SilentlyContinue | Remove-Item -Force
  $slotNo++
  Write-Host ("[{0}] slot {1}/{2} w{3} i{4} ok={5}" -f (Get-Date -Format 'HH:mm:ss'), $slotNo, $failed.Count, $w, $i, $okAll)
}

$obsDec = 0; $gameTot = 0
for ($w=6; $w -le 13; $w++) {
  $dir=Join-Path $base ("w{0}" -f $w)
  if (-not (Test-Path $dir)) { continue }
  Get-ChildItem $dir -Filter 'obs-*.jsonl' | Where-Object {$_.Name -notlike 'tmp-*'} | ForEach-Object { $obsDec += [IO.File]::ReadAllLines($_.FullName).Count }
  Get-ChildItem $dir -Filter 'games-*.jsonl' | Where-Object {$_.Name -notlike '*.truth.*' -and $_.Name -notlike 'tmp-*'} | ForEach-Object { $gameTot += [IO.File]::ReadAllLines($_.FullName).Count }
}
Add-Content $log ("[{0}] retry3 done obsLines={1} games={2}" -f (Get-Date -Format 'HH:mm:ss'), $obsDec, $gameTot)
Write-Host "[retry3] obsLines=$obsDec games=$gameTot"
