$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$dir = Join-Path $root '.android-build'
New-Item -ItemType Directory -Force $dir | Out-Null
Set-Location $dir
function Log($m) { Write-Output ("[" + (Get-Date -Format 'HH:mm:ss') + "] " + $m) }

if (-not (Test-Path "$dir\jdk\bin\javac.exe")) {
  Log 'downloading Microsoft OpenJDK 17'
  & curl.exe -L --fail --retry 3 --silent --show-error -o jdk.zip 'https://aka.ms/download-jdk/microsoft-jdk-17-windows-x64.zip'
  Log ("jdk zip bytes " + (Get-Item jdk.zip).Length)
  if (Test-Path jdk_tmp) { Remove-Item jdk_tmp -Recurse -Force }
  Expand-Archive jdk.zip -DestinationPath jdk_tmp -Force
  $inner = Get-ChildItem jdk_tmp -Directory | Select-Object -First 1
  Move-Item $inner.FullName jdk
  Remove-Item jdk_tmp -Recurse -Force
  Log 'jdk extracted'
}

if (-not (Test-Path "$dir\sdk\cmdline-tools\latest\bin\sdkmanager.bat")) {
  Log 'downloading Android commandline-tools'
  & curl.exe -L --fail --retry 3 --silent --show-error -o cmdline-tools.zip 'https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip'
  Log ("cmdline zip bytes " + (Get-Item cmdline-tools.zip).Length)
  if (Test-Path cmdline_tmp) { Remove-Item cmdline_tmp -Recurse -Force }
  Expand-Archive cmdline-tools.zip -DestinationPath cmdline_tmp -Force
  New-Item -ItemType Directory -Force "$dir\sdk\cmdline-tools" | Out-Null
  Move-Item "$dir\cmdline_tmp\cmdline-tools" "$dir\sdk\cmdline-tools\latest"
  Remove-Item cmdline_tmp -Recurse -Force
  Log 'cmdline-tools extracted'
}

$env:JAVA_HOME = "$dir\jdk"
$env:ANDROID_HOME = "$dir\sdk"
$env:ANDROID_SDK_ROOT = "$dir\sdk"
$env:Path = "$dir\jdk\bin;$dir\sdk\cmdline-tools\latest\bin;$dir\sdk\platform-tools;$dir\sdk\build-tools\34.0.0;" + $env:Path
$sdk = "$dir\sdk\cmdline-tools\latest\bin\sdkmanager.bat"
$yes = ("y`r`n" * 60)
if (-not (Test-Path "$dir\sdk\platforms\android-34\android.jar") -or -not (Test-Path "$dir\sdk\build-tools\34.0.0\aapt2.exe")) {
  Log 'accepting licenses'
  $yes | & $sdk --sdk_root="$dir\sdk" --licenses 2>&1 | Out-Host
  Log 'installing platform 34 + build-tools 34.0.0'
  $yes | & $sdk --sdk_root="$dir\sdk" "platforms;android-34" "build-tools;34.0.0" 2>&1 | Out-Host
}
Log 'toolchain ready'
if (Test-Path "$dir\sdk\build-tools\34.0.0\aapt2.exe") { Log 'aapt2 present' } else { Log 'aapt2 MISSING' }
if (Test-Path "$dir\sdk\platforms\android-34\android.jar") { Log 'android.jar present' } else { Log 'android.jar MISSING' }
