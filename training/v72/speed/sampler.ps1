# 采样 HsSim 进程 CPU% 与 RSS，以及整机 CPU 负载；用法: pwsh sampler.ps1 <seconds> <out.csv>
param(
  [int]$Seconds = 40,
  [string]$Out = "D:\DSH\Future\kamidai\training\v72\speed\sample.csv"
)
$rows = @()
$end = (Get-Date).AddSeconds($Seconds)
$prev = @{}
while ((Get-Date) -lt $end) {
  $cpuTotal = (Get-Counter '\Processor(_Total)\% Processor Time' -ErrorAction SilentlyContinue).CounterSamples.CookedValue
  $procs = Get-Process HsSim -ErrorAction SilentlyContinue
  $now = Get-Date
  foreach ($p in $procs) {
    $key = $p.Id
    $cpu = $p.CPU
    $rows += [pscustomobject]@{
      time = $now.ToString('HH:mm:ss.fff')
      pid = $p.Id
      cpuSec = [math]::Round($cpu, 2)
      rssMB = [int]($p.WorkingSet64 / 1MB)
      cpuTotal = [math]::Round($cpuTotal, 1)
    }
  }
  Start-Sleep -Milliseconds 1000
}
$rows | Export-Csv -Path $Out -NoTypeInformation -Encoding UTF8
$agg = $rows | Group-Object pid | ForEach-Object {
  [pscustomobject]@{ pid = $_.Name; rssMB_max = ($_.Group.rssMB | Measure-Object -Maximum).Maximum; cpuSec_sum = [math]::Round(($_.Group.cpuSec | Measure-Object -Sum).Sum, 2) }
}
$agg | Format-Table -AutoSize
"rows=$($rows.Count) cpuTotal_avg=$([math]::Round(($rows.cpuTotal | Measure-Object -Average).Average,1))"
