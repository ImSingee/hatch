#!/bin/sh
# Builds the iOS client for the Simulator, or prepares it for Xcode.
#
#   clients/ios/scripts/build.sh prepare   # SDK, built-in platform UI, Hatch.xcodeproj
#   clients/ios/scripts/build.sh           # prepare, then build for the Simulator
#   clients/ios/scripts/build.sh build     # build for the Simulator after a prepare
#
# HATCH_IOS_CONFIGURATION picks Debug (the default) or Release.
#
# Needs Xcode, xcodegen, Node and the repository's dependencies
# (`pnpm install`). The built-in platform UI is built with the NSH release
# the app links (mobile/native/nsh-sdk.json), so its bytecode matches the
# engine. Writes only under clients/ios (build/, Hatch.xcodeproj) and the
# SDK folders of mobile/native.
set -eu
ios="$(cd "$(dirname "$0")/.." && pwd)"
repo="$(cd "$ios/../.." && pwd)"
native="$repo/mobile/native"
case "${1:-}" in "" | prepare | build) ;; *) echo "usage: $0 [prepare|build]" >&2; exit 2 ;; esac
case "${HATCH_IOS_CONFIGURATION:-Debug}" in Debug | Release) ;; *)
  echo "HATCH_IOS_CONFIGURATION must be Debug or Release" >&2; exit 2 ;;
esac

if [ "${1:-}" != build ]; then
  node "$native/scripts/fetch-nsh-sdk.mjs" ios
  node "$native/scripts/fetch-nsh-sdk.mjs" cli
  nsh="$native/cli/nsh/bin/nsh"

  # The built-in platform UI: its bytecode and the grant it runs under.
  (cd "$repo" && pnpm --silent platform-ui:prepare)
  out="$ios/build/platform-ui-out"
  rm -rf "$out" "$ios/build/PlatformUI" "$ios/build/Notices"
  (cd "$repo/packages/hatch-platform-ui" && "$nsh" build app/main.tsx --out "$out")
  mkdir -p "$ios/build/PlatformUI" "$ios/build/Notices"
  cp "$out/bundle.nshc" "$out/capabilities.json" "$out/app.json" "$ios/build/PlatformUI/"
  rm -rf "$out"

  # The open source notices of what the app bundles: the NSH engine. (The
  # platform UI and the host are Hatch's own code, under its own license.)
  {
    echo "NativeShell (NSH) $(node -p 'require(process.argv[1]).version' "$native/nsh-sdk.json")"
    echo "https://github.com/longbridge/nsh"
    echo
    cat "$native/cli/nsh/LICENSE-APACHE"
  } > "$ios/build/Notices/nativeshell.txt"

  (cd "$ios" && xcodegen generate --quiet)
fi
[ "${1:-}" = prepare ] && exit 0

# Any Simulator, or the one HATCH_IOS_SIMULATOR names (by name or UDID).
case "${HATCH_IOS_SIMULATOR:-}" in
  "") destination="generic/platform=iOS Simulator" ;;
  *-*-*-*-*) destination="platform=iOS Simulator,id=$HATCH_IOS_SIMULATOR" ;;
  *) destination="platform=iOS Simulator,name=$HATCH_IOS_SIMULATOR" ;;
esac
cd "$ios"
# The NSH SDK has an arm64 Simulator slice only. Signed to run locally:
# without a signature the app has no Keychain.
configuration="${HATCH_IOS_CONFIGURATION:-Debug}"
xcodebuild build -project Hatch.xcodeproj -scheme Hatch -configuration "$configuration" -destination "$destination" \
  -derivedDataPath "$ios/build/DerivedData" ARCHS=arm64 CODE_SIGN_IDENTITY=- -quiet
echo "Built $ios/build/DerivedData/Build/Products/$configuration-iphonesimulator/Hatch.app"
