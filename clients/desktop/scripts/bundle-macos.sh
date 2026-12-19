#!/usr/bin/env bash
# Builds hatch-desktop and lays it out as a macOS app, signed ad hoc.
#
#   clients/desktop/scripts/bundle-macos.sh [--release] [--id <bundle id>] [--name <name>] [--out <dir>]
#
# Defaults: a debug build, `app.hatch.desktop`, "Hatch", clients/desktop/target/bundle.
# Give development and acceptance copies their own id and name (for example
# `--id app.hatch.desktop.dev --name "Hatch Desktop Dev"`), so the system never
# takes them for the installed app. The app registers no URL scheme yet.
# Run `pnpm desktop:platform-ui` first.
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
profile=debug
id=app.hatch.desktop
name=Hatch
out="$here/target/bundle"
while [ $# -gt 0 ]; do
  case "$1" in
    --release) profile=release ;;
    --id) id="$2"; shift ;;
    --name) name="$2"; shift ;;
    --out) out="$2"; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done
case "$id" in
  *[!A-Za-z0-9.-]* | "") echo "--id takes letters, digits, '.' and '-'" >&2; exit 2 ;;
esac

cargo_args=(build --locked -p hatch-desktop --manifest-path "$here/Cargo.toml")
[ "$profile" = release ] && cargo_args+=(--release)
cargo "${cargo_args[@]}"

version="$(sed -nE 's/^version = "([^"]+)"$/\1/p' "$here/Cargo.toml" | head -n 1)"
app="$out/$name.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$here/target/$profile/hatch-desktop" "$app/Contents/MacOS/hatch-desktop"
cp "$here/../../desktop/src-tauri/icons/icon.icns" "$app/Contents/Resources/Hatch.icns"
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
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict>
</plist>
PLIST
codesign --force --sign - --timestamp=none "$app"
echo "$app"
