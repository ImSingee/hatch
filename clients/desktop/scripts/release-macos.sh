#!/usr/bin/env bash
# Makes what people download of a release for the Mac out of the archives of
# `package-macos.sh --to-sign`: signs each app with the certificate, has Apple
# notarize it, staples Apple's ticket to it, and packs that app as
# Hatch-<version>-macos-<arch>.tar.gz, which an update downloads, and as a
# .dmg, which is signed, notarized and stapled as well.
#
#   clients/desktop/scripts/release-macos.sh --out <dir> <archive>...
#   clients/desktop/scripts/release-macos.sh --check
#
# Run by .github/workflows/desktop-host.yml on a release tag, with these
# values of the environment `desktop-release` (docs/desktop-release.md):
#
#   MACOS_CERTIFICATE_P12       the certificate and its key, PKCS#12 in base64
#   MACOS_CERTIFICATE_PASSWORD  the password of that file
#   APPLE_NOTARY_KEY_P8         the text of an App Store Connect API key
#   APPLE_NOTARY_KEY_ID         its key ID
#   APPLE_NOTARY_ISSUER_ID      its issuer ID
#
# --check only says which of them are missing. The certificate is in a keychain
# of this run alone, which no other program finds and which is gone at the end,
# whatever that is. Nothing of an app is started here, and --out gets the files
# only once all of them passed.
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
# How long Apple has for one submission: usually minutes, sometimes far more.
deadline=45m
docs=docs/desktop-release.md

fail() {
  # Also in the run's summary.
  [ "${GITHUB_ACTIONS-}" != true ] || echo "::error title=Hatch for Mac was not released::$1"
  echo "release-macos: $1" >&2
  exit 1
}

check=false
out=
archives=()
while [ $# -gt 0 ]; do
  case "$1" in
    --check) check=true ;;
    --out)
      [ $# -ge 2 ] || { echo "--out takes a directory" >&2; exit 2; }
      out="$2"
      shift
      ;;
    -*) echo "unknown argument: $1" >&2; exit 2 ;;
    *) archives+=("$1") ;;
  esac
  shift
done

missing=()
for name in MACOS_CERTIFICATE_P12 MACOS_CERTIFICATE_PASSWORD APPLE_NOTARY_KEY_P8 \
  APPLE_NOTARY_KEY_ID APPLE_NOTARY_ISSUER_ID; do
  [[ "${!name-}" =~ [^[:space:]] ]] || missing+=("$name")
