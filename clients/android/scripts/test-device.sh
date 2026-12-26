#!/bin/sh
# Runs the engine tests (app/src/androidTest) on the connected device or
# emulator (adb): what the app's NSH engine lets a package do under the grant
# the shell gives each role, and that it runs packages needing any optional
# runtime part the SDK records.
#
#   clients/android/scripts/test-device.sh
#
# Builds the fixtures (app/src/androidTest/fixtures, and the probes of
# clients/phone-core/fixtures) as signed packages with
# the SDK's own nsh (Android's engine refuses bytecode another NSH release
# compiled) and a throwaway root key made here, into the test's assets. The
# grant probe declares what the built-in platform UI declares, so it needs
# `scripts/build.sh prepare` first (this script runs it when the platform UI
# is missing). Needs what scripts/build.sh needs, and adb.
set -eu
android="$(cd "$(dirname "$0")/.." && pwd)"
native="$(cd "$android/../../clients/phone-core" && pwd)"
nsh="$native/cli/nsh/bin/nsh"
builtin="$android/build/assets/platform-ui/capabilities.json"
[ -f "$builtin" ] && [ -x "$nsh" ] || "$android/scripts/build.sh" prepare

work="$android/build/engine-test-fixtures"
assets="$android/build/engine-test-assets"
rm -rf "$work" "$assets"
mkdir -p "$work/keys" "$assets"
export NSH_CACHE="$work/cache"

# A root of the tests' own, certifying a release key for the fixtures only.
"$nsh" keygen "$work/keys/root" > /dev/null
release="$("$nsh" keygen "$work/keys/release" | sed -n 's/^key \([0-9a-f]*\):.*/\1/p')"
"$nsh" certify --root "$work/keys/root.secret" --key "$work/keys/release.pub" \
  --apps 'dev.hatch.test.*' --apps dev.hatch.app.leaf --days 1 --out "$work/keys/release.cert" > /dev/null
cp "$work/keys/root.pub" "$assets/root.pub"

publish() { # <fixture directory> <package name> [nsh publish options]
  from="$1" name="$2"
  shift 2
  (cd "$from" && "$nsh" publish --key "$work/keys/release.secret" --cert "$work/keys/release.cert" \
    --source-map none --out "$assets/$name.nshpkg" "$@" .)
}

# The grant probe, declaring the built-in platform UI's capabilities.
mkdir -p "$work/grant-probe"
cp "$android/app/src/androidTest/fixtures/grant-probe/App.tsx" "$work/grant-probe/"
node -e '
  const fs = require("fs");
  const [builtin, out] = process.argv.slice(1);
  fs.writeFileSync(out, JSON.stringify({
    name: "Grant probe",
    id: "dev.hatch.test.grant-probe",
    version: "1.0.0",
    build: 1,
    capabilities: JSON.parse(fs.readFileSync(builtin, "utf8")),
  }, null, 2));
' "$builtin" "$work/grant-probe/nsh.json"
publish "$work/grant-probe" grant-probe

for probe in parts-probe storage-probe task-probe; do
  cp -R "$native/fixtures/$probe" "$work/$probe"
  publish "$work/$probe" "$probe"
done
# An App that declares every capability.
cp -R "$native/fixtures/grant-probe" "$work/app-grant-probe"
publish "$work/app-grant-probe" app-grant-probe

# Apps started for a tap or a task, one that is open when a tap comes, and one with a server.
for app in glance-action glance-open background-task device-server; do
  cp -R "$android/app/src/androidTest/fixtures/$app" "$work/$app"
  publish "$work/$app" "$app"
done

# An App (id `leaf`) at two builds.
cp -R "$android/app/src/androidTest/fixtures/late-asset" "$work/late-asset"
publish "$work/late-asset" leaf-1 --build 1
publish "$work/late-asset" leaf-2 --build 2

# Pages made with the platform UI's own components.
for page in first-frame a11y-tree; do
  (cd "$android/../.." && pnpm --silent exec tsx \
    packages/hatch-platform-ui/scripts/prepare-device-page.ts "$page" "$work/$page")
  publish "$work/$page" "$page"
done

# The trust store's verdicts: a newer build of the same package, and a
# revocation list from the root that revokes the release key.
publish "$work/parts-probe" parts-probe-2 --build 2
"$nsh" revoke --root "$work/keys/root.secret" --key "$release" --sequence 1 \
  --out "$assets/revocations.json" > /dev/null

cd "$android"
./gradlew --no-daemon :app:connectedDebugAndroidTest
