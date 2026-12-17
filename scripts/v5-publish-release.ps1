# KAMIDAI v5.5 · 把本地构建好的 APK / Web zip 发布为一个新的 GitHub Release
# 用法：powershell -ExecutionPolicy Bypass -File scripts\v5-publish-release.ps1 [-Repo Lucy2025-creator/kamidai] [-Tag v5.5.0-local.20261218-1200] [-DryRun]
# 认证：优先环境变量 GITHUB_TOKEN；否则从 git credential（Windows 凭据管理器里已存的 GitHub 凭据）读取。
param(
  [string]$Repo = 'Lucy2025-creator/kamidai',
  [string]$Tag = '',
  [string]$Title = '',
  [string]$Notes = '',
  [string[]]$Files = @(),
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$pkg = Get-Content (Join-Path $root 'package.json') -Raw -Encoding utf8 | ConvertFrom-Json
$version = $pkg.version
if (-not $Tag) { $Tag = 'v' + $version + '-local.' + (Get-Date -Format 'yyyyMMdd-HHmm') }
if (-not $Files -or $Files.Count -eq 0) {
  $Files = @((Join-Path $root 'release\KAMIDAI-android.apk'), (Join-Path $root 'release\KAMIDAI-web.zip'))
}
$Files = @($Files | Where-Object { $_ -and (Test-Path $_) } | ForEach-Object { (Resolve-Path $_).Path })
if ($Files.Count -eq 0) { throw '没有可发布的文件（请先运行 build-web.ps1 / build-android.ps1）' }

$sha = 'unknown'
try { $sha = (& git -C $root rev-parse --short HEAD 2>$null) } catch { }
if (-not $Title) { $Title = 'KAMIDAI v' + $version + ' · 本地自动发布 · ' + (Get-Date -Format 'yyyy-MM-dd HH:mm') }
if (-not $Notes) {
  $rows = @()
  foreach ($f in $Files) {
    $fi = Get-Item $f
    $rows += ('| `' + $fi.Name + '` | ' + [math]::Round($fi.Length / 1MB, 2) + ' MB |')
  }
  $Notes = @"
## 神代牌战 KAMIDAI v$version · 自动发布

- 提交：``$sha``
- 构建时间：$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
- 本 Release 由本地自动更新脚本 ``scripts/v5-auto-update.ps1`` 发布（与 GitHub Actions 每日自动发布同格式）。

### 下载
| 文件 | 大小 |
| --- | --- |
$($rows -join "`n")

> 应用内主页会自动检测最新 Release 并提示下载更新。
"@
}

$token = $env:GITHUB_TOKEN
if (-not $token -or -not $token.Trim()) {
  $lines = @('protocol=https', 'host=github.com', '') | git credential fill 2>$null
  foreach ($l in $lines) { if ($l -match '^password=(.+)$') { $token = $Matches[1] } }
}
if (-not $token) { throw '未找到 GitHub 凭据（设置 GITHUB_TOKEN 或先登录 git credential）' }

if ($DryRun) {
  Write-Output ("[dry-run] repo=$Repo tag=$Tag title=$Title")
  $Files | ForEach-Object { Write-Output ("[dry-run] asset: $_ (" + [math]::Round((Get-Item $_).Length / 1MB, 2) + " MB)") }
  Write-Output ("[dry-run] notes:`n" + $Notes)
  exit 0
}

Add-Type -AssemblyName System.Net
$headers = @{
  Authorization          = 'Bearer ' + $token
  'User-Agent'           = 'kamidai-release-script'
  Accept                 = 'application/vnd.github+json'
  'X-GitHub-Api-Version' = '2022-11-28'
}
$payload = @{
  tag_name         = $Tag
  target_commitish = 'main'
  name             = $Title
  body             = $Notes
  draft            = $false
  prerelease       = $false
  make_latest      = 'true'
} | ConvertTo-Json -Depth 4 -Compress

$rel = $null
$attempts = @($Tag)
for ($i = 0; $i -lt 3 -and -not $rel; $i++) {
  $useTag = $attempts[$i]
  $payloadTag = $payload -replace ('"tag_name":"' + [regex]::Escape($Tag) + '"'), ('"tag_name":"' + $useTag + '"')
  try {
    $rel = Invoke-RestMethod -Uri ("https://api.github.com/repos/$Repo/releases") -Method Post -Headers $headers -Body ([System.Text.Encoding]::UTF8.GetBytes($payloadTag)) -ContentType 'application/json; charset=utf-8' -TimeoutSec 60
  } catch {
    $msg = $_.Exception.Message
    try { $msg += ' ' + $_.ErrorDetails.Message } catch { }
    if ($msg -match 'already_exists') {
      $attempts += ($Tag + '-' + (Get-Date -Format 'HHmmss') + '-' + $i)
      $attempts = $attempts | Select-Object -Unique
    } else { throw ("创建 Release 失败：" + $msg) }
  }
}
if (-not $rel) { throw '创建 Release 失败' }
Write-Output ("Release 已创建：" + $rel.html_url)

foreach ($f in $Files) {
  $fi = Get-Item $f
  $name = $fi.Name
  $uploadUrl = "https://uploads.github.com/repos/$Repo/releases/$($rel.id)/assets?name=" + [uri]::EscapeDataString($name)
  Write-Output ("上传 " + $name + " (" + [math]::Round($fi.Length / 1MB, 2) + " MB)...")
  $wc = New-Object System.Net.WebClient
  $wc.Headers.Add('Authorization', 'Bearer ' + $token)
  $wc.Headers.Add('User-Agent', 'kamidai-release-script')
  $wc.Headers.Add('Content-Type', 'application/octet-stream')
  $wc.Headers.Add('Accept', 'application/vnd.github+json')
  try {
    $resp = $wc.UploadFile($uploadUrl, 'POST', $f)
    $j = [System.Text.Encoding]::UTF8.GetString($resp) | ConvertFrom-Json
    Write-Output ("  -> OK " + $j.browser_download_url)
  } finally { $wc.Dispose() }
}
Write-Output ("完成：" + $rel.html_url)