done
if [ ${#missing[@]} -gt 0 ]; then
  fail "the environment desktop-release lacks ${missing[*]} ($docs). No Mac app is published without them."
fi
[ "$check" = false ] || exit 0
if [ -z "$out" ] || [ ${#archives[@]} -eq 0 ]; then
  echo "--out and at least one archive are needed" >&2
  exit 2
fi

# Of this shell alone: no program it starts gets them.
certificate="$MACOS_CERTIFICATE_P12"
password="$MACOS_CERTIFICATE_PASSWORD"
notary_key="$APPLE_NOTARY_KEY_P8"
unset MACOS_CERTIFICATE_P12 MACOS_CERTIFICATE_PASSWORD APPLE_NOTARY_KEY_P8

# Nobody else may look into it. What is packed keeps its own permissions.
work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/hatch-release.XXXXXX")"
keychain="$work/release.keychain-db"
mounted=
end() {
  [ -z "$mounted" ] || hdiutil detach -quiet -force "$mounted" || true
  security delete-keychain "$keychain" 2> /dev/null || true
  rm -rf "$work"
}
trap end EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# A home of its own: the list of keychains, in which codesign looks for the
# certificates between this one and Apple's, is the user's otherwise.
export HOME="$work/home"
mkdir -p "$HOME/Library/Preferences" "$HOME/Library/Keychains"

# --- The certificate -------------------------------------------------------

base64 --decode <<< "$certificate" > "$work/certificate.p12" ||
  fail "MACOS_CERTIFICATE_P12 is not base64 ($docs)."
keychain_password="$(openssl rand -hex 32)"
security create-keychain -p "$keychain_password" "$keychain"
# It stays unlocked for as long as the job may take.
security set-keychain-settings -t 21600 "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
security import "$work/certificate.p12" -k "$keychain" -f pkcs12 -P "$password" \
  -T /usr/bin/codesign > /dev/null ||
  fail "MACOS_CERTIFICATE_P12 cannot be opened with MACOS_CERTIFICATE_PASSWORD ($docs)."
rm "$work/certificate.p12"
# Or codesign would ask on the screen whether it may use the key.
security set-key-partition-list -S apple-tool:,apple: -s -k "$keychain_password" "$keychain" > /dev/null
security list-keychains -d user -s "$keychain"
unset certificate password keychain_password

identities="$(security find-identity -p codesigning "$keychain" | sed '/Valid identities only/,$d' |
  grep -E '^ *[0-9]+\) [0-9A-F]{40} ' || true)"
[ -n "$identities" ] || fail "MACOS_CERTIFICATE_P12 holds no certificate with its key that signs code ($docs)."
[ "$(wc -l <<< "$identities")" -eq 1 ] || fail "MACOS_CERTIFICATE_P12 holds more than one identity ($docs)."
[[ "$identities" != *EXPIRED* ]] || fail "the certificate in MACOS_CERTIFICATE_P12 has ended; renew it ($docs)."
[[ "$identities" == *'"Developer ID Application: '* ]] ||
  fail "the certificate in MACOS_CERTIFICATE_P12 is no Developer ID Application one ($docs)."
identity="$(awk '{ print $2 }' <<< "$identities")"

# --- What Apple says -------------------------------------------------------

printf '%s\n' "$notary_key" > "$work/notary.p8"
unset notary_key
notary=(--key "$work/notary.p8" --key-id "$APPLE_NOTARY_KEY_ID" --issuer "$APPLE_NOTARY_ISSUER_ID")

# notarize <file> <what it is>
notarize() {
  local answer="$work/answer.json" id status
  echo "Apple looks at $2"
  # Its exit code says that it got an answer, not that the answer is yes.
  xcrun notarytool submit "$1" "${notary[@]}" --wait --timeout "$deadline" \
    --output-format json > "$answer" || true
  cat "$answer"
  echo
  id="$(plutil -extract id raw -o - "$answer" 2> /dev/null)" || id=
  status="$(plutil -extract status raw -o - "$answer" 2> /dev/null)" || status=
  case "$status" in
    Accepted) return ;;
    Invalid | Rejected)
      echo "What Apple found:"
      xcrun notarytool log "$id" "${notary[@]}" || true
      fail "Apple refused to notarize $2 (submission $id); its log is above."
      ;;
  esac
  if [ -n "$id" ]; then
    fail "Apple did not finish with $2 within $deadline (submission $id). Run the job again later."
  fi
  fail "$2 did not get to Apple's notary service; what notarytool said is above. The key may have been revoked ($docs)."
}

# Apple may hand out the ticket a little after it said yes.
staple() {
  local try
  for try in 1 2 3 4 5 6; do
    xcrun stapler staple -q "$1" && return
    echo "no ticket for $(basename "$1") yet ($try)"
    sleep 20
  done
  fail "Apple's ticket could not be stapled to $(basename "$1")."
}

# notarized <file> <what it is> <how the system looks at it>...
notarized() {
  local said file="$1" what="$2"
  shift 2
  said="$(spctl --assess -vv "$@" "$file" 2>&1)" || true
  echo "$said"
  # The words, not the exit code: with its checks off, macOS accepts anything.
  grep -qx 'source=Notarized Developer ID' <<< "$said" || fail "macOS would not open $what."
  xcrun stapler validate -q "$file" || fail "$what has no ticket of Apple's in it."
}

notarized_app() {
  codesign --verify --deep --strict "$1" || fail "the signature of $2 does not hold."
  notarized "$1" "$2" --type execute
}

# --- The apps ---------------------------------------------------------------

apps=()
names=()
for archive in "${archives[@]}"; do
  place="$work/apps/${#apps[@]}"
  mkdir -p "$place"
  tar -xzf "$archive" -C "$place"
  app="$(find "$place" -mindepth 1 -maxdepth 1 -name '*.app')"
  [ -d "$app/Contents" ] || fail "$archive holds no app, or more than one."
  [ -d "$app/Contents/Resources/Metadata.appintents" ] ||
    fail "$archive was not made with package-macos.sh --to-sign: Shortcuts and Siri would miss in it."
  version="$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")"
  arch="$(lipo -archs "$app/Contents/MacOS/hatch-desktop")"
  name="Hatch-$version-macos-${arch/arm64/aarch64}"
  [[ " ${names[*]-} " != *" $name "* ]] || fail "two archives are $name."
  "$here/scripts/sign-macos.sh" --identity "$identity" --keychain "$keychain" "$app"
  # Apple looks at every program in it.
  while IFS= read -r -d '' file; do
    lipo -archs "$file" > /dev/null 2>&1 || continue
    signature="$(codesign --display -vv "$file" 2>&1)" || signature=
    if ! grep -q '^CodeDirectory .*flags=.*runtime' <<< "$signature" ||
      ! grep -q '^Timestamp=' <<< "$signature" ||
      ! grep -Eqx 'TeamIdentifier=[0-9A-Z]{10}' <<< "$signature"; then
      fail "$(basename "$file") in $name is not signed with the certificate, the hardened runtime and a timestamp: does sign-macos.sh know it?"
    fi
  done < <(find "$app" -type f -print0)
  apps+=("$app")
  names+=("$name")
