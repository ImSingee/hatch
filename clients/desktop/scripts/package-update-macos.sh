#!/usr/bin/env bash
# Makes a release of the macOS app and what the installed ones need to update
# to it: the archive, the signed manifest and, with --previous, a patch.
#
#   HATCH_CENTRAL_SERVER_URL=<origin> HATCH_UPDATE_PUBLIC_KEY=<key> \
#     clients/desktop/scripts/package-update-macos.sh --key <file.secret> \
#     [--profile <name>] [--previous <archive>] [--notes <file>] [--out <dir>]
#
# The key pair is `nsh keygen`'s: the public one goes in the app, the secret
# one signs the manifest and never leaves the machine that releases. Publish
# everything in the output directory at <origin>/v1/updates/desktop/, the
# manifest and its signature last. The version is clients/desktop/Cargo.toml's
# (`pnpm release:set-version`). --previous is the archive of the release
# before. --profile is for acceptance, as in bundle-macos.sh.
# Output: clients/desktop/target/update.
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
key=
out="$here/target/update"
bundle_args=()
manifest_args=()
while [ $# -gt 0 ]; do
  case "$1" in
    --key) key="${2-}" ;;
    --profile) bundle_args+=(--profile "${2-}") ;;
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

# The release the crates pin, as scripts/build-platform-ui.ts finds it.
nsh="${HATCH_DESKTOP_NSH_BIN-}"
if [ -z "$nsh" ]; then
  nsh="$HOME/.nsh-0.10.1/bin/nsh"
  [ -x "$nsh" ] || nsh=nsh
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
app="$("$here/scripts/bundle-macos.sh" --release --out "$work" ${bundle_args[@]+"${bundle_args[@]}"} | tail -n 1)"
info="$app/Contents/Info.plist"
id="$(plutil -extract CFBundleIdentifier raw "$info")"
version="$(plutil -extract CFBundleShortVersionString raw "$info")"
arch="$(uname -m)"
[ "$arch" = arm64 ] && arch=aarch64

mkdir -p "$out"
archive="$out/Hatch-$version-macos-$arch.tar.gz"
COPYFILE_DISABLE=1 tar -czf "$archive" -C "$work" "$(basename "$app")"

# What update-manifest reads of an NSH app, which this one is not: its
# nsh.json, beside an entry module it only looks for.
mkdir "$work/entry"
touch "$work/entry/App.tsx"
python3 -I - "$id" "$version" > "$work/entry/nsh.json" <<'PY'
import json, os, sys
server = os.environ["HATCH_CENTRAL_SERVER_URL"].rstrip("/")
print(json.dumps({
    "id": sys.argv[1],
    "name": "Hatch",
    "version": sys.argv[2],
    "updater": {
        "url": server + "/v1/updates/desktop/latest.json",
        "publicKey": os.environ["HATCH_UPDATE_PUBLIC_KEY"],
    },
}))
PY
"$nsh" update-manifest --entry "$work/entry" --key "$key" -o "$out" \
  ${manifest_args[@]+"${manifest_args[@]}"} "$archive"
echo "$out"
