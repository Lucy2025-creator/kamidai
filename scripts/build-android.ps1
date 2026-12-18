# Build the KAMIDAI Android WebView APK from the local Android toolchain in .android-build/.
# Prereq: run .android-build/setup-toolchain.ps1 once (downloads Microsoft OpenJDK 17 + Android SDK 34 build-tools/platform).
# Web assets are taken from dist/ — run `node node_modules/vite/bin/vite.js build` first.
param(
  [string]$OutputName = 'KAMIDAI-v6.0-android.apk'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$build = Join-Path $root '.android-build'
$app = Join-Path $root 'android'
$sdk = Join-Path $build 'sdk'
$jdk = Join-Path $build 'jdk'
$bt = Join-Path $sdk 'build-tools\34.0.0'
$androidJar = Join-Path $sdk 'platforms\android-34\android.jar'
$outDir = Join-Path $root 'release'
$outApk = Join-Path $outDir $OutputName
$dist = Join-Path $root 'dist'

function Step($msg) { Write-Output ("[" + (Get-Date -Format 'HH:mm:ss') + "] " + $msg) }
function Run($exe, [string[]]$a) {
  & $exe @a
  if ($LASTEXITCODE -ne 0) { throw ("command failed (" + $LASTEXITCODE + "): " + $exe + " " + ($a -join ' ')) }
}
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
  $candidate = 'C:\Users\Admir\AppData\Local\Programs\Python\Python312\python.exe'
  if (Test-Path $candidate) { return $candidate }
  return $null
}

if (-not (Test-Path "$jdk\bin\javac.exe")) { throw 'JDK not found. Run scripts/setup-android-toolchain.ps1 first.' }
if (-not (Test-Path "$bt\aapt2.exe") -or -not (Test-Path $androidJar)) { throw 'Android build-tools/platform not found. Run scripts/setup-android-toolchain.ps1 first.' }

# Always produce a fresh web build so the APK matches the current source.
$node = Find-Node
if (-not $node) { throw 'node.exe not found; set KAMIDAI_NODE or run vite build manually.' }
$python = Find-Python
if (-not $python) { throw 'python.exe not found (needed to append web assets to the APK); set KAMIDAI_PYTHON.' }
$env:TEMP = Join-Path $root '.tmp'
$env:TMP = $env:TEMP
New-Item -ItemType Directory -Force $env:TEMP | Out-Null
Step 'building web assets (vite build)'
Push-Location $root
try { Run $node @('node_modules/vite/bin/vite.js', 'build') } finally { Pop-Location }
if (-not (Test-Path (Join-Path $dist 'index.html'))) { throw 'dist/index.html missing after build' }
Step 'building native Rhino engine bundle (ES5)'
Run $node @('scripts/build-native-bundle.mjs')

$env:JAVA_HOME = $jdk
$env:ANDROID_HOME = $sdk
$env:ANDROID_SDK_ROOT = $sdk
$env:Path = "$jdk\bin;$bt;" + $env:Path

Step 'copying dist into Android assets/www'
$www = Join-Path $app 'assets\www'
if (Test-Path $www) { Remove-Item $www -Recurse -Force }
New-Item -ItemType Directory -Force (Split-Path $www -Parent) | Out-Null
Copy-Item $dist $www -Recurse -Force

Step 'aapt2 compile resources'
$resZip = Join-Path $build 'res.zip'
Run "$bt\aapt2.exe" @('compile', '--dir', (Join-Path $app 'res'), '-o', $resZip)

Step 'aapt2 link manifest + assets'
$unsigned = Join-Path $build 'app-unsigned.apk'
if (Test-Path $unsigned) { Remove-Item $unsigned -Force }
Run "$bt\aapt2.exe" @('link', '-o', $unsigned, '-I', $androidJar, '--manifest', (Join-Path $app 'AndroidManifest.xml'), '-R', $resZip, '--auto-add-overlay')

