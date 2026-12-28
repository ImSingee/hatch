#!/usr/bin/env bash
# Runs release-macos.sh with a certificate made for this run and a small app,
# as no part of it that needs the real values can be tried before a release:
# what it makes, what stops it, and that nothing of the certificate stays or
# shows. Apple's side is played by small programs that go before the system's
# (`xcrun`, `spctl`): nothing is sent to its notary service. codesign, the
# keychain and the disk images are real, and the network is needed for
# Apple's timestamps.
#
#   clients/desktop/scripts/test-release-macos.sh
#
# Then package-update-macos.sh makes an update of what came out, with a key of
# this run's. It needs nsh (HATCH_DESKTOP_NSH_BIN, or as that script finds it).
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/hatch-release-test.XXXXXX")"
trap 'rm -rf "$work"' EXIT
export RUNNER_TEMP="$work/temp"
mkdir "$RUNNER_TEMP"
unset GITHUB_ACTIONS
keychains="$(security list-keychains)"

# --- A small app, as package-macos.sh --to-sign packs it --------------------

nsh="${HATCH_DESKTOP_NSH_BIN:-$HOME/.nsh-0.11.0/bin/nsh}"
"$nsh" keygen "$work/updates" > /dev/null
export HATCH_CENTRAL_SERVER_URL=https://updates.example.com
HATCH_UPDATE_PUBLIC_KEY="$(cat "$work/updates.pub")"
export HATCH_UPDATE_PUBLIC_KEY

mkdir "$work/to-sign"
# app <arch> [<what is wrong with it>]
app() {
  local app="$work/app/Hatch.app" target="${1/aarch64/arm64}-apple-macosx13.0"
  rm -rf "$work/app"
  mkdir -p "$app/Contents/"{MacOS,Frameworks,Resources/Metadata.appintents}
  echo '{}' > "$app/Contents/Resources/Metadata.appintents/extract.actionsdata"
  # What HATCH_DESKTOP_CHECK_UPDATES has the app say.
  cat > "$work/program.c" << C
#include <stdio.h>
int main(void) { puts("$HATCH_CENTRAL_SERVER_URL\\n$HATCH_UPDATE_PUBLIC_KEY"); return 0; }
C
  echo 'const char *name = "hatch";' > "$work/library.c"
  xcrun clang -target "$target" "$work/program.c" -o "$app/Contents/MacOS/hatch-desktop"
  xcrun clang -target "$target" -dynamiclib "$work/library.c" \
    -o "$app/Contents/Frameworks/libhatch_desktop_shell.dylib"
  cat > "$app/Contents/Info.plist" << 'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>app.hatch.desktop.next.release-test</string>
<key>CFBundleExecutable</key><string>hatch-desktop</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.2.3</string>
</dict></plist>
PLIST
  case "${2-}" in
    metadata) rm -r "$app/Contents/Resources/Metadata.appintents" ;;
    helper) cp "$app/Contents/MacOS/hatch-desktop" "$app/Contents/Resources/helper" ;;
  esac
  "$here/scripts/sign-macos.sh" "$app" 2> /dev/null
  tar -czf "$work/to-sign/$1${2+-$2}.tar.gz" -C "$work/app" Hatch.app
}
app aarch64
app x86_64
app aarch64 metadata
app aarch64 helper

# --- A certificate ----------------------------------------------------------

password='p w"1$x'
cat > "$work/openssl.cnf" << 'CNF'
[req]
distinguished_name = name
[name]
[leaf]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
CNF
# identity <file> <name>
identity() {
  /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -keyout "$work/$1.key" -out "$work/$1.pem" \
    -subj "/CN=$2" -days 2 -config "$work/openssl.cnf" -extensions leaf 2> /dev/null
  /usr/bin/openssl pkcs12 -export -inkey "$work/$1.key" -in "$work/$1.pem" \
    -out "$work/$1.p12" -passout "pass:$password"
}
identity developer 'Developer ID Application: Example (TESTTEAM00)'
identity other 'Apple Development: Example (TESTTEAM00)'

# --- Apple, as each case wants it -------------------------------------------

export PLAYED="$work/played"
mkdir "$work/bin" "$PLAYED"
cat > "$work/bin/xcrun" << 'XCRUN'
#!/bin/bash
echo "$*" >> "$PLAYED/calls"
case "$1 $2" in
  'notarytool submit')
    [ -z "${MACOS_CERTIFICATE_PASSWORD-}${APPLE_NOTARY_KEY_P8-}" ] || echo "xcrun got a secret" >> "$PLAYED/leaks"
    [ "$4" = --key ] && [ "$(cat "$5")" = "$NOTARY_KEY" ] || exit 65
    case "$3" in *.dmg) what=dmg ;; *) what=app; ditto -x -k "$3" "$PLAYED/apps" ;; esac
    [ "$PLAY" != offline ] || { echo 'Error: no network' >&2; exit 69; }
    status=Accepted
    [ "$PLAY" != "refuse-$what" ] || status=Invalid
    [ "$PLAY" != slow ] || status='In Progress'
    echo "{\"id\":\"00000000-$what\",\"message\":\"Processing\",\"status\":\"$status\"}"
    # A no ends with 0 as well.
    [ "$PLAY" != slow ] || exit 1
    ;;
  'notarytool log') echo '{"issues":[{"message":"The signature is odd."}]}' ;;
  'stapler staple')
    file="${*: -1}"
    if [ "$PLAY" = late ] && [ ! -e "$PLAYED/late" ]; then touch "$PLAYED/late"; exit 65; fi
    if [ -d "$file" ]; then echo ticket > "$file/Contents/CodeResources"; else xattr -w ticket 1 "$file"; fi
    ;;
  'stapler validate')
    file="${*: -1}"
    if [ -d "$file" ]; then [ -e "$file/Contents/CodeResources" ]; else xattr -p ticket "$file" > /dev/null 2>&1; fi
    ;;
  *) exec /usr/bin/xcrun "$@" ;;
