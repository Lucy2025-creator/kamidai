#!/usr/bin/env bash
# KAMIDAI · Linux CI 版 Android APK 构建脚本（GitHub Actions ubuntu-latest 使用）
# 前置：已执行 vite build（dist/ 存在）；JAVA_HOME 指向 JDK 17；ANDROID_SDK_ROOT 指向 Android SDK。
# 输出：release/KAMIDAI-android.apk（与本地 Windows 构建一致的签名密钥 android/kamidai-release.keystore）
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/android"
BUILD="$ROOT/.android-build"
DIST="$ROOT/dist"
SDK="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-/usr/local/lib/android/sdk}}"
BT="$SDK/build-tools/34.0.0"
PLATFORM_JAR="$SDK/platforms/android-34/android.jar"
KEYSTORE="${KAMIDAI_KEYSTORE:-$APP/kamidai-release.keystore}"

log() { echo "[$(date -u +%H:%M:%S)] $*"; }

if [ ! -f "$DIST/index.html" ]; then
  echo "dist/index.html 不存在，请先执行 vite build" >&2
  exit 1
fi

if [ ! -x "$BT/aapt2" ] || [ ! -f "$PLATFORM_JAR" ]; then
  log "缺少 Android build-tools;34.0.0 / platforms;android-34，尝试用 sdkmanager 安装"
  SDKM="$(ls "$SDK"/cmdline-tools/*/bin/sdkmanager 2>/dev/null | head -n 1 || true)"
  if [ -z "$SDKM" ] && command -v sdkmanager >/dev/null 2>&1; then SDKM="$(command -v sdkmanager)"; fi
  if [ -z "$SDKM" ]; then echo "sdkmanager 未找到（SDK=$SDK）" >&2; exit 1; fi
  (yes || true) | "$SDKM" --sdk_root="$SDK" --licenses >/dev/null 2>&1 || true
  "$SDKM" --sdk_root="$SDK" "platforms;android-34" "build-tools;34.0.0" >/dev/null
fi
if [ ! -x "$BT/aapt2" ] || [ ! -f "$PLATFORM_JAR" ]; then
  echo "Android SDK 组件不完整：$BT / $PLATFORM_JAR" >&2
  exit 1
fi

log "复制 dist -> android/assets/www"
rm -rf "$APP/assets/www"
mkdir -p "$APP/assets"
cp -r "$DIST" "$APP/assets/www"

log "生成原生引擎包 android/assets/kmr-bundle-es5.js"
(cd "$ROOT" && node scripts/build-native-bundle.mjs)

mkdir -p "$BUILD" "$ROOT/release"

log "aapt2 compile resources"
rm -f "$BUILD/res.zip"
"$BT/aapt2" compile --dir "$APP/res" -o "$BUILD/res.zip"

log "aapt2 link manifest + resources"
rm -f "$BUILD/app-unsigned.apk"
"$BT/aapt2" link -o "$BUILD/app-unsigned.apk" -I "$PLATFORM_JAR" \
  --manifest "$APP/AndroidManifest.xml" -R "$BUILD/res.zip" --auto-add-overlay

log "javac MainActivity (native Canvas UI + Rhino 引擎)"
RHINO_JAR="$APP/libs/rhino-d8.jar"
if [ ! -f "$RHINO_JAR" ]; then echo "缺少 $RHINO_JAR" >&2; exit 1; fi
rm -rf "$BUILD/classes"
mkdir -p "$BUILD/classes"
javac -encoding UTF-8 -source 8 -target 8 -Xlint:-options \
  -classpath "$PLATFORM_JAR:$RHINO_JAR" -d "$BUILD/classes" \
  "$APP/src/com/kamidai/game/MainActivity.java"

rm -f "$BUILD/classes.jar"
( cd "$BUILD/classes" && jar cf "$BUILD/classes.jar" . )

log "d8 dex"
rm -rf "$BUILD/dex"
mkdir -p "$BUILD/dex"
"$BT/d8" --release --lib "$PLATFORM_JAR" --min-api 26 --output "$BUILD/dex" "$BUILD/classes.jar" "$RHINO_JAR"
if [ ! -f "$BUILD/dex/classes.dex" ]; then echo "classes.dex 未生成" >&2; exit 1; fi

log "写入 assets/www 与 classes.dex"
python3 "$ROOT/scripts/apk-add-files.py" "$BUILD/app-unsigned.apk" "$APP/assets" "$BUILD/dex"

log "zipalign"
rm -f "$BUILD/app-aligned.apk"
"$BT/zipalign" -f -p 4 "$BUILD/app-unsigned.apk" "$BUILD/app-aligned.apk"

log "apksigner 签名"
OUT="$ROOT/release/KAMIDAI-android.apk"
rm -f "$OUT"
"$BT/apksigner" sign --ks "$KEYSTORE" --ks-key-alias kamidai \
  --ks-pass pass:kamidai123 --key-pass pass:kamidai123 \
  --out "$OUT" "$BUILD/app-aligned.apk"
rm -f "$OUT.idsig"

log "验证 APK 签名"
"$BT/apksigner" verify --verbose "$OUT" | head -n 6
if [ -x "$BT/aapt" ]; then
  "$BT/aapt" dump badging "$OUT" 2>/dev/null | grep -E '^package:' || true
fi
ls -l "$OUT"