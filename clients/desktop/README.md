# Hatch desktop host

The Hatch app for macOS and Windows on NSH 0.10.1. One window runs the
platform UI (`packages/hatch-platform-ui`) and answers its host contract
(`docs/platform-ui-host.md`). It replaces the Tauri app in `desktop/`, which
keeps shipping until this host reaches parity.

## Layout

| Path          | What it is                                                                                                                                                       |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `crates/core` | `hatch-desktop-core`, platform-neutral: instance origins, the instance list, device sign-in, the session check, and which engine runs with which calls (`host`). |
| `app`         | `hatch-desktop`, the binary: the built-in platform UI, the engines' channels, and the AppKit and Win32 layers (`src/platform`).                                  |
| `scripts`     | `build-platform-ui.ts`, which compiles the built-in copy.                                                                                                        |

## Building

The binary embeds the platform UI compiled by the NSH CLI of the release
the crates pin. Bytecode is valid only for the runtime that compiled it, so
`app/build.rs` refuses a copy another release built.

```bash
pnpm install
pnpm desktop:platform-ui
cd clients/desktop && cargo run -p hatch-desktop
```

`pnpm desktop:platform-ui` uses `HATCH_DESKTOP_NSH_BIN`, else
`~/.nsh-0.10.1/bin/nsh`, else `nsh` on the path, and writes
`clients/desktop/target/platform-ui` (or `HATCH_PLATFORM_UI_DIR` for the
build to read another directory).

On macOS, `clients/desktop/scripts/bundle-macos.sh` lays the binary out as
an app signed ad hoc, in `clients/desktop/target/bundle`. Give development
copies a profile: the app then has its own bundle id
(`app.hatch.desktop.next.<profile>`) and always runs that profile, so the
system never takes it for an installed Hatch or the Tauri app's "Hatch Dev"
(`app.hatch.desktop.dev`):

```bash
clients/desktop/scripts/bundle-macos.sh --profile dev
```

A development app registers `hatch-next-dev:` links, read as `hatch:` ones
(the iOS and Android development builds use the same scheme). `hatch:` stays
with the Tauri app until this host replaces it, so an app made without
`--profile` registers no scheme, and the browser's approval page does not
bring a development app back. Copies with different profiles share the
scheme: name the one that opens a link.

```bash
open -a "clients/desktop/target/bundle/Hatch Next (dev).app" 'hatch-next-dev://agent'
```

Checks, as CI runs them (`.github/workflows/desktop-host.yml`, on macOS and
Windows):

```bash
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
HATCH_DESKTOP_SMOKE=1 cargo run -p hatch-desktop
```

## Running

