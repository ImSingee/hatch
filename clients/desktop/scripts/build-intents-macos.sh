#!/usr/bin/env bash
# Compiles the Swift part of the macOS app (macos/intents), which offers the
# Apps' actions to Shortcuts and Siri, and what the system reads of it instead
# of running it. bundle-macos.sh puts both in a signed app.
#
#   clients/desktop/scripts/build-intents-macos.sh --id <bundle id> --plist <Info.plist> \
#     --arch <aarch64|x86_64> --out <dir>
#
# Needs Xcode, not only its command line tools. Output, in <dir>:
# libHatchIntents.a, for the feature `intents` of macos/shell
# (HATCH_INTENTS_LIB), and Resources/, for the app's.
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
id=
plist=
arch=
out=
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || { echo "$1 takes a value" >&2; exit 2; }
  case "$1" in
    --id) id="$2" ;;
    --plist) plist="$2" ;;
    --arch) arch="$2" ;;
    --out) out="$2" ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift 2
done
[ -n "$id" ] && [ -f "$plist" ] && [ -n "$out" ] || { echo "--id, --plist and --out are needed" >&2; exit 2; }
case "$arch" in
  aarch64) swift_arch=arm64 ;;
  x86_64) swift_arch=x86_64 ;;
  *) echo "--arch is aarch64 or x86_64" >&2; exit 2 ;;
esac

source="$here/macos/intents"
# The app's own (bundle-macos.sh): what Shortcuts needs is newer, and marked
# so in the source.
system=13.0
target="$swift_arch-apple-macosx$system"
module=HatchIntents
sdk="$(xcrun --sdk macosx --show-sdk-path)"
toolchain="$(xcode-select -p)/Toolchains/XcodeDefault.xctoolchain"
xcode="$(xcodebuild -version | sed -n 's/^Build version //p')"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
work="$out/work"
resources="$out/Resources"
rm -rf "$work" "$resources"
mkdir -p "$work" "$resources"

xcrun swiftc -swift-version 6 -parse-as-library -module-name "$module" -target "$target" -sdk "$sdk" \
  -O -wmo -emit-library -static -o "$out/lib$module.a" \
  -emit-const-values-path "$work/$module.swiftconstvalues" \
  -Xfrontend -const-gather-protocols-file -Xfrontend "$source/protocols.json" \
  "$source/Intents.swift"

echo "$source/Intents.swift" > "$work/sources"
echo "$work/$module.swiftconstvalues" > "$work/values"
: > "$work/dependencies"
metadata="$resources/Metadata.appintents"
xcrun appintentsmetadataprocessor --output "$resources" --toolchain-dir "$toolchain" --module-name "$module" \
  --sdk-root "$sdk" --xcode-version "$xcode" --platform-family macOS --deployment-target "$system" \
  --target-triple "$target" --source-file-list "$work/sources" --swift-const-vals-list "$work/values" \
  --stringsdata-file "$work/phrases.stringsdata" --deployment-aware-processing --force >&2
cp -R "$source"/*.lproj "$resources/"
strings=()
for file in "$resources"/*.lproj/*.strings; do plutil -lint -s "$file"; done
for file in "$resources"/*.lproj/AppShortcuts.strings; do strings+=(--source-file "$file"); done
xcrun appshortcutstringsprocessor "${strings[@]}" --input-data-path "$metadata" \
  --platform-family macOS --deployment-target "$system" --metadata-file-list "$work/dependencies" >&2
# What Siri knows the phrases by.
xcrun appintentsnltrainingprocessor --infoplist-path "$plist" --temp-dir-path "$work/ssu" --bundle-id "$id" \
  --product-path "$resources" --extracted-metadata-path "$metadata" \
  --metadata-file-list "$work/dependencies" --archive-ssu-assets >&2
rm -rf "$work"

# The processor leaves out what it does not understand, without an error.
python3 -I - "$metadata/extract.actionsdata" <<'PY'
import json, sys
found = set(json.load(open(sys.argv[1]))["actions"])
wanted = {"RunAppActionIntent", "OpenAppIntent"}
if found != wanted:
    sys.exit(f"the metadata names {sorted(found)}, not {sorted(wanted)}")
PY
