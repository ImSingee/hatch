#!/usr/bin/env bash
# Makes the archives people install the macOS app from, one for each
# architecture: Hatch-<version>-macos-<aarch64|x86_64>.tar.gz, each a release
# build laid out by bundle-macos.sh.
#
#   clients/desktop/scripts/package-macos.sh [--profile <name>]
#     [--identity <SHA-1> | --to-sign] [--arch <aarch64|x86_64>]... [--out <dir>]
#
# --identity signs them, as in bundle-macos.sh; without it, ad hoc. --to-sign
# makes them for release-macos.sh, named Hatch-<version>-macos-<arch>-to-sign.
# Without --arch: both, which needs `rustup target add` for the other one and
# Rosetta to check an x86_64 app on Apple silicon. An app built with
# HATCH_CENTRAL_SERVER_URL and HATCH_UPDATE_PUBLIC_KEY (README.md, "Updates")
# updates itself; without them it asks no server. Prints the archives' paths.
# Output: clients/desktop/target/package.
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
out="$here/target/package"
archs=()
bundle_args=()
ending=
while [ $# -gt 0 ]; do
  if [ "$1" = --to-sign ]; then
    bundle_args+=(--to-sign)
    ending=-to-sign
    shift
    continue
  fi
  case "$1" in
    --arch)
      case "${2-}" in
        aarch64 | x86_64) archs+=("$2") ;;
        *) echo "--arch is aarch64 or x86_64" >&2; exit 2 ;;
      esac
      ;;
    --profile | --identity) bundle_args+=("$1" "${2-}") ;;
    --out) out="${2-}" ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  [ $# -ge 2 ] || { echo "$1 takes a value" >&2; exit 2; }
  shift 2
done
[ ${#archs[@]} -gt 0 ] || archs=(aarch64 x86_64)

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$out"
for arch in "${archs[@]}"; do
  app="$(CARGO_BUILD_TARGET="$arch-apple-darwin" "$here/scripts/bundle-macos.sh" \
    --release --out "$work/$arch" ${bundle_args[@]+"${bundle_args[@]}"} | tail -n 1)"
  if [ -n "${HATCH_CENTRAL_SERVER_URL-}" ]; then
    # The address and the key as the app itself reads them. This opens no
    # window.
    HATCH_DESKTOP_CHECK_UPDATES=1 "$app/Contents/MacOS/hatch-desktop" >&2
  fi
  version="$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")"
  archive="$out/Hatch-$version-macos-$arch$ending.tar.gz"
  COPYFILE_DISABLE=1 tar -czf "$archive" -C "$work/$arch" "$(basename "$app")"
  echo "$archive"
done
