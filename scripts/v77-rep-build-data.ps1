# KAMIDAI v7.7 表征升级 · 全量 data-v2 并行构建（N 个独立 python worker，CPU 低优先级，不抢 v3 GPU）
# 每个 worker 一个进程（规避 Windows multiprocessing spawn 不稳定），写互不重叠的分片；
# 协调器等待全部 worker 结束后执行 --merge 汇总 manifest。
#
# 用法：powershell -File scripts/v77-rep-build-data.ps1 [-Workers 3] [-RowsPerShard 50000]
param(
    [int]$Workers = 3,
    [int]$RowsPerShard = 50000
)

$ErrorActionPreference = 'Stop'
$root = 'D:\DSH\Future\kamidai'
$py = 'C:\Users\Admir\AppData\Local\Programs\Python\Python312\python.exe'
$out = Join-Path $root 'training/v77'

# 协调器 pid 写入 build-data-v2.pid（watcher 据此判断构建是否仍在进行）
Set-Content -Path (Join-Path $out 'build-data-v2.pid') -Value $PID -Encoding ascii

$workerPids = @()
foreach ($k in 0..($Workers - 1)) {
    $argList = @(
        'training/v77/build_data_v2.py',
        '--no-resume',
        '--worker-id', $k,
        '--workers', $Workers,
        '--rows-per-shard', $RowsPerShard
    )
    $p = Start-Process -FilePath $py -ArgumentList $argList -WorkingDirectory $root `
        -RedirectStandardOutput (Join-Path $out "build-worker-$k.log") `
        -RedirectStandardError (Join-Path $out "build-worker-$k.err") `
        -PassThru -WindowStyle Hidden
    $p.PriorityClass = [Diagnostics.ProcessPriorityClass]::BelowNormal
    $workerPids += $p.Id
    Set-Content -Path (Join-Path $out "build-worker-$k.pid") -Value $p.Id -Encoding ascii
    Write-Output "v77 worker $k started PID $($p.Id)"
}

# 等待全部 worker 结束（低优先级轮询）
while ($workerPids | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue }) {
    Start-Sleep -Seconds 15
}

# 汇总分片为最终 manifest
& $py 'training/v77/build_data_v2.py' --merge --out (Join-Path $out 'data-v2')
Write-Output "v77 data build finished; coordinator PID $($PID)"
