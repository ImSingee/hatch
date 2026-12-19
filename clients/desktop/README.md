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

Checks, as CI runs them (`.github/workflows/desktop-host.yml`, on macOS and
Windows):

```bash
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
HATCH_DESKTOP_SMOKE=1 cargo run -p hatch-desktop
```

## Running

| Variable                | Effect                                                                                                                                                                                                    |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HATCH_DESKTOP_PROFILE` | A separate copy of everything (instances, the UI's storage, credentials), named by 1 to 32 of `a-z`, `0-9` and `-`. Use one for development and acceptance.                                               |
| `HATCH_DESKTOP_SMOKE=1` | Keeps nothing (a scratch directory, credentials in memory) and exits 0 once the platform UI started and the host answered its `hello` and `instances.list`; 1 after 60 s or when the window closes first. |
| `HATCH_DESKTOP_LOG`     | The log filter (`env_logger` syntax), `info` by default.                                                                                                                                                  |

What it keeps:

- The instance list, with no secrets: `~/Library/Application Support/app.hatch.desktop/instances.json`
  on macOS, `%LOCALAPPDATA%\app.hatch.desktop\instances.json` on Windows.
  A profile uses `app.hatch.desktop.next.<profile>`.
  Each entry carries a SHA-256 fingerprint of its session token, and a
  token is used only beside the entry that names it. A token the list
  stops naming is listed as `unused` in the same write until the
  credential store deletes it; each start tries again.
- The platform UI's storage beside it, under `ui/`: one directory per
  saved instance, named by its entry's random id (new each time the
  instance is saved, so an instance added again starts empty), and one for
  the picker. Removing an instance takes it off the list first, then
  deletes its directory. A start whose list was read whole deletes any
  directory no entry names; one whose list could not be read deletes
  none, and deletes no credential. The next change to the list still
  writes over one it could not read, so the entries it held are lost from
  then on; it is written marked incomplete, so no later start deletes
  storage either.
- `host.lock`: one process holds a copy's data at a time, and a second one
  started on the same data says so and quits.
- Session tokens in the Keychain (macOS) or the Credential Manager
  (Windows), under the service `app.hatch.desktop.credentials` (a profile:
  `app.hatch.desktop.next.<profile>.credentials`), one item per instance origin. A Windows credential holds at
  most 2,560 bytes, so a longer token takes up to four. The tail records
  live in two slots: a new token is written into the slot the current
  head does not name, and writing the head commits it, so a failed write
  keeps the token before it. Deleting removes the head first, and only a
  removed head counts as deleted (`crates/core/src/chunks.rs`).

Builds are signed ad hoc. macOS ties a Keychain item to the code signature
of the build that wrote it, so a new build asks once to read the sessions
an older one saved.

## What it serves

The picker and device sign-in (client `hatch-desktop`), sign-out, the
session check when the app comes to the front, the instance's theme
(`hatch.theme.get`) and `url.open`. Signed in, it runs its built-in copy of
the platform UI, granted what that copy declares but narrowed: the picker
reaches no host itself, and a signed-in engine reaches only its instance's
host, scheme and port (one `network.http` rule). A loopback instance is
reached directly, never through a system proxy; others through the
proxy the system names, trusting the system's certificate roots. Not yet: the instance's package, Apps and their engines,
the Desk's widgets, the menu's sections and shortcuts, `hatch://` links,
notifications, downloads, updates and announcements, and a release package
(`scripts/bundle-macos.sh` builds a development app).
