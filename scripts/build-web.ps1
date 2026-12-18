# Build the deployable KAMIDAI web/PWA release.
# Outputs: dist/ (vite), release/web/ (static site), release/KAMIDAI-v4.0-web.zip
param([string]$OutputZip = 'KAMIDAI-v6.0-web.zip')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $root 'dist'
$release = Join-Path $root 'release'
$web = Join-Path $release 'web'
$zip = Join-Path $release $OutputZip

function Step($msg) { Write-Output ("[" + (Get-Date -Format 'HH:mm:ss') + "] " + $msg) }
function Find-Node() {
  if ($env:KAMIDAI_NODE -and (Test-Path $env:KAMIDAI_NODE)) { return $env:KAMIDAI_NODE }
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $candidate = 'C:\Users\Admir\.dsh\dsh-runtimes\dsh-next-primary-runtime\dependencies\node\bin\node.exe'
  if (Test-Path $candidate) { return $candidate }
  return $null
}
function Find-Python() {
  if ($env:KAMIDAI_PYTHON -and (Test-Path $env:KAMIDAI_PYTHON)) { return $env:KAMIDAI_PYTHON }
  $cmd = Get-Command python -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  return $null
}
$node = Find-Node
if (-not $node) { throw 'node.exe not found; set KAMIDAI_NODE or run vite build manually.' }
$python = Find-Python
if (-not $python) { throw 'python.exe not found (needed for the portable web zip); set KAMIDAI_PYTHON.' }
$env:TEMP = Join-Path $root '.tmp'; $env:TMP = $env:TEMP
New-Item -ItemType Directory -Force $env:TEMP | Out-Null

Step 'vite build (PWA web bundle)'
Push-Location $root
try {
  & $node node_modules/vite/bin/vite.js build
  if ($LASTEXITCODE -ne 0) { throw 'vite build failed' }
} finally { Pop-Location }
if (-not (Test-Path (Join-Path $dist 'index.html'))) { throw 'dist/index.html missing' }
if (-not (Test-Path (Join-Path $dist 'sw.js'))) { throw 'dist/sw.js missing' }
if (-not (Test-Path (Join-Path $dist 'manifest.webmanifest'))) { throw 'dist/manifest.webmanifest missing' }

Step 'copying static site to release/web'
if (Test-Path $web) { Remove-Item $web -Recurse -Force }
New-Item -ItemType Directory -Force $release | Out-Null
Copy-Item $dist $web -Recurse -Force
Step 'zipping release/KAMIDAI web bundle (forward-slash names)'
if (Test-Path $zip) { Remove-Item $zip -Force }
& $python (Join-Path $root 'scripts\zip-dir.py') $dist $zip
if ($LASTEXITCODE -ne 0) { throw 'web zip failed' }
$hash = (Get-FileHash $zip -Algorithm SHA256).Hash
Step ("web release ready: " + $zip + " (" + [math]::Round((Get-Item $zip).Length / 1MB, 2) + " MB)")
Write-Output ("SHA256 " + $hash)
