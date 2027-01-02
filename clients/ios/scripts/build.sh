#!/bin/sh
# Builds the iOS client for the Simulator, or prepares it for Xcode.
#
#   clients/ios/scripts/build.sh prepare   # SDK, built-in platform UI, Hatch.xcodeproj
#   clients/ios/scripts/build.sh           # prepare, then build for the Simulator
#   clients/ios/scripts/build.sh build     # build for the Simulator after a prepare
#   HATCH_IOS_SIMULATOR=<name or UDID> clients/ios/scripts/build.sh test
#                                          # run the app's own tests after a prepare
#
# HATCH_IOS_CONFIGURATION picks Debug (the default) or Release.
#
# HATCH_APP_CONFIG=<folder> makes `prepare` prepare an app of its own for one
# App instead of Hatch, from the hatch-app.json and icon that
# `hatch app standalone` wrote there (docs/standalone-ios.md).
#
# Needs Xcode, xcodegen, Node and the repository's dependencies
# (`pnpm install`). The built-in platform UI is built with the NSH release
# the app links (clients/phone-core/nsh-sdk.json), so its bytecode matches the
# engine. Writes only under clients/ios (build/, Hatch.xcodeproj) and the
# SDK folders of clients/phone-core.
set -eu
ios="$(cd "$(dirname "$0")/.." && pwd)"
repo="$(cd "$ios/../.." && pwd)"
native="$repo/clients/phone-core"
case "${1:-}" in "" | prepare | build | test) ;; *) echo "usage: $0 [prepare|build|test]" >&2; exit 2 ;; esac
# Read from where the caller stands, before anything changes the folder.
app_config="${HATCH_APP_CONFIG:-}"
[ -z "$app_config" ] || app_config="$(cd "$app_config" && pwd)"
case "${HATCH_IOS_CONFIGURATION:-Debug}" in Debug | Release) ;; *)
  echo "HATCH_IOS_CONFIGURATION must be Debug or Release" >&2; exit 2 ;;
esac

if [ "${1:-}" = "" ] || [ "$1" = prepare ]; then
  # First, so a mistake in it costs no download. Without it an earlier app's
  # files go, and Hatch is never built from them.
  rm -rf "$ios/build/app"
  spec=project.yml
  if [ -n "$app_config" ]; then
    node "$ios/scripts/prepare-app.ts" "$app_config"
    spec=build/app/project.json
  fi

  node "$native/scripts/fetch-nsh-sdk.mjs" ios
  node "$native/scripts/fetch-nsh-sdk.mjs" cli
  nsh="$native/cli/nsh/bin/nsh"

  # The built-in platform UI: its bytecode, the grant it runs under and its
  # fonts, which the engine reads from `assets` beside the bytecode.
  (cd "$repo" && pnpm --silent platform-ui:prepare)
  out="$ios/build/platform-ui-out"
  rm -rf "$out" "$ios/build/PlatformUI" "$ios/build/Notices"
  (cd "$repo/packages/hatch-platform-ui" && "$nsh" build app/main.tsx --out "$out")
  mkdir -p "$ios/build/PlatformUI" "$ios/build/Notices"
  cp "$out/bundle.nshc" "$out/capabilities.json" "$out/app.json" "$ios/build/PlatformUI/"
  cp -R "$out/assets" "$ios/build/PlatformUI/assets"
  rm -rf "$out"

  # The open source notices of what the app bundles: the NSH engine, the
  # platform UI's font and the HTTP parser. (The platform UI and the host are Hatch's own code, under its
  # own license.)
  {
    echo "NativeShell (NSH) $(node -p 'require(process.argv[1]).version' "$native/nsh-sdk.json")"
    echo "https://github.com/longbridge/nsh"
    echo
    cat "$native/cli/nsh/LICENSE-APACHE"
  } > "$ios/build/Notices/nativeshell.txt"
  {
    echo "Nunito"
    echo "https://github.com/googlefonts/nunito"
    echo
    cat "$repo/node_modules/@expo-google-fonts/nunito/LICENSE_FONT"
  } > "$ios/build/Notices/nunito.txt"
  llhttp="$ios/HatchShellCore/Sources/CLLHTTP"
  {
    echo "llhttp $(sed -nE 's/^#define LLHTTP_VERSION_(MAJOR|MINOR|PATCH) //p' "$llhttp/include/llhttp.h" | paste -sd. -)"
    echo "https://github.com/nodejs/llhttp"
    echo
    cat "$llhttp/LICENSE"
  } > "$ios/build/Notices/llhttp.txt"

  # The tests' App packages (clients/phone-core/fixtures), signed under a root
  # of their own that nothing but the tests trusts.
  fixtures="$ios/build/TestFixtures"
  work="$ios/build/test-fixtures-work"
  rm -rf "$fixtures" "$work"
  mkdir -p "$fixtures" "$work"
  cp -R "$native/fixtures/parts-probe" "$native/fixtures/storage-probe" \
    "$native/fixtures/task-probe" "$work/"
  cp -R "$native/fixtures/grant-probe" "$work/app-grant-probe"
  "$nsh" keygen "$work/root" > /dev/null
  "$nsh" keygen "$work/release" > /dev/null
  "$nsh" certify --root "$work/root.secret" --key "$work/release.pub" \
    --apps 'dev.hatch.test.*' --days 365 --out "$work/release.cert" > /dev/null
  for probe in parts-probe storage-probe task-probe app-grant-probe; do
    (cd "$work/$probe" && "$nsh" publish --key "$work/release.secret" --cert "$work/release.cert" \
      --source-map none --out "$fixtures/$probe.nshpkg" .)
  done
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

  (cd "$ios" && xcodegen generate --quiet --spec "$spec" --project-root . --project .)