done

ditto -c -k "$work/apps" "$work/apps.zip"
notarize "$work/apps.zip" "the apps (${names[*]})"

made="$work/made"
mkdir "$made"
for i in "${!apps[@]}"; do
  app="${apps[$i]}"
  staple "$app"
  COPYFILE_DISABLE=1 tar -czf "$made/${names[$i]}.tar.gz" -C "$(dirname "$app")" "$(basename "$app")"
  image="$work/image"
  mkdir "$image"
  ditto "$app" "$image/$(basename "$app")"
  ln -s /Applications "$image/Applications"
  # Now and then the system still holds the volume it wrote.
  for try in 1 2 3; do
    hdiutil create -quiet -volname "$(basename "$app" .app)" -srcfolder "$image" -fs HFS+ \
      -format UDZO -ov "$made/${names[$i]}.dmg" && break
    [ "$try" -lt 3 ] || fail "no disk image could be made of ${names[$i]}."
    sleep 10
  done
  rm -rf "$image"
  codesign --force --sign "$identity" --keychain "$keychain" --timestamp "$made/${names[$i]}.dmg"
done
for name in "${names[@]}"; do
  notarize "$made/$name.dmg" "$name.dmg"
  staple "$made/$name.dmg"
done

# --- What came out of it ----------------------------------------------------

for i in "${!names[@]}"; do
  name="${names[$i]}"
  app="$(basename "${apps[$i]}")"
  mkdir "$work/unpacked"
  tar -xzf "$made/$name.tar.gz" -C "$work/unpacked"
  notarized_app "$work/unpacked/$app" "the app in $name.tar.gz"
  rm -rf "$work/unpacked"
  notarized "$made/$name.dmg" "$name.dmg" --type open --context context:primary-signature
  mkdir "$work/volume"
  hdiutil attach -quiet -nobrowse -readonly -mountpoint "$work/volume" "$made/$name.dmg"
  mounted="$work/volume"
  notarized_app "$mounted/$app" "the app in $name.dmg"
  hdiutil detach -quiet -force "$mounted"
  mounted=
  rmdir "$work/volume"
done

mkdir -p "$out"
for file in "$made"/*; do
  mv "$file" "$out/"
  echo "$out/$(basename "$file")"
done
