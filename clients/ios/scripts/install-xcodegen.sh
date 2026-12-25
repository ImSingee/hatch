#!/bin/sh
# Downloads the xcodegen release the project file is written for into a
# directory, checks it against its published digest and prints the folder
# that holds the command.
#
#   PATH="$(clients/ios/scripts/install-xcodegen.sh <directory>):$PATH"
set -eu
version=2.49.0
sha256=ae5598b33a19ad1e23e775d6648f97375c3529c970905f489358a21055b65e53
into="${1:?usage: $0 <directory>}"

mkdir -p "$into"
curl -fsSL --retry 3 -o "$into/xcodegen.zip" \
  "https://github.com/yonaskolb/XcodeGen/releases/download/$version/xcodegen.zip"
echo "$sha256  $into/xcodegen.zip" | shasum -a 256 -c - >&2
unzip -oq "$into/xcodegen.zip" -d "$into"
echo "$(cd "$into" && pwd)/xcodegen/bin"
