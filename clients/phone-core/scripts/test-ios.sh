#!/bin/sh
# Tests the iOS native runtime: the core with `swift test`, then the runtime
# on a real NSH engine in the iOS Simulator (`HATCH_IOS_SIMULATOR` names one,
# by name or UDID; default: the first available iPhone). Needs Xcode, the
# SDK's nsh and xcodegen.
set -eu
native="$(cd "$(dirname "$0")/.." && pwd)"
# The fixture is built with the SDK's own NSH release: the tests load its
# bundle.js, which imports the runtime internals (`nsh:rt`) of the release
# that built it, and an engine from an older release lacks them. NSH_BIN
# names that nsh (default: nsh).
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
node "$native/scripts/fetch-nsh-sdk.mjs" ios
(cd "$native/ios/HatchAppCore" && swift test)
fixtures="$native/ios/RuntimeTests/Fixtures"
rm -rf "$fixtures/grant-probe"
(cd "$native/fixtures/grant-probe" && "$nsh" build App.tsx --out "$fixtures/grant-probe")
simulator="${HATCH_IOS_SIMULATOR:-$(xcrun simctl list devices available | sed -n 's/^ *\(iPhone[^(]*\) (\([0-9A-F-]*\)).*/\2/p' | head -n 1)}"
case "$simulator" in
  *-*-*-*-*) destination="platform=iOS Simulator,id=$simulator" ;;
  *) destination="platform=iOS Simulator,name=$simulator" ;;
esac
cd "$native/ios/RuntimeTests"
xcodegen generate --quiet
xcodebuild test -project HatchRuntimeTests.xcodeproj -scheme HatchAppRuntimeTests -destination "$destination" -quiet
