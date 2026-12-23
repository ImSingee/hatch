#!/bin/sh
# Builds the iOS client for the Simulator, or prepares it for Xcode.
#
#   clients/ios/scripts/build.sh prepare   # SDK, built-in platform UI, Hatch.xcodeproj
#   clients/ios/scripts/build.sh           # prepare, then build for the Simulator
#   clients/ios/scripts/build.sh build     # build for the Simulator after a prepare
#   clients/ios/scripts/build.sh test      # run the app's own tests after a prepare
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
case "${1:-}" in "" | prepare | build | test) ;; *) echo "usage: $0 [prepare|build|test]" >&2; exit 2 ;; esac
case "${HATCH_IOS_CONFIGURATION:-Debug}" in Debug | Release) ;; *)
  echo "HATCH_IOS_CONFIGURATION must be Debug or Release" >&2; exit 2 ;;
esac

if [ "${1:-}" = "" ] || [ "$1" = prepare ]; then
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

  # The tests' App package (mobile/native/fixtures/parts-probe), signed
  # under a root of its own that nothing but the test trusts.
  fixtures="$ios/build/TestFixtures"
  work="$ios/build/test-fixtures-work"
  rm -rf "$fixtures" "$work"
  mkdir -p "$fixtures" "$work"
  cp -R "$native/fixtures/parts-probe" "$work/"
  "$nsh" keygen "$work/root" > /dev/null
  "$nsh" keygen "$work/release" > /dev/null
  "$nsh" certify --root "$work/root.secret" --key "$work/release.pub" \
    --apps 'dev.hatch.test.*' --days 365 --out "$work/release.cert" > /dev/null
  (cd "$work/parts-probe" && "$nsh" publish --key "$work/release.secret" --cert "$work/release.cert" \
    --source-map none --out "$fixtures/parts-probe.nshpkg" .)
  cp "$work/root.pub" "$fixtures/"
  # And pages made with the platform UI's own components.
  for page in early-pages a11y-tree; do
    (cd "$repo/packages/hatch-platform-ui" &&
      "$nsh" build "app/dev/$page.tsx" --out "$work/$page" > /dev/null)
    cp "$work/$page/bundle.js" "$fixtures/$page.js"
  done
  # One more, signed: only a package may be granted the calls it reports with.
  (cd "$repo" && pnpm --silent exec tsx \
    packages/hatch-platform-ui/scripts/prepare-device-page.ts first-frame "$work/first-frame")
  (cd "$work/first-frame" && "$nsh" publish --key "$work/release.secret" --cert "$work/release.cert" \
    --source-map none --out "$fixtures/first-frame.nshpkg" .)
  rm -rf "$work"

  (cd "$ios" && xcodegen generate --quiet)
fi
[ "${1:-}" = prepare ] && exit 0

# Any Simulator, or the one HATCH_IOS_SIMULATOR names (by name or UDID); a
# test needs one to run on: the first available iPhone by default.
simulator="${HATCH_IOS_SIMULATOR:-}"
if [ "${1:-}" = test ] && [ -z "$simulator" ]; then
  simulator="$(xcrun simctl list devices available |
    sed -n 's/^ *iPhone.*(\([0-9A-F-]\{36\}\)).*/\1/p' | head -n 1)"
  [ -n "$simulator" ] || { echo "No iPhone Simulator to test on; name one in HATCH_IOS_SIMULATOR." >&2; exit 1; }
fi
case "$simulator" in
  "") destination="generic/platform=iOS Simulator" ;;
  *-*-*-*-*) destination="platform=iOS Simulator,id=$simulator" ;;
  *) destination="platform=iOS Simulator,name=$simulator" ;;
esac
cd "$ios"
# The NSH SDK has an arm64 Simulator slice only. Signed to run locally:
# without a signature the app has no Keychain.
configuration="${HATCH_IOS_CONFIGURATION:-Debug}"
action=build
[ "${1:-}" = test ] && action=test
set -- -project Hatch.xcodeproj -scheme Hatch -configuration "$configuration" -destination "$destination" \
  -derivedDataPath "$ios/build/DerivedData" ARCHS=arm64 CODE_SIGN_IDENTITY=- -quiet
if [ "$action" = test ]; then
  # The tests read the app's own types, in Release too. A failure collects no
  # diagnostics of the Simulator: that takes up to ten minutes, and nothing
  # reads them.
  results="$ios/build/TestResults.xcresult"
  rm -rf "$results"
  status=0
  xcodebuild test "$@" ENABLE_TESTABILITY=YES -resultBundlePath "$results" \
    -collect-test-diagnostics never || status=$?
  # What failed and why, which -quiet does not say. Its own trouble must not
  # hide the tests' exit code.
  if [ "$status" -ne 0 ] && [ -d "$results" ]; then
    node "$ios/scripts/test-failures.mjs" "$results" >&2 || true
  fi
  exit "$status"
fi
xcodebuild build "$@"
echo "Built $ios/build/DerivedData/Build/Products/$configuration-iphonesimulator/Hatch.app"