esac
XCRUN
cat > "$work/bin/spctl" << 'SPCTL'
#!/bin/bash
echo "${*: -1}: accepted"
if [ "$PLAY" = off ]; then echo 'override=security disabled'; else echo 'source=Notarized Developer ID'; fi
SPCTL
# A certificate that is not Apple's names no team.
cat > "$work/bin/codesign" << 'CODESIGN'
#!/bin/bash
[ "$1" = --display ] || exec /usr/bin/codesign "$@"
/usr/bin/codesign "$@" 2>&1 | sed '/^Authority=/,$s/^TeamIdentifier=not set$/TeamIdentifier=TESTTEAM00/' >&2
CODESIGN
# Shorter, but not nothing: the system may need the moment to let go of a volume.
printf '#!/bin/bash\nexec /bin/sleep 1\n' > "$work/bin/sleep"
chmod +x "$work"/bin/*
export PATH="$work/bin:$PATH"

# --- The cases ---------------------------------------------------------------

export NOTARY_KEY='-----BEGIN PRIVATE KEY-----
notary-secret
-----END PRIVATE KEY-----'
values=(
  MACOS_CERTIFICATE_P12="$(base64 -i "$work/developer.p12")"
  MACOS_CERTIFICATE_PASSWORD="$password"
  APPLE_NOTARY_KEY_P8="$NOTARY_KEY"
  APPLE_NOTARY_KEY_ID=KEYID00000
  APPLE_NOTARY_ISSUER_ID=00000000-0000-0000-0000-000000000000
)
both=("$work/to-sign/aarch64.tar.gz" "$work/to-sign/x86_64.tar.gz")
wrong() {
  echo "FAILED: $1" >&2
  [ ! -f "$work/said" ] || sed 's/^/  | /' "$work/said" >&2
  exit 1
}

# run <expected exit code> <what Apple does> <what it says> [<value>...] -- <argument>...
run() {
  local expected="$1" says="$3" code=0 set=() secret
  export PLAY="$2"
  shift 3
  while [ "$1" != -- ]; do set+=("$1"); shift; done
  shift
  rm -rf "$PLAYED" "$work/out"
  mkdir "$PLAYED"
  env "${values[@]}" ${set[@]+"${set[@]}"} \
    "$here/scripts/release-macos.sh" "$@" > "$work/said" 2>&1 || code=$?
  [ "$code" -eq "$expected" ] || wrong "$PLAY: exit $code, not $expected"
  grep -qF -- "$says" "$work/said" || [ -z "$says" ] || wrong "$PLAY: does not say \"$says\""
  [ "$code" -eq 0 ] || [ ! -e "$work/out" ] || wrong "$PLAY: published something"
  # Whatever came of it.
  [ -z "$(ls -A "$RUNNER_TEMP")" ] || wrong "$PLAY: left $(ls -A "$RUNNER_TEMP")"
  [ "$(security list-keychains)" = "$keychains" ] || wrong "$PLAY: changed the list of keychains"
  [ ! -e "$PLAYED/leaks" ] || wrong "$PLAY: $(cat "$PLAYED/leaks")"
  touch "$PLAYED/calls"
  for secret in "$password" notary-secret "$(base64 -i "$work/developer.p12" | cut -c1-60)"; do
    ! grep -qF -- "$secret" "$work/said" "$PLAYED/calls" || wrong "$PLAY: shows a secret"
  done
  echo "ok: exit $expected, ${says:-nothing to say}"
}

run 0 yes '' -- --check
run 1 yes 'lacks MACOS_CERTIFICATE_P12 MACOS_CERTIFICATE_PASSWORD (' \
  MACOS_CERTIFICATE_P12= MACOS_CERTIFICATE_PASSWORD= -- --check
run 1 yes 'lacks APPLE_NOTARY_KEY_P8 APPLE_NOTARY_KEY_ID APPLE_NOTARY_ISSUER_ID (' \
  APPLE_NOTARY_KEY_P8=$'\n' APPLE_NOTARY_KEY_ID= APPLE_NOTARY_ISSUER_ID= -- --out "$work/out" "${both[@]}"
[ ! -s "$PLAYED/calls" ] || wrong 'asked Apple without the key'

run 0 late 'no ticket for Hatch.app yet (1)' -- --out "$work/out" "${both[@]}"
[ "$(grep -c '^notarytool submit' "$PLAYED/calls")" -eq 3 ] ||
  wrong 'other than one submission for the apps and one for each image'
for i in 0 1; do
  arch="$(basename "${both[$i]}" .tar.gz)"
  file="$work/out/Hatch-1.2.3-macos-$arch"
  rm -rf "$work/app"
  mkdir "$work/app"
  tar -xzf "$file.tar.gz" -C "$work/app"
  contents=Hatch.app/Contents
  [ -e "$work/app/$contents/CodeResources" ] || wrong "no ticket in the $arch archive"
  [ "$(stat -f %Lp "$work/app/$contents/Info.plist")" = 644 ] || wrong 'others cannot read the app'
  [ "$(lipo -archs "$work/app/$contents/MacOS/hatch-desktop")" = "${arch/aarch64/arm64}" ] || wrong "$arch is another"
  # What Apple saw is what is published.
  cmp "$work/app/$contents/MacOS/hatch-desktop" "$PLAYED/apps/$i/$contents/MacOS/hatch-desktop"
  codesign --verify "$file.dmg"
done

# The update made of them is of the stapled app: the manifest has the digest of
# the very archive.
mv "$work/out" "$work/released"
macs=(--mac "$work/released/Hatch-1.2.3-macos-aarch64.tar.gz" --mac "$work/released/Hatch-1.2.3-macos-x86_64.tar.gz")
update() {
  rm -rf "$work/update"
  "$here/scripts/package-update-macos.sh" --key "$work/updates.secret" --out "$work/update" "$@" > "$work/said" 2>&1
}
update "${macs[@]}" || wrong 'made no update'
for arch in aarch64 x86_64; do
  digest="$(shasum -a 256 "$work/released/Hatch-1.2.3-macos-$arch.tar.gz" | cut -d' ' -f1)"
  grep -q "$digest" "$work/update/latest.json" || wrong "the manifest has another $arch archive"
done
echo 'ok: an update of what was released'
! update --mac "$work/to-sign/aarch64.tar.gz" || wrong 'made an update of an app without a ticket'
grep -q 'is not notarized' "$work/said" || wrong 'does not say that the ticket is missing'
# The second is a part of the right one.
for server in https://other.example.com https://updates.example.co; do
  ! HATCH_CENTRAL_SERVER_URL="$server" update "${macs[@]}" || wrong "made an update for $server"
  grep -q "was built with https://updates.example.com and .*, not $server and " "$work/said" ||
    wrong 'does not say which server the app has'
done
echo 'ok: no update without a ticket, or for another server'

run 1 refuse-app 'The signature is odd.' -- --out "$work/out" "${both[@]}"
run 1 refuse-dmg 'refused to notarize Hatch-1.2.3-macos-aarch64.dmg (submission 00000000-dmg)' \
  -- --out "$work/out" "${both[@]}"
run 1 slow 'did not finish with the apps' -- --out "$work/out" "${both[0]}"
run 1 offline "did not get to Apple's notary service" -- --out "$work/out" "${both[0]}"
run 1 off 'macOS would not open the app' -- --out "$work/out" "${both[0]}"
run 1 yes 'cannot be opened with MACOS_CERTIFICATE_PASSWORD' MACOS_CERTIFICATE_PASSWORD=wrong \
  -- --out "$work/out" "${both[0]}"
run 1 yes 'is no Developer ID Application one' MACOS_CERTIFICATE_P12="$(base64 -i "$work/other.p12")" \
  -- --out "$work/out" "${both[0]}"
run 1 yes 'was not made with package-macos.sh --to-sign' \
  -- --out "$work/out" "$work/to-sign/aarch64-metadata.tar.gz"
run 1 yes 'helper in Hatch-1.2.3-macos-aarch64 is not signed' \
  -- --out "$work/out" "$work/to-sign/aarch64-helper.tar.gz"

# What codesign needs between the certificate and Apple's root: a runner's
# image has it, and the script brings none.
if [ "${CI-}" = true ]; then
  issuers="$(security find-certificate -a -c 'Developer ID Certification Authority' -p |
    awk '/BEGIN/ { n++ } { print > (dir "/issuer" n ".pem") }' dir="$work" &&
    for file in "$work"/issuer*.pem; do /usr/bin/openssl x509 -noout -subject -in "$file"; done)"
  [[ "$issuers" == *G2* ]] || wrong "this system lacks Apple's G2 certificate for Developer ID: $issuers"
  echo "ok: this system has Apple's certificate for Developer ID"
fi

# The words the script goes by, from the system itself, for an app that Apple
# notarized: a runner's checks may be off.
for app in /Applications/*.app; do
  said="$(/usr/sbin/spctl --assess -vv --type execute "$app" 2>&1)" || true
  if grep -qx 'source=Notarized Developer ID' <<< "$said"; then
    echo "ok: this system knows a notarized app"
    exit 0
  fi
done
rm "$work/said"
wrong "spctl names no app in /Applications as notarized ($(/usr/sbin/spctl --status 2>&1))"
