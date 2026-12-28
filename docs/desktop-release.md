# Desktop releases

The Release workflow (`.github/workflows/release.yml`) sets every product
version, tags the commit `v<version>` and starts the builds of the tag, the
"Desktop Host" workflow (`.github/workflows/desktop-host.yml`) among them. It
leaves, as artifacts kept 30 days:

| Artifact                              | For                                                                          | Signed by                                  |
| ------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------ |
| `Hatch-<version>-macos-<arch>.dmg`    | People. `aarch64` is Apple silicon, `x86_64` Intel                           | The certificate; notarized, ticket stapled |
| `Hatch-<version>-macos-<arch>.tar.gz` | [Updates](../clients/desktop/README.md#updates): the same app, byte for byte | The certificate; notarized, ticket stapled |
| `Hatch-<version>-windows-x86_64-*`    | Windows: the installer, and the archive for updates                          | Nobody                                     |
| `macos-to-sign` (7 days)              | Nobody: what the last job signs. Do not install it                           | Ad hoc                                     |

A build of master makes the same without the certificate and without disk
images. Only a release has the Apps' actions in Shortcuts and Siri
([app-actions.md](app-actions.md#the-macos-client)), since macOS runs those of
no app without a team.

## How a Mac release is signed

1. **What signs the Mac app** looks whether the five values below are there,
   and fails within a minute with the names of those that are not. It learns
   nothing else of the secrets. The other jobs go on, so the app is built and
   Windows gets its files, but the last job is skipped and no Mac app comes
   out. Set what is missing and use "Re-run failed jobs".
2. The **macOS** job tests and builds as ever, then packs the app with
   `package-macos.sh --to-sign`. It has no certificate and never names the
   environment. What it hands over is what gets signed, so every action in
   the workflow is pinned to a commit: keep it so.
3. **Sign the Mac app** gets those archives and runs
   `clients/desktop/scripts/release-macos.sh`: no package is installed and
   nothing is built there, so no other project's code runs beside the
   certificate. The script

   - puts the certificate into a keychain of its own, with a password made for
     the run, and finds the certificate's SHA-1 in it,
   - signs both apps (`sign-macos.sh`), with the hardened runtime,
   - sends them to Apple, waits up to 45 minutes, prints Apple's log if the
     answer is no, and staples the ticket to each,
   - packs the archives and the disk images from the stapled apps, and has
     the images signed, notarized and stapled too,
   - unpacks all four and asks macOS (`spctl`, `stapler validate`) whether it
     would open them,
   - deletes the keychain and the key, whatever happened.

   Then the apps start once, and only then are they uploaded.

If any of it fails, no Mac app is published, signed or not. When Apple took too
long, use "Re-run failed jobs" within 7 days: it signs the same build again.

`clients/desktop/scripts/test-release-macos.sh` runs the script in every run of
"Desktop Host" but a release's, with a certificate made for the run and
programs in the place of Apple's. The certificate, the key and Apple's service
themselves are first used by a release.

## The environment `desktop-release`

Only runs on tags `v*` may use it (Settings → Environments). The code of the tag
is what runs, so whoever has write access can push such a tag and do what they
like with the certificate and the key; nothing in the repository can prevent
that. Two settings can, and are needed before anybody but the owner has write
access:

- **Required reviewers** of the environment: no job gets a secret before one of
  them approved it. A release asks twice, for the check of the values and for
  the signing. Look at the tag's commit before you approve.
- A **ruleset for tags `v*`** that keeps others from making, moving and deleting
  them. The Release workflow pushes the tag with its own token, so GitHub Actions
  has to be on the ruleset's bypass list. Alone it is not enough: a changed
  Release workflow, started on another branch, has that token too.

| Name                         | Kind     | What it is                                                                                           |
| ---------------------------- | -------- | ---------------------------------------------------------------------------------------------------- |
| `MACOS_CERTIFICATE_P12`      | Secret   | The Developer ID Application certificate with its private key, and no other: a `.p12` file in base64 |
| `MACOS_CERTIFICATE_PASSWORD` | Secret   | The password of that file                                                                            |
| `APPLE_NOTARY_KEY_P8`        | Secret   | The text of the App Store Connect API key, `AuthKey_<key ID>.p8`                                     |
| `APPLE_NOTARY_KEY_ID`        | Variable | Its key ID                                                                                           |
| `APPLE_NOTARY_ISSUER_ID`     | Variable | The issuer ID, shown above the list of keys                                                          |

No other workflow, repository secret or machine needs them. Neither file enters
Git. `gh secret set` reads a secret from its standard input, so it shows in no
command:

```sh
base64 -i certificate.p12 | gh secret set MACOS_CERTIFICATE_P12 --env desktop-release
gh secret set MACOS_CERTIFICATE_PASSWORD --env desktop-release
gh secret set APPLE_NOTARY_KEY_P8 --env desktop-release < AuthKey_<key ID>.p8
gh variable set APPLE_NOTARY_KEY_ID --env desktop-release --body <key ID>
gh variable set APPLE_NOTARY_ISSUER_ID --env desktop-release --body <issuer ID>
```

### Renewing the certificate

It ends on **January 25, 2028**. A release after that fails and says so. What
was released before goes on: it opens, installs and updates, since each
signature has Apple's timestamp from a time when the certificate held.

1. As the Account Holder of the Apple Developer account, make a new "Developer
   ID Application" certificate, of the same team (Certificates, Identifiers &
   Profiles, or Xcode → Settings → Accounts → Manage Certificates). A team may
   have five, so the old one need not go first.
2. In Keychain Access select that certificate alone, export it as `.p12` with
   a password, and set the two secrets above. Delete the file.
3. The next release uses it. Nothing in the repository names the certificate.

Do not revoke the old one: macOS then no longer opens what it signed. Revoke a
certificate only when its key got into other hands.

macOS knows the signed app by its bundle id and its team, not by the
certificate, so a renewed one keeps the Keychain items and permissions. One of
another team does not.

### Replacing the notary key

App Store Connect shows no end date for it; replace it when it was revoked or
got into other hands. An Admin makes one: App Store Connect → Users and Access →
Integrations → App Store Connect API → **Team Keys**. Only a team key has the
issuer ID the script needs. The access "Developer" is said to be enough
([Apple's forum](https://developer.apple.com/forums/thread/133063)); Apple's
documentation names none. The file can be downloaded once only. Set the secret
and the key ID, then revoke the old key there. What was notarized with it stays
so.

## Publishing an update

The updates' own key is on the machine that releases, never in CI. So CI makes
no manifest, and the manifest is made last: it holds the digest of each
archive, which the ticket is part of. Download the archives from the page of
the release's "Desktop Host" run and pack them, on a Mac:

```sh
HATCH_CENTRAL_SERVER_URL=<origin> HATCH_UPDATE_PUBLIC_KEY="$(cat hatch-updates.pub)" \
  clients/desktop/scripts/package-update-macos.sh --key hatch-updates.secret \
  --mac <aarch64 archive> --mac <x86_64 archive> --with <Windows archive> \
  --previous <archive of the release before>... --notes notes.txt
```

It takes no Mac archive whose app has no ticket or was built with another
server or key. So this works from the first release that was built with both, as
the repository variables of the same names. Until they are set, a release looks
for no updates, and the next one is put in its place by hand.

Without `--mac` the script builds the app itself, signed ad hoc: that is for
acceptance.

## From an ad hoc Hatch to a signed one

Every Hatch for Mac before the first signed release is signed ad hoc.

- **Updates.** An installed Hatch takes the signed one like any other update: it
  checks that the manifest is signed with the updates' key and that the app's
  signature holds, not whose it is. A Hatch built without a central server
  finds no updates, signed or not: there the user puts the new app from the
  disk image in the place of the old one.
- **Sign-ins.** The Keychain gave the saved sessions to the exact build that
  wrote them. So the first signed Hatch has macOS ask once for each, with the
  user's login password, as every ad hoc update did. "Always Allow" ends that.
  After a "Deny", the user signs in again. What the signed Hatch saves, every
  later one of the same team reads without a question.
- **Permissions** that macOS keeps by signature, such as the one for the
  Downloads folder, may be asked for once more. The data, which is kept by the
  bundle id, stays.
- **Back to an ad hoc build**, the same question comes again, at each build.
- **The applications of one App** keep their own signature, sessions and
  permissions: an update of Hatch does not touch them.

## The applications of one App

Hatch makes them on the user's Mac and signs them ad hoc there
([README](../clients/desktop/README.md#the-application-of-one-app)). A signed and
notarized Hatch does the same:

- Such an application was not downloaded, so macOS does not ask for
  notarization. Nothing in it carries Hatch's ticket or its quarantine mark.
- It loads Hatch's library. The hardened runtime would refuse a library of
  another signer, but it guards the program that has it. Hatch signs the
  application without it, so never add `--options runtime` there.
- Moved to another Mac by a download it is blocked, as before.
- It has no actions in Shortcuts, having no team. Hatch offers those of the
  same App.
