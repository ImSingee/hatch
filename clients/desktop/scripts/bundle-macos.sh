#!/usr/bin/env bash
# Builds hatch-desktop and lays it out as a macOS app: its code is a library
# in Contents/Frameworks (macos/shell), which a small launcher
# (macos/launcher) loads, as the applications made of one App do.
#
#   clients/desktop/scripts/bundle-macos.sh [--release] [--profile <name>]
#     [--identity <SHA-1> | --to-sign] [--out <dir>]
#
# Signed ad hoc, or with --identity by the certificate of the login keychain
# that has this SHA-1 (`security find-identity -v -p codesigning`), with the
# hardened runtime and a timestamp of Apple's. Only an app signed so offers the
# Apps' actions to Shortcuts and Siri (docs/app-actions.md): the system does
# not start an app without a team for them. It needs Xcode. A signed copy that
# is no longer needed is to be removed with `lsregister -u`, or Shortcuts goes
# on listing its actions.
#
# --to-sign builds that same app but signs it ad hoc, for release-macos.sh to
# sign: the machine that holds the certificate then runs no build. Not to be
# installed as it is, since its actions would be listed and never run.
#
# Without --profile: the released identity, `app.hatch.desktop` named "Hatch".
# Development and acceptance copies take a profile: the bundle id becomes
# `app.hatch.desktop.next.<name>`, the name "Hatch Next (<name>)", and the app
# runs that profile however it is started (the id names it), so it shares no
# LaunchServices entry, privacy grant, notification setting, data or
# credentials with an installed Hatch or the Tauri app's "Hatch Dev"
# (`app.hatch.desktop.dev`). The released app registers `hatch:` links, a
# profile `hatch-next-dev:`, as the iOS and Android development builds do.
# Run `pnpm desktop:platform-ui` first. Output: clients/desktop/target/bundle.
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
build=debug
app_profile=
profiled=false
identity=()
intents=false
out="$here/target/bundle"
while [ $# -gt 0 ]; do
  case "$1" in
    --release) build=release ;;
    --profile) profiled=true; app_profile="${2-}"; shift ;;
    --identity)
      # Checked before the build, not after it.
      if ! [[ "${2-}" =~ ^[0-9A-Fa-f]{40}$ ]]; then
        echo "--identity takes the SHA-1 of a certificate" >&2
        exit 2
      fi
      identity=(--identity "$2")
      shift
      ;;
    --to-sign) intents=true ;;
    --out) out="${2-}"; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done
if [ ${#identity[@]} -gt 0 ]; then
  if [ "$intents" = true ]; then
    echo "--to-sign is for an app that --identity does not sign" >&2
    exit 2
  fi
  intents=true
fi
id=app.hatch.desktop
name=Hatch
scheme=hatch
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
  # Every profile shares it: `open -a <app> <link>` picks the copy.
  scheme=hatch-next-dev
fi

version="$(sed -nE 's/^version = "([^"]+)"$/\1/p' "$here/Cargo.toml" | head -n 1)"
# Beside its place, which it takes once it is whole and signed: a build that
# fails leaves the app before it there.
mkdir -p "$out"
making="$(mktemp -d "$out/.bundle-making.XXXXXX")"
trap 'rm -rf "$making"' EXIT
app="$making/$name.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Frameworks" "$app/Contents/Resources"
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
  <key>CFBundleURLTypes</key>
  <array>
    <dict>
      <key>CFBundleTypeRole</key><string>Viewer</string>
      <key>CFBundleURLName</key><string>$id</string>
      <key>CFBundleURLSchemes</key><array><string>$scheme</string></array>
    </dict>
  </array>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSDownloadsFolderUsageDescription</key><string>Hatch saves the files you download to your Downloads folder.</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict>
</plist>
PLIST

cargo_args=(build --locked -p hatch-launcher -p hatch-desktop-shell --manifest-path "$here/Cargo.toml"
  --message-format=json-render-diagnostics)
[ "$build" = release ] && cargo_args+=(--release)
if [ "$intents" = true ]; then
  triple="${CARGO_BUILD_TARGET:-$(rustc -vV | sed -n 's/^host: //p')}"
  swift="$making/intents"
  mkdir "$swift"
  "$here/scripts/build-intents-macos.sh" --id "$id" --plist "$app/Contents/Info.plist" \
    --arch "${triple%%-*}" --out "$swift" >&2
  cp -R "$swift/Resources/." "$app/Contents/Resources/"
  export HATCH_INTENTS_LIB="$swift/libHatchIntents.a"
  cargo_args+=(--features hatch-desktop-shell/intents)
fi
# The files Cargo reports, wherever CARGO_TARGET_DIR or CARGO_BUILD_TARGET
# put them.
built="$(cargo "${cargo_args[@]}" | python3 -I -c '
import json, sys
files = {}
for line in sys.stdin:
    message = json.loads(line)
    if message.get("reason") == "compiler-artifact":
        for name in message["filenames"]:
            if name.endswith("/hatch-launcher") or name.endswith("/libhatch_desktop_shell.dylib"):
                files[name.rsplit("/", 1)[1]] = name
print(files.get("hatch-launcher", ""))
print(files.get("libhatch_desktop_shell.dylib", ""))
')"
launcher="$(sed -n 1p <<< "$built")"
library="$(sed -n 2p <<< "$built")"
if [ ! -x "$launcher" ] || [ ! -f "$library" ]; then
  echo "cargo reported no launcher or no library" >&2
  exit 1
fi

cp "$launcher" "$app/Contents/MacOS/hatch-desktop"
cp "$library" "$app/Contents/Frameworks/libhatch_desktop_shell.dylib"

"$here/scripts/sign-macos.sh" ${identity[@]+"${identity[@]}"} "$app"
rm -rf "$out/$name.app"
mv "$app" "$out/"
echo "$out/$name.app"
