# KAMIDAI v7.8 · data-v3 全量并行重建（v7.8 编码：武器攻/耐入 global、ACTIVATE_LOCATION 动作类型）
# 独立 python worker（规避 Windows spawn 不稳定），BelowNormal 低优先级，不抢 100M/HsSim；
# 输出写到 training/v77/data-v3，不覆盖旧 data-v2。
#
# 用法：powershell -File scripts/v78-build-data-v3.ps1 [-Workers 3] [-RowsPerShard 50000]
param(
    [int]$Workers = 3,
    [int]$RowsPerShard = 50000
)

$ErrorActionPreference = 'Stop'
$root = 'D:\DSH\Future\kamidai'
$py = 'C:\Users\Admir\AppData\Local\Programs\Python\Python312\python.exe'
$v77 = Join-Path $root 'training/v77'
$out = Join-Path $v77 'data-v3'

New-Item -ItemType Directory -Force -Path $out | Out-Null
Set-Content -Path (Join-Path $v77 'build-data-v3.pid') -Value $PID -Encoding ascii

$workerPids = @()
foreach ($k in 0..($Workers - 1)) {
    $argList = @(
        'training/v77/build_data_v2.py',
        '--no-resume',
        '--worker-id', $k,
        '--workers', $Workers,
        '--rows-per-shard', $RowsPerShard,
        '--out', $out
    )
    $p = Start-Process -FilePath $py -ArgumentList $argList -WorkingDirectory $root `
        -RedirectStandardOutput (Join-Path $v77 "build-v3-worker-$k.log") `
        -RedirectStandardError (Join-Path $v77 "build-v3-worker-$k.err") `
        -PassThru -WindowStyle Hidden
    $p.PriorityClass = [Diagnostics.ProcessPriorityClass]::BelowNormal
    $workerPids += $p.Id
    Set-Content -Path (Join-Path $v77 "build-v3-worker-$k.pid") -Value $p.Id -Encoding ascii
    Write-Output "v78 v3 worker $k started PID $($p.Id)"
}

while ($workerPids | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue }) {
    Start-Sleep -Seconds 15
}

& $py 'training/v77/build_data_v2.py' --merge --out $out
Write-Output "v78 data-v3 build finished; coordinator PID $($PID)"
