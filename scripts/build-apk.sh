#!/usr/bin/env bash
# Builds a release APK (arm64-v8a) into dist/app.apk, signed with the key given by env vars.
# Needs APP_KEYSTORE, APP_KEYSTORE_PASSWORD, APP_KEY_ALIAS; never creates a key.
set -euo pipefail

missing=()
for name in APP_KEYSTORE APP_KEYSTORE_PASSWORD APP_KEY_ALIAS; do
  [ -n "${!name:-}" ] || missing+=("$name")
done
if [ ${#missing[@]} -gt 0 ]; then
  echo "build-apk: missing environment variables: ${missing[*]}" >&2
  exit 1
fi
if [ ! -f "$APP_KEYSTORE" ]; then
  echo "build-apk: APP_KEYSTORE does not point to a file" >&2
  exit 1
fi

cd "$(dirname "$0")/.."
: "${ANDROID_HOME:?build-apk: ANDROID_HOME is not set (source the Android environment first)}"

rm -f dist/app.apk dist/app.apk.idsig

apksigner=$(ls -d "$ANDROID_HOME"/build-tools/*/apksigner 2>/dev/null | sort -V | tail -n 1 || true)
if [ -z "$apksigner" ]; then
  echo "build-apk: apksigner not found under $ANDROID_HOME/build-tools" >&2
  exit 1
fi

npx expo prebuild --platform android --clean
(cd android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a)

mkdir -p dist
# The generated Gradle project signs release with the debug key, so re-sign the result.
"$apksigner" sign --ks "$APP_KEYSTORE" --ks-key-alias "$APP_KEY_ALIAS" \
  --ks-pass env:APP_KEYSTORE_PASSWORD \
  --out dist/app.apk android/app/build/outputs/apk/release/app-release.apk

certs=$("$apksigner" verify --print-certs dist/app.apk)
echo "$certs"
if grep -q 'CN=Android Debug' <<<"$certs"; then
  echo "build-apk: APK is signed with the debug key" >&2
  rm -f dist/app.apk
  exit 1
fi
echo "build-apk: dist/app.apk ready"
