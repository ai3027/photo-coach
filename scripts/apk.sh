#!/bin/bash
# 本机一键打包（aarch64 Debian，SDK 在 /opt/android-sdk，JDK 21 在 /opt/jdk-21）。
#   scripts/apk.sh          → 本地编译，产物 dist/photo-coach.apk
#   scripts/apk.sh --push   → 编译后把 APK 推到远端 apk 分支（每次整支覆盖，不污染历史），
#                             手机浏览器打开 https://github.com/ai3027/photo-coach/raw/apk/photo-coach.apk 直接装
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

if [ "${1:-}" = "--push" ]; then
  echo "== 推到 apk 分支"
  TMP=$(mktemp -d)
  export GIT_INDEX_FILE="$TMP/index"
  git read-tree --empty
  git add -f dist/photo-coach.apk
  TREE=$(git write-tree)
  COMMIT=$(git commit-tree "$TREE" -m "apk build $(date +%F-%T)")
  unset GIT_INDEX_FILE
  git push -q origin "+$COMMIT:refs/heads/apk"
  rm -rf "$TMP"
  echo "完成：https://github.com/ai3027/photo-coach/raw/apk/photo-coach.apk"
fi
