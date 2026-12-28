#!/bin/sh
# Tests the Android native runtime: the core's JVM tests, then the runtime on
# a real NSH engine on the connected device or emulator (adb). Needs the
# Android SDK (ANDROID_HOME) and the SDK's nsh.
set -eu
native="$(cd "$(dirname "$0")/.." && pwd)"
# The fixture is built with the SDK's own NSH release: Android's engine
# refuses bytecode another release compiled. NSH_BIN names that nsh
# (default: nsh).
nsh="${NSH_BIN:-nsh}"
# A relative path names the nsh in this directory; the build below runs in
# the fixture's.
case "$nsh" in
  */*) nsh="$(cd "$(dirname "$nsh")" && pwd)/$(basename "$nsh")" ;;
esac
sdk="$(node -p 'require(process.argv[1]).version' "$native/nsh-sdk.json")"
case "$("$nsh" --version)" in
  "nsh $sdk "*) ;;
  *) echo "The engine tests need nsh $sdk (the SDK's release); set NSH_BIN to it." >&2; exit 1 ;;
esac
node "$native/scripts/fetch-nsh-sdk.mjs" android
assets="$native/android/runtime/src/androidTest/assets"
rm -rf "$assets/grant-probe"
(cd "$native/fixtures/grant-probe" && "$nsh" build App.tsx --out "$assets/grant-probe")
cd "$native/android"
./gradlew :hatch-app-core:test :hatch-app-runtime:connectedDebugAndroidTest
