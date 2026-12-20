# KAMIDAI v7.7 表征升级 · v3 结束后自动接续 V77 GPU 放量训练（只启动一次，不抢跑）
#
# 不再死等 builder 跑完全量：v3 退出且 v3Done 后，只要 data-v2 已有足够完整分片
# （默认 ≥1.5M 决策 且 ≥30 分片；已落盘 .npz 均为 flush 边界完整 part），就用当前快照
# 生成 provisional manifest（partial=true），立刻启动 V77 GPU 训练；builder 继续补剩余
# 分片，后续可由脚本/人工 resume 全量。
#
# 启动条件（三者同时满足）：
#   1) v3 trainer 进程（命令行含 train14m_full.py）已退出；
#   2) v3 训练完成：result-14m-full-v3.json 标记 done=true，或日志出现 EPOCH 6；
#   3) provisional 就绪：已落盘完整分片 ≥ MinRows 决策 且 ≥ MinShards 分片。
#
# 用法：powershell -File scripts/v77-rep-auto-after-v3.ps1 [-PollSec 60] [-MinRows 1500000] [-MinShards 30]
param(
    [int]$PollSec = 60,
    [int]$MinRows = 1500000,
    [int]$MinShards = 30
)

$ErrorActionPreference = 'Continue'
$root = 'D:\DSH\Future\kamidai'
$v77 = Join-Path $root 'training/v77'
$sysPy = 'C:\Users\Admir\AppData\Local\Programs\Python\Python312\python.exe'
$venvPy = 'D:\DSH\Future\kamidai\.tmp\torch-cuda-venv\Scripts\python.exe'
$v3Log = Join-Path $root 'training/v75/scaling/train-14m-full-v3.log'
$v3Result = Join-Path $root 'training/v75/scaling/result-14m-full-v3.json'
$pidFile = Join-Path $v77 'train-v77-full.pid'
$launchMarker = Join-Path $v77 'train-v77-full.launched'

$script:nf = 0


function Test-V3Alive {
    $procs = Get-CimInstance Win32_Process -Filter "Name='python.exe'" |
        Where-Object { $_.CommandLine -match 'train14m_full\.py' }
    return [bool]$procs
}

function Test-V3Done {
    if (Test-Path $v3Result) {
        try {
            $j = Get-Content $v3Result -Raw | ConvertFrom-Json
            if ($j.done -eq $true) { return $true }
        } catch { }
    }
    if (Test-Path $v3Log) {
        $tail = Get-Content $v3Log -Tail 200
        if ($tail -match 'EPOCH 6\b') { return $true }
    }
    return $false
}

function Test-ProvisionalReady {
    # 扫描当前已落盘分片，写 provisional manifest，并返回是否达到门槛
    $outDir = Join-Path $v77 'data-v2'
    try {
        $json = & $sysPy 'training/v77/build_data_v2.py' --provisional --out $outDir `
            --min-rows $MinRows --min-shards $MinShards
        $s = ($json | ConvertFrom-Json)
        $script:nf = [int]$s.shards
        return [bool]$s.ready
    } catch {
        return $false
    }
}

while (-not (Test-Path $launchMarker)) {
    $alive = Test-V3Alive
    $done = Test-V3Done
    $ready = Test-ProvisionalReady
    $ts = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
    Write-Output "[$ts] v3Alive=$alive v3Done=$done provisionalReady=$ready shards=$($script:nf)"

    if ((-not $alive) -and $done -and $ready) {
        $resume = Test-Path (Join-Path $v77 'weights-v77-full.pt')
        $valShards = [Math]::Min(6, $script:nf)
        $argList = @(
            '-m', 'training.v77.train_v77',
            '--epochs', '3', '--batch', '512',
            '--lr', '2e-4', '--wd', '1e-4', '--dropout', '0.1',
            '--tag', 'v77-full', '--device', 'cuda',
            '--val-shards', "$valShards", '--patience', '2', '--grad-clip', '1.0'
        )
        if ($resume) { $argList += '--resume'; $argList += '1' }

        $p = Start-Process -FilePath $venvPy -ArgumentList $argList -WorkingDirectory $root `
            -RedirectStandardOutput (Join-Path $v77 'train-v77-full.log') `
            -RedirectStandardError (Join-Path $v77 'train-v77-full.err') `
            -PassThru -WindowStyle Hidden

        Set-Content -Path $pidFile -Value $p.Id -Encoding ascii
        Set-Content -Path $launchMarker -Value ("launchedAt=" + (Get-Date) + " shards=$($script:nf) valShards=$valShards") -Encoding ascii
        Write-Output "v77 full GPU train launched PID $($p.Id) resume=$resume shards=$($script:nf) valShards=$valShards"
        break
    }
    Start-Sleep -Seconds $PollSec
}
