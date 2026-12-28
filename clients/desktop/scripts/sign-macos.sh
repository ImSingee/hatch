#!/usr/bin/env bash
# Signs the macOS app bundle-macos.sh laid out.
#
#   clients/desktop/scripts/sign-macos.sh [--identity <SHA-1>] [--keychain <file>] <app>
#
# With --identity by the certificate that has this SHA-1, with the hardened
# runtime and a timestamp of Apple's, looked for in --keychain or else in the
# keychains of the user; without it, ad hoc.
set -euo pipefail

identity=
keychain=
app=
while [ $# -gt 0 ]; do
  case "$1" in
    --identity)
      # No name, which several may have, and not `-`: an app without a team
      # would list actions that never run.
      identity="$(tr a-f A-F <<< "${2-}")"
      if ! [[ "$identity" =~ ^[0-9A-F]{40}$ ]]; then
        echo "--identity takes the SHA-1 of a certificate" >&2
        exit 2
      fi
      shift
      ;;
    --keychain)
      keychain="${2-}"
      [ -f "$keychain" ] || { echo "--keychain names no file" >&2; exit 2; }
      shift
      ;;
    -*) echo "unknown argument: $1" >&2; exit 2 ;;
    *)
      [ -z "$app" ] || { echo "one app at a time" >&2; exit 2; }
      app="${1%/}"
      ;;
  esac
  shift
done
[ -d "$app/Contents" ] || { echo "no app is named" >&2; exit 2; }

sign=(codesign --force)
if [ -n "$identity" ]; then
  sign+=(--sign "$identity" --timestamp --options runtime)
  [ -z "$keychain" ] || sign+=(--keychain "$keychain")
else
  sign+=(--sign - --timestamp=none)
fi
# Inside out: the app's signature seals the library's. No entitlements: the
# Apps' engine and the web pages run without any. The hardened runtime keeps
# the camera, the microphone and the location from an app that has none for
# them, so whoever adds one of those adds its entitlement here.
"${sign[@]}" "$app/Contents/Frameworks/libhatch_desktop_shell.dylib"
"${sign[@]}" "$app"
