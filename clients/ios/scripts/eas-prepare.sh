#!/bin/sh
# Prepares an EAS build machine for the archive: the repository's
# dependencies, the NSH SDK, the built-in platform UI and Hatch.xcodeproj.
# .eas/workflows/testflight.yml runs it before EAS looks for the project, in
# the upload .easignore describes.
set -eu
ios="$(cd "$(dirname "$0")/.." && pwd)"
echo "node $(node -v), pnpm $(cd "$ios/../.." && pnpm -v), $(xcodebuild -version | tr '\n' ' ')"
tools="$(mktemp -d)"
bin="$("$ios/scripts/install-xcodegen.sh" "$tools")"
(cd "$ios/../.." && pnpm install --frozen-lockfile)
PATH="$bin:$PATH" "$ios/scripts/build.sh" prepare
