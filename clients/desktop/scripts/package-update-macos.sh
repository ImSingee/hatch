#!/usr/bin/env bash
# Makes a release of the macOS app and what the installed ones need to update
# to it: the archive, the signed manifest and, with --previous, a patch. With
# --with, the manifest names the Windows app of the same version too.
#
#   HATCH_CENTRAL_SERVER_URL=<origin> HATCH_UPDATE_PUBLIC_KEY=<key> \
#     clients/desktop/scripts/package-update-macos.sh --key <file.secret> \
#     [--profile <name>] [--with <archive>] [--previous <archive>]...
#     [--notes <file>] [--out <dir>] [--rotate]
#
# The key pair is `nsh keygen`'s, made once: the public one goes in the app,
# the secret one signs the manifest and never leaves the machine that
# releases. --key's public half is read from the `.pub` beside it, and must be
# HATCH_UPDATE_PUBLIC_KEY; with --rotate it must not be: the installed apps
# trust --key, and the app they get trusts the new one. Publish
# everything in the output directory at <origin>/v1/updates/desktop/, the
# manifest and its signature last. The version is clients/desktop/Cargo.toml's
# (`pnpm release:set-version`). HATCH_CENTRAL_SERVER_KEYS and
# HATCH_RELEASE_CHANNEL (README.md, "Announcements") go in the app as well.
# --with is the archive scripts/bundle-windows.ps1 made with the same
# variables; --previous an archive of the release before, one for each
# system. --profile is for acceptance, as in bundle-macos.sh.
# Output: clients/desktop/target/update.
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
key=
out="$here/target/update"
rotate=false
windows=
bundle_args=()
manifest_args=()
while [ $# -gt 0 ]; do
  if [ "$1" = --rotate ]; then
    rotate=true
    shift
    continue
  fi
  case "$1" in
    --key) key="${2-}" ;;
    --profile) bundle_args+=(--profile "${2-}") ;;
    --with)
      windows="${2-}"
      [ -f "$windows" ] || { echo "--with names no archive" >&2; exit 2; }
      ;;
    --previous) manifest_args+=(--previous "${2-}") ;;
    --notes) manifest_args+=(--notes "${2-}") ;;
    --out) out="${2-}" ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  [ $# -ge 2 ] || { echo "$1 takes a value" >&2; exit 2; }
  shift 2
done
if [ ! -f "$key" ]; then
  echo "--key names no secret key" >&2
  exit 2
fi
# The build checks that they go together; here both are needed.
if [ -z "${HATCH_CENTRAL_SERVER_URL-}" ] || [ -z "${HATCH_UPDATE_PUBLIC_KEY-}" ]; then
  echo "set HATCH_CENTRAL_SERVER_URL and HATCH_UPDATE_PUBLIC_KEY" >&2
  exit 2
fi
signer="${key%.secret}.pub"
if [ "$signer" = "$key.pub" ] || [ ! -f "$signer" ]; then
  echo "--key names a .secret with its .pub beside it" >&2
  exit 2
fi
signer="$(cat "$signer")"
if [ "$signer" = "$HATCH_UPDATE_PUBLIC_KEY" ]; then
  same=true
else
  same=false
fi
if [ "$same" = "$rotate" ]; then
  echo "without --rotate, HATCH_UPDATE_PUBLIC_KEY is --key's public key; with it, the next one" >&2
  exit 2
fi

# The release the crates pin, as scripts/build-platform-ui.ts finds it.
nsh="${HATCH_DESKTOP_NSH_BIN-}"
if [ -z "$nsh" ]; then
  nsh="$HOME/.nsh-0.10.1/bin/nsh"
  [ -x "$nsh" ] || nsh=nsh
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
app="$("$here/scripts/bundle-macos.sh" --release --out "$work" ${bundle_args[@]+"${bundle_args[@]}"} | tail -n 1)"
# The address and the key as the app itself reads them. This opens no window.
HATCH_DESKTOP_CHECK_UPDATES=1 "$app/Contents/MacOS/hatch-desktop"
info="$app/Contents/Info.plist"
id="$(plutil -extract CFBundleIdentifier raw "$info")"
version="$(plutil -extract CFBundleShortVersionString raw "$info")"
# The executable's own, which CARGO_BUILD_TARGET may choose.
arch="$(lipo -archs "$app/Contents/MacOS/hatch-desktop")"
case "$arch" in
  arm64) arch=aarch64 ;;
  x86_64) ;;
  *) echo "one architecture per archive, not: $arch" >&2; exit 1 ;;
esac

mkdir -p "$out"
archives=()
if [ -n "$windows" ]; then
  # An archive of another version or copy would never be offered, or would
  # take this one's place.
  python3 -I - "$windows" "$id" "$version" <<'PY'
import json, sys, zipfile
archive, *expected = sys.argv[1:]
files = zipfile.ZipFile(archive)
names = [n for n in files.namelist() if n.count("/") == 1 and n.endswith("/hatch.json")]
app = json.loads(files.read(names[0])) if len(names) == 1 else {}
if [app.get("id"), app.get("version")] != expected:
    sys.exit(f"{archive} is not {' '.join(expected)}: {app}")
PY
  target="$out/Hatch-$version-windows-x86_64.zip"
  # It may be there already.
  [ "$windows" -ef "$target" ] || cp "$windows" "$target"
  archives+=("$target")
fi
archive="$out/Hatch-$version-macos-$arch.tar.gz"
COPYFILE_DISABLE=1 tar -czf "$archive" -C "$work" "$(basename "$app")"

# What update-manifest reads of an NSH app, which this one is not: its
# nsh.json, beside an entry module it only looks for.
mkdir "$work/entry"
touch "$work/entry/App.tsx"
python3 -I - "$id" "$version" "$signer" > "$work/entry/nsh.json" <<'PY'
import json, os, sys
server = os.environ["HATCH_CENTRAL_SERVER_URL"].rstrip("/")
print(json.dumps({
    "id": sys.argv[1],
    "name": "Hatch",
    "version": sys.argv[2],
    "updater": {
        "url": server + "/v1/updates/desktop/latest.json",
        "publicKey": sys.argv[3],
    },
}))
PY
"$nsh" update-manifest --entry "$work/entry" --key "$key" -o "$out" \
  ${manifest_args[@]+"${manifest_args[@]}"} "$archive" ${archives[@]+"${archives[@]}"}
echo "$out"