| Variable                | Effect                                                                                                                                                                                                                                                                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HATCH_DESKTOP_PROFILE` | A separate copy of everything (instances, the UI's storage, credentials), named by 1 to 32 of `a-z`, `0-9` and `-`. Use one for development and acceptance. A development run (`cargo run`: outside an app bundle on macOS, a debug build on Windows) without it uses the profile `dev`, never the released app's data and credentials. |
| `HATCH_DESKTOP_SMOKE=1` | Keeps nothing (a scratch directory, credentials in memory) and exits 0 once the platform UI started and the host answered its `hello` and `instances.list`; 1 after 60 s, or on Windows when the window closes first.                                                                                                                   |
| `HATCH_DESKTOP_LOG`     | The log filter (`env_logger` syntax), `info` by default.                                                                                                                                                                                                                                                                                |

What it keeps:

- The instance list, with no secrets:
  `~/Library/Application Support/app.hatch.desktop/instances.json` on macOS,
  `%LOCALAPPDATA%\app.hatch.desktop\instances.json` on Windows. A profile
  uses `app.hatch.desktop.next.<profile>`. Each entry carries a SHA-256
  fingerprint of its session token, and a token is used only beside the
  entry that names it. A token the list stops naming is listed as `unused`
  in the same write until the credential store deletes it; each start tries
  again, but only from a list read whole: once a list is marked incomplete,
  its unused credentials stay until the instance is signed in to or removed
  again.
- The platform UI's storage beside it, under `ui/`: one directory per saved
  instance, named by its entry's random id (new each time the instance is
  saved, so an instance added again starts empty), and one for the picker.
  The instance's platform UI package and its trust store are kept the same
  way, under `platform-ui/` and `trust/`. Removing an instance takes it off
  the list first, then deletes its directories. A start whose list was read
  whole deletes any directory no entry names; one whose list could not be
  read deletes none, and deletes no credential. The next change to the list
  still writes over one it could not read, so the entries it held are lost
  from then on; it is written marked incomplete, so no later start deletes
  storage either.
- `host.lock`: one process holds a copy's data at a time, and a second one
  started on the same data says so and quits.
- Session tokens in the Keychain (macOS) or the Credential Manager
  (Windows), under the service `app.hatch.desktop.credentials` (a profile:
  `app.hatch.desktop.next.<profile>.credentials`). An instance origin has
  two items, named by the origin and by the origin with `|1`, and its
  entry names the one that holds its session: a new session replacing a
  live one goes in the other, and the list naming it commits the change,
  so the session before stays whole until then; the other item is then
  deleted. A Windows credential holds at
  most 2,560 bytes, so a longer token takes up to four. The tail records
  live in two slots: a new token is written into the slot the current
  head does not name, and writing the head commits it, so a failed write
  keeps the token before it. Deleting removes the head first, and only a
  removed head counts as deleted (`crates/core/src/chunks.rs`).

Builds are signed ad hoc. macOS ties a Keychain item to the code signature
of the build that wrote it, so a new build asks once to read the sessions
an older one saved. The window shows first, and the first engine starts
once the Keychain answered.

## What it serves

The picker and device sign-in (client `hatch-desktop`), sign-out, the
session check when the app comes to the front, the instance's theme
(`hatch.theme.get`, `theme.changed`, and read again each time the app comes
to the front), `language.changed`, `instances.choose` and `url.open`. Signed
in, it runs the instance's platform UI package (`docs/platform-ui-host.md`,
"The instance's package"): it fetches the package and the instance's trust
material in the background, checks it (signature, identity, host contract,
and capabilities within the built-in copy's grant), caches it per instance
under `platform-ui/` with NSH's trust store under `trust/`, and runs it from
the next start; until then, and whenever one fails, the built-in copy. A
revocation of the package that runs restarts the engine on the built-in copy
at once. NSH 0.10.1 reports an engine that failed to start only in its
development build, so a package that does not call `hello` within 20 seconds
counts as not started: its digest is refused and the built-in copy starts. A
cached file damaged on disk is not a refusal: it is deleted and downloaded
again.

Every engine runs under the built-in copy's grant, narrowed for its role:
each names only the host calls its role is answered, the picker reaches
no host and shows no web view, and a signed-in engine reaches only its
instance's host, scheme and port (one `network.http` rule, no
WebSocket). A loopback instance is reached directly, never through a
system proxy; others through the proxy the system names, trusting the
system's certificate roots.

On macOS a signed-in engine opens Apps (`apps.open`, `apps.attach`,
`apps.close`): a `native` App in an NSH engine of its own, its package
verified in the instance's trust store and cached under `apps/packages/`,
its storage and NSH's caches under
`apps/data/<instance>/accounts/<account>/`; a `web` App in a `WKWebView`
whose store nothing keeps, signed in with a handoff of its own, whose
`alert`, `confirm`, `prompt` and file inputs show on the window. Up to 12
run at once: one more ends the one shown least recently, once it started.
Signing out ends them and moves what they saved aside before the session is
revoked, then deletes it; a launch deletes what a stopped sign-out left.
Windows lists no App capability yet.

It runs the Desk's `native` widgets too (`apps.open` with a `widget:<id>`
surface, `widgets.*`): each placement in an NSH engine of its own with a
smaller heap (32 MB, an App has 96 MB) and its own storage under `.widgets/`
beside the Apps'. Up to 12 run at once, counted apart from the Apps; one more
is refused, and none is ended to make room. They run while the Desk shows.

On macOS it opens `hatch:` links (`link.open`): those a web App's page
follows, and those the system hands the app. A link for another instance the
device is signed in to asks before it switches; one for an instance without
a session says so. Windows registers no scheme and lists no `links` yet.

On macOS downloads (`url.open` with `download`, and what a web App's page
starts) are written under `downloads/` in the app's data, which each launch
empties, and move to the user's Downloads folder once whole: numbered beside
a file of the same name, never over it, and marked as coming from the
network. A failure shows on the window, once that is in view. Windows lists no `downloads` yet.

On macOS the signed-in instance's new notifications show in the system's while
the app runs ("Notifications on the desktop" in `docs/platform-ui-host.md`).
Only an app bundle can show them: `cargo run` follows none. Windows shows none
yet.

The macOS menu shows the instance's sections (`⌘1` Desk, `⌘2` Agent, `⌘3` All
Apps, `⌘4` Notifications, `⌘,` Settings), switches instance, signs out and opens the instance on the web; without a signed-in
instance those are disabled. Closing the window (`⌘W`) hides it and the app
goes on, as the Tauri app does: `⌘0` or the Dock shows it again.

Not yet: the capabilities of `hatch.native.*`, updates and
announcements, and a release package (`scripts/bundle-macos.sh` builds a development app).
