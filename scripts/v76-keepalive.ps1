# v7.6 训练守护（v3：v2 发散后降 lr 5e-5/加 z-loss）：监控 14M 全量 v2（10.23M 决策、正则+标签平滑）与 fast pipeline；异常退出自动续跑。
$root = 'D:\DSH\Future\kamidai'
$py = Join-Path $root '.tmp\torch-cuda-venv\Scripts\python.exe'
$node = 'C:\Users\Admir\AppData\Local\Doubao\User Data\sandbox_runtime\bases\443d029cf52a32ab98529bf54f395ce1\node\node.exe'
$wdlog = Join-Path $root 'training\v75\scaling\watchdog.log'
$tag = '14m-full-v3'
Set-Location $root
$env:TEMP = Join-Path $root '.tmp'; $env:TMP = $env:TEMP
while ($true) {
  try {
    $pidf = "training\v75\scaling\train-$tag.pid"; $resf = "training\v75\scaling\result-$tag.json"; $log = "training\v75\scaling\train-$tag.log"; $err = "training\v75\scaling\train-$tag.err.log"
    $tpid = if (Test-Path $pidf) { [int](Get-Content $pidf -ErrorAction SilentlyContinue) } else { 0 }
    $alive = $tpid -gt 0 -and (Get-Process -Id $tpid -ErrorAction SilentlyContinue)
    if (-not $alive) {
      $done = $false
      try { if (Test-Path $resf) { $rj = Get-Content $resf -Raw | ConvertFrom-Json; if ($rj.done -eq $true) { $done = $true } } } catch { }
      if (-not $done) {
        Add-Content $wdlog "$(Get-Date -Format s) $tag trainer not alive -> resume (done=false)"
        if (Test-Path $log) { Copy-Item $log "training\v75\scaling\train-$tag.prev.log" -Force -ErrorAction SilentlyContinue }
        $p = Start-Process -FilePath $py -ArgumentList 'training\v75\scaling\train14m_full.py','--epochs','6','--batch','512','--lr','5e-5','--wd','0.05','--dropout','0.15','--label-smooth','0.05','--policy-smooth','0.1','--z-loss','1e-4','--value-weight','0.4','--deck-weight','0.05','--bag-weight','0.02','--val-shards','6','--tag',$tag,'--resume','1' -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $log -RedirectStandardError $err -PassThru
        $p.Id | Set-Content $pidf
        Start-Sleep -Seconds 5
      }
    }
    $fpid = if (Test-Path '.tmp\v74-fast\pipeline.pid') { [int](Get-Content '.tmp\v74-fast\pipeline.pid' -ErrorAction SilentlyContinue) } else { 0 }
    $falive = $fpid -gt 0 -and (Get-Process -Id $fpid -ErrorAction SilentlyContinue)
    if (-not $falive) {
      $ftail = (Get-Content '.tmp\v74-fast\run-v76.out.log' -Tail 8 -ErrorAction SilentlyContinue) -join "`n"
      if ($ftail -notmatch '\[v74-fast\] DONE') {
        Add-Content $wdlog "$(Get-Date -Format s) fast pipeline not alive -> restart"
        if (Test-Path '.tmp\v74-fast\run-v76.out.log') { Copy-Item '.tmp\v74-fast\run-v76.out.log' '.tmp\v74-fast\run-v76.prev.log' -Force -ErrorAction SilentlyContinue }
        $p2 = Start-Process -FilePath $node -ArgumentList 'scripts\v74-fast-pipeline.mjs','--procs','4','--threads','4','--batch','16000','--durationSec','86400' -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput '.tmp\v74-fast\run-v76.out.log' -RedirectStandardError '.tmp\v74-fast\run-v76.err.log' -PassThru
        $p2.Id | Set-Content '.tmp\v74-fast\pipeline.pid'
        Start-Sleep -Seconds 5
      }
    }
  } catch { Add-Content $wdlog "$(Get-Date -Format s) watchdog error: $($_.Exception.Message)" }
  Start-Sleep -Seconds 30
}