#!/usr/bin/env bash
# Builds hatch-desktop and lays it out as a macOS app, signed ad hoc.
#
#   clients/desktop/scripts/bundle-macos.sh [--release] [--profile <name>] [--out <dir>]
#
# Without --profile: the released identity, `app.hatch.desktop` named "Hatch".
# Development and acceptance copies take a profile: the bundle id becomes
# `app.hatch.desktop.next.<name>`, the name "Hatch Next (<name>)", and the app
# runs that profile however it is started (the id names it), so it shares no
# LaunchServices entry, privacy grant, notification setting, data or
# credentials with an installed Hatch or the Tauri app's "Hatch Dev"
# (`app.hatch.desktop.dev`). A profile registers `hatch-next-dev:` links,
# as the iOS and Android development builds do; without one the app registers
# no scheme while the Tauri app still owns `hatch:`.
# Run `pnpm desktop:platform-ui` first. Output: clients/desktop/target/bundle.
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
build=debug
app_profile=
profiled=false
out="$here/target/bundle"
while [ $# -gt 0 ]; do
  case "$1" in
    --release) build=release ;;
    --profile) profiled=true; app_profile="${2-}"; shift ;;
    --out) out="${2-}"; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done
id=app.hatch.desktop
name=Hatch
# Only an absent --profile builds the released identity; an empty one is a
# mistake, not a request for it.
if [ "$profiled" = true ]; then
  # The rule a profile follows (`valid_profile`, app/src/paths.rs).
  if ! [[ "$app_profile" =~ ^[a-z0-9-]{1,32}$ ]]; then
    echo "--profile takes 1 to 32 of a-z, 0-9 and -" >&2
    exit 2
  fi
  id="app.hatch.desktop.next.$app_profile"
  name="Hatch Next ($app_profile)"
fi

cargo_args=(build --locked -p hatch-desktop --bin hatch-desktop --manifest-path "$here/Cargo.toml"
  --message-format=json-render-diagnostics)
[ "$build" = release ] && cargo_args+=(--release)
# The executable Cargo reports, wherever CARGO_TARGET_DIR or
# CARGO_BUILD_TARGET put it.
executable="$(cargo "${cargo_args[@]}" | python3 -I -c '
import json, sys
for line in sys.stdin:
    message = json.loads(line)
    if message.get("reason") == "compiler-artifact" and message.get("executable") \
            and message["target"]["name"] == "hatch-desktop":
        print(message["executable"])
')"
if [ -z "$executable" ] || [ ! -x "$executable" ]; then
  echo "cargo reported no hatch-desktop executable" >&2
  exit 1
fi

# Every profile shares the scheme: `open -a <app> <link>` picks the copy.
url_types=
if [ "$profiled" = true ]; then
  url_types="<key>CFBundleURLTypes</key>
  <array>
    <dict>
      <key>CFBundleTypeRole</key><string>Viewer</string>
      <key>CFBundleURLName</key><string>$id</string>
      <key>CFBundleURLSchemes</key><array><string>hatch-next-dev</string></array>
    </dict>
  </array>"
fi

version="$(sed -nE 's/^version = "([^"]+)"$/\1/p' "$here/Cargo.toml" | head -n 1)"
app="$out/$name.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$executable" "$app/Contents/MacOS/hatch-desktop"
cp "$here/app/icons/Hatch.icns" "$app/Contents/Resources/Hatch.icns"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleDisplayName</key><string>$name</string>
  <key>CFBundleExecutable</key><string>hatch-desktop</string>
  <key>CFBundleIconFile</key><string>Hatch</string>
  <key>CFBundleIdentifier</key><string>$id</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>$name</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  $url_types
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSDownloadsFolderUsageDescription</key><string>Hatch saves the files you download to your Downloads folder.</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict>
</plist>
PLIST
codesign --force --sign - --timestamp=none "$app"
echo "$app"
