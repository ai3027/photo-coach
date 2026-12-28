#!/bin/bash
# 本机一键打包（aarch64 Debian，SDK 在 /opt/android-sdk，JDK 21 在 /opt/jdk-21）。
# 本机一键打包（aarch64 Debian，SDK 在 /opt/android-sdk，JDK 21 在 /opt/jdk-21）。
#   scripts/apk.sh   → 同步网页资源、编译，产物 dist/photo-coach.apk（手机直接装这个文件）
set -euo pipefail
cd "$(dirname "$0")/.."
export JAVA_HOME=/opt/jdk-21 ANDROID_HOME=/opt/android-sdk
export PATH="/opt/jdk-21/bin:$PATH"

echo "== 同步网页资源到 android/"
[ -d node_modules ] || npm ci --silent
npx cap sync android > /dev/null

echo "== gradle assembleDebug（aapt2 走 qemu，比 x86 慢一点）"
if [ ! -x android/gradlew ]; then chmod +x android/gradlew; fi
(cd android && ./gradlew assembleDebug --no-daemon -q 2>&1 | grep -vE "^Note:|unchecked" || true)
[ -f android/app/build/outputs/apk/debug/app-debug.apk ] || { echo "构建失败：没有产物"; exit 1; }

mkdir -p dist
cp android/app/build/outputs/apk/debug/app-debug.apk dist/photo-coach.apk
ls -la dist/photo-coach.apk