fi
[ "${1:-}" = prepare ] && exit 0

# Any Simulator, or the one HATCH_IOS_SIMULATOR names (by name or UDID). A
# test installs the app on the one it runs on, over what is there, so it has
# to be named; only CI, whose Simulators are nobody's, picks an iPhone with
# the newest iOS the selected Xcode can use.
simulator="${HATCH_IOS_SIMULATOR:-}"
if [ "${1:-}" = test ] && [ -z "$simulator" ]; then
  if [ -z "${CI:-}" ]; then
    echo "Name the Simulator to test on in HATCH_IOS_SIMULATOR (its name or UDID): the tests install the app on it." >&2
    exit 2
  fi
  picked="$(xcrun simctl list -j |
    node "$ios/scripts/simulator.mjs" "$(xcrun --sdk iphonesimulator --show-sdk-version)")"
  [ -n "$picked" ] || { echo "No iPhone Simulator to test on; name one in HATCH_IOS_SIMULATOR." >&2; exit 1; }
  echo "Testing on ${picked#* } (${picked%% *})"
  simulator="${picked%% *}"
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
action="${1:-build}"
set -- -project Hatch.xcodeproj -scheme Hatch -configuration "$configuration" -destination "$destination" \
  -derivedDataPath "$ios/build/DerivedData" ARCHS=arm64 CODE_SIGN_IDENTITY=-
if [ "$action" != test ]; then
  xcodebuild build "$@" -quiet
  echo "Built $ios/build/DerivedData/Build/Products/$configuration-iphonesimulator/Hatch.app"
  exit
fi

# Built first, and the Simulator not started before xcodebuild does: on CI's
# image one that runs slows every build down, and xcodebuild may not find it
# (https://github.com/actions/runner-images/issues/15553). The tests read the
# app's own types, in Release too.
xcodebuild build-for-testing "$@" ENABLE_TESTABILITY=YES -quiet
# Each test as it starts and ends, how long it ran and what failed where, at
# once: a run that is cut off has said how far it came. The rest, the app's
# own log too, goes to a file. A test ends after ten minutes, while the app
# runs at all. A failure collects no diagnostics of the Simulator: that takes
# up to ten minutes, and nothing reads them.
log="$ios/build/test.log"
echo "Testing; the whole output is in $log"
set -o pipefail
NSUnbufferedIO=YES xcodebuild test-without-building "$@" -collect-test-diagnostics never -test-timeouts-enabled YES \
  -default-test-execution-time-allowance 600 -maximum-test-execution-time-allowance 600 2>&1 |
  tee "$log" |
  awk '/^Test Case |^Screen Time |: error: |^\*\* |^Testing failed|^Restarting / { print; fflush() }'
