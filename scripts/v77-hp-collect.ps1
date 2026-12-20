# KAMIDAI v7.7 · HP 满血主陪练轨迹采集器（离线研究，可续跑，并发 ≤2）
#
# 用法：
#   pwsh scripts/v77-hp-collect.ps1 -GamesPerDeck 40 -Concurrency 2
#   pwsh scripts/v77-hp-collect.ps1 -GamesMap "ladder_wild_quest-druid:50,ladder_wild_quest-warlock:50,ext_npc_npc-warrior-egg:50,hist_053:40,solo_7:40,starter_demonhunter:40"
#   pwsh scripts/v77-hp-collect.ps1 -OurPolicy v77 -V77Weights "training/v77/hp-train/checkpoints/weights-v77-hp-r2-best.pt"
#
# 行为：
#   * 对弱项牌组跑镜像对局（双方换边），HP 每个决策落盘轨迹；
#   * 每个牌组一条轨迹 jsonl；已存在且非空则跳过（续跑）；
#   * 并发上限 2；进程优先级 BelowNormal；不占用 v3 训练 / fast HsSim / monitor；
#   * HP 第三方 AGPL 源码/权重仅留 .tmp，不并入发布产物；观测掩码见宿主 BenchObserver。

param(
    [int]$GamesPerDeck = 40,
    [string]$GamesMap = "",
    [int]$Concurrency = 1,
    [int]$SeedStart = 77001,
    [string]$Prefix = "expand",
    [string]$Weights = "src/v5/expert-weights.js",
    [string]$OurPolicy = "node",
    [string]$V77Weights = ""
)

$ErrorActionPreference = "Stop"
$Root = "D:\DSH\Future\kamidai"
$HostExe = Join-Path $Root ".tmp\hp-v77-host\bin\Release\net10.0\HpBridgeHostV77.exe"
$Python = Join-Path $Root ".tmp\torch-cuda-venv\Scripts\python.exe"
$Checkpoint = Join-Path $Root ".tmp\hp-checkpoints\hearthpilot-r12-eotv3-18k.pt"
$DeckFile = Join-Path $Root "training\v77\hp-train\weak-decks.json"
$OutDir = Join-Path $Root ".tmp\hp-v77-out"
$TrajDir = Join-Path $OutDir "trajectories"
New-Item -ItemType Directory -Force -Path $OutDir, $TrajDir | Out-Null

if (-not (Test-Path $HostExe)) { throw "宿主未构建: $HostExe（先跑 .tmp/hp-v77-host 构建步骤）" }
if (-not (Test-Path $Python)) { throw "torch venv 缺失: $Python" }

$env:DOTNET_ROOT = Join-Path $Root ".tmp\dotnet-sdk"
$env:DOTNET_CLI_HOME = Join-Path $Root ".tmp\dotnet-home"
$env:HOME = Join-Path $Root ".tmp\dotnet-home"
$env:TEMP = Join-Path $Root ".tmp\msbuild-temp"
$env:TMP = Join-Path $Root ".tmp\msbuild-temp"

$countMap = @{}
if ($GamesMap -ne "") {
    foreach ($pair in $GamesMap.Split(",")) {
        $kv = $pair.Split(":")
        if ($kv.Count -eq 2) { $countMap[$kv[0].Trim()] = [int]$kv[1].Trim() }
    }
}

$manifest = Get-Content $DeckFile -Raw | ConvertFrom-Json
$targets = $manifest.decks

$jobs = @()
foreach ($deck in $targets) {
    $did = $deck.id
    $games = if ($countMap.ContainsKey($did)) { $countMap[$did] } else { $GamesPerDeck }
    $traj = Join-Path $TrajDir ("{0}-{1}.jsonl" -f $Prefix, $did)
    $game = Join-Path $OutDir ("{0}-{1}.jsonl" -f $Prefix, $did)
    if ((Test-Path $traj) -and ((Get-Item $traj).Length -gt 0)) {
        Write-Host "[collect] 跳过 $did（轨迹已存在）"
        continue
    }
    $argList = @(
        "--root", $Root,
        "--python", $Python, "--checkpoint", $Checkpoint,
        "--games", $games, "--mirror", "--decks", $did,
        "--deck-file", $DeckFile, "--out", $game, "--traj-out", $traj,
        "--seed-start", $SeedStart,
        "--our-policy", $OurPolicy
    )
    if ($OurPolicy -eq "v77") {
        $argList += @("--v77-weights", (Join-Path $Root $V77Weights))
    } else {
        $argList += @("--weights", $Weights)
    }
    Write-Host "[collect] 启动 $did ($games 局镜像, policy=$OurPolicy)"
    $p = Start-Process -FilePath $HostExe -ArgumentList $argList -PassThru -NoNewWindow `
        -RedirectStandardOutput (Join-Path $OutDir ("{0}-{1}.log" -f $Prefix, $did)) `
        -RedirectStandardError (Join-Path $OutDir ("{0}-{1}.err.log" -f $Prefix, $did))
    try { $p.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::BelowNormal } catch { }
    $jobs += $p
    if ($jobs.Count -ge $Concurrency) {
        $jobs | Wait-Process -Timeout 3600
        $jobs = @()
    }
}
if ($jobs.Count -gt 0) { $jobs | Wait-Process -Timeout 3600 }

# 汇总
$summary = @()
foreach ($deck in $targets) {
    $did = $deck.id
    $game = Join-Path $OutDir ("{0}-{1}.jsonl" -f $Prefix, $did)
    if (Test-Path $game) {
        $rows = Get-Content $game | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json }
        $w = ($rows | Where-Object { $_.kamidaWon }).Count
        $l = ($rows | Where-Object { $_.winner -ne 0 -and -not $_.kamidaWon }).Count
        $d = ($rows | Where-Object { $_.winner -eq 0 }).Count
        $f = ($rows | Where-Object { $_.failure }).Count
        $hpDec = ($rows | Measure-Object -Property hpDecisions -Sum).Sum
        $hpFail = ($rows | Measure-Object -Property hpFailures -Sum).Sum
        $n = $w + $l + $d
        $summary += [pscustomobject]@{
            deck = $did; games = $n; wins = $w; losses = $l; draws = $d; failures = $f
            hpDecisions = [int]$hpDec; hpFailures = [int]$hpFail
            winrate = if ($n) { [math]::Round(($w + 0.5 * $d) / $n, 4) } else { $null }
        }
    }
}
$summary | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $OutDir ("{0}-summary.json" -f $Prefix)) -Encoding UTF8
$summary | Format-Table -AutoSize
Write-Host "[collect] 完成，轨迹目录: $TrajDir"