Step 'javac MainActivity'
$classes = Join-Path $build 'classes'
if (Test-Path $classes) { Remove-Item $classes -Recurse -Force }
New-Item -ItemType Directory -Force $classes | Out-Null
$rhino = Join-Path $app 'libs\rhino-d8.jar'
if (-not (Test-Path $rhino)) { throw 'android/libs/rhino-d8.jar missing' }
Run "$jdk\bin\javac.exe" @('-encoding', 'UTF-8', '-source', '8', '-target', '8', '-Xlint:-options', '-classpath', ($androidJar + ';' + $rhino), '-d', $classes, (Join-Path $app 'src\com\kamidai\game\MainActivity.java'))

Step 'd8 dex'
$dexDir = Join-Path $build 'dex'
if (Test-Path $dexDir) { Remove-Item $dexDir -Recurse -Force }
New-Item -ItemType Directory -Force $dexDir | Out-Null
$classesJar = Join-Path $build 'classes.jar'
if (Test-Path $classesJar) { Remove-Item $classesJar -Force }
Run "$jdk\bin\jar.exe" @('cf', $classesJar, '-C', $classes, '.')
Run "$bt\d8.bat" @('--release', '--lib', $androidJar, '--min-api', '26', '--output', $dexDir, $classesJar, $rhino)
$dex = Join-Path $dexDir 'classes.dex'
if (-not (Test-Path $dex)) { throw 'classes.dex was not produced' }

Step 'adding assets/www and classes.dex to APK (forward-slash zip names)'
Run $python @((Join-Path $root 'scripts\apk-add-files.py'), $unsigned, (Join-Path $app 'assets'), $dexDir)

Step 'zipalign'
$aligned = Join-Path $build 'app-aligned.apk'
if (Test-Path $aligned) { Remove-Item $aligned -Force }
Run "$bt\zipalign.exe" @('-f', '-p', '4', $unsigned, $aligned)

Step 'signing'
$keystore = Join-Path $app 'kamidai-release.keystore'
if (-not (Test-Path $keystore)) { $keystore = Join-Path $build 'kamidai-release.keystore' }
if (-not (Test-Path $keystore)) {
  Run "$jdk\bin\keytool.exe" @('-genkeypair', '-keystore', $keystore, '-alias', 'kamidai', '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000', '-storepass', 'kamidai123', '-keypass', 'kamidai123', '-dname', 'CN=KAMIDAI, OU=Game, O=KAMIDAI, L=Tokyo, S=Tokyo, C=JP')
}
New-Item -ItemType Directory -Force $outDir | Out-Null
if (Test-Path $outApk) { Remove-Item $outApk -Force }
Run "$bt\apksigner.bat" @('sign', '--ks', $keystore, '--ks-key-alias', 'kamidai', '--ks-pass', 'pass:kamidai123', '--key-pass', 'pass:kamidai123', '--out', $outApk, $aligned)

Step 'verifying APK'
$verifyOut = & "$bt\apksigner.bat" verify --verbose --print-certs $outApk 2>&1
$verifyCode = $LASTEXITCODE
$verifyOut | Select-Object -First 8 | Write-Output
if ($verifyCode -ne 0) { throw 'APK signature verification failed' }
$aapt = Join-Path $bt 'aapt.exe'
if (Test-Path $aapt) {
  $badging = & $aapt dump badging $outApk 2>$null | Select-String -Pattern 'package:|application-label|launchable-activity|sdkVersion|targetSdkVersion' | ForEach-Object { $_.Line.Trim() }
  $badging | Write-Output
}
$hash = (Get-FileHash $outApk -Algorithm SHA256).Hash
Step ("apk ready: " + $outApk + " (" + [math]::Round((Get-Item $outApk).Length / 1MB, 2) + " MB)")
Write-Output ("SHA256 " + $hash)
$idsig = $outApk + '.idsig'
if (Test-Path $idsig) { Remove-Item $idsig -Force }
