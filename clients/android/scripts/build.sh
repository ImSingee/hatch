#!/bin/sh
# Builds the Android client, or prepares it for Android Studio.
#
#   clients/android/scripts/build.sh prepare   # SDK, built-in platform UI, notices
#   clients/android/scripts/build.sh           # prepare, then the debug APK
#   clients/android/scripts/build.sh build     # the debug APK after a prepare
#
# HATCH_ANDROID_VARIANT picks debug (the default) or release.
#
# Needs a JDK (17 or newer; CI uses 21), the Android SDK (platform 37), Node
# and the repository's dependencies (`pnpm install`). The built-in platform
# UI is built with the NSH release the app links (clients/phone-core/nsh-sdk.json),
# so its bytecode matches the engine. Writes only under clients/android
# (build/ and the Gradle outputs) and the SDK folders of clients/phone-core.
set -eu
android="$(cd "$(dirname "$0")/.." && pwd)"
repo="$(cd "$android/../.." && pwd)"
native="$repo/clients/phone-core"
case "${1:-}" in "" | prepare | build) ;; *) echo "usage: $0 [prepare|build]" >&2; exit 2 ;; esac
case "${HATCH_ANDROID_VARIANT:-debug}" in debug) task=assembleDebug ;; release) task=assembleRelease ;; *)
  echo "HATCH_ANDROID_VARIANT must be debug or release" >&2; exit 2 ;;
esac

if [ "${1:-}" != build ]; then
  node "$native/scripts/fetch-nsh-sdk.mjs" android
  node "$native/scripts/fetch-nsh-sdk.mjs" cli

  # The built-in platform UI: its bytecode and the grant it runs under, in
  # the asset folder the app loads it from.
  (cd "$repo" && pnpm --silent exec tsx clients/android/scripts/build-platform-ui.ts \
    "$android/build/assets/platform-ui")

  # The open source notices of what the app bundles: the NSH engine. (The
  # platform UI and the host are Hatch's own code, under its own license.)
  mkdir -p "$android/build/assets/notices"
  {
    echo "NativeShell (NSH) $(node -p 'require(process.argv[1]).version' "$native/nsh-sdk.json")"
    echo "https://github.com/longbridge/nsh"
    echo
    cat "$native/cli/nsh/LICENSE-APACHE"
  } > "$android/build/assets/notices/nativeshell.txt"
fi
[ "${1:-}" = prepare ] && exit 0

cd "$android"
./gradlew --no-daemon "$task"
echo "Built $(ls "$android"/app/build/outputs/apk/"${HATCH_ANDROID_VARIANT:-debug}"/*.apk)"
