#!/bin/sh
# Stores what EAS needs to sign the app and each of its extensions: run it on
# a Mac once after a target with a bundle ID of its own is added
# (docs/mobile-release.md, "Signing"). It asks for the Expo and the Apple
# account, creates the App ID and the App Store profile a target lacks with
# the distribution certificate EAS has, and keeps what still works.
#
# Needs xcodegen and pnpm.
set -eu
ios="$(cd "$(dirname "$0")/.." && pwd)"

# The project is enough here, without what a build puts into the app.
mkdir -p "$ios/build/PlatformUI" "$ios/build/Notices" "$ios/build/TestFixtures"
(cd "$ios" && xcodegen generate --quiet)

# EAS CLI reads the targets of an Xcode project only from a folder `ios`.
work="$(mktemp -d)"
# EAS CLI and pnpm may leave files of their own there. The link goes first, so
# that nothing follows it into the sources.
trap 'rm -f "$work/ios"; rm -rf "$work"' EXIT
cp "$ios/app.json" "$ios/eas.json" "$ios/package.json" "$work/"
ln -s "$ios" "$work/ios"
cd "$work"

# The App IDs keep the capabilities they have: EAS CLI would switch off those
# it does not find in the entitlements.
export EXPO_NO_CAPABILITY_SYNC=1 EAS_NO_VCS=1
pnpm --silent eas credentials:configure-build --platform ios --profile production
