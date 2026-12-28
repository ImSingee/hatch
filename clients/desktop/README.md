# Hatch desktop host

The Hatch app for macOS and Windows on NSH 0.11.0. One window runs the
platform UI (`packages/hatch-platform-ui`) and answers its host contract
(`docs/platform-ui-host.md`). It replaced an earlier app built with Tauri,
called "the Tauri app" below: copies of it may still be installed.

## Layout

| Path          | What it is                                                                                                                                                                                                                                                                                                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `crates/core` | `hatch-desktop-core`, platform-neutral: instance origins, the instance list, device sign-in, the session check, and which engine runs with which calls (`host`).                                                                                                                                                                                                               |
| `app`         | `hatch-desktop`, a library and the binary that runs it: the built-in platform UI, the engines' channels, and the AppKit and Win32 layers (`src/platform`).                                                                                                                                                                                                                     |
| `macos`       | How the macOS app starts: `shell` is `app` as the library `libhatch_desktop_shell.dylib`, `launcher` the small program that loads it (see "The application of one App"), `intents` the Swift part for Shortcuts and Siri (see "Shortcuts and Siri").                                                                                                                           |
| `scripts`     | `build-platform-ui.ts`, which compiles the built-in copy; `bundle-macos.sh`, `package-macos.sh` and `package-update-macos.sh`, which make the macOS app, its archives and its updates; `sign-macos.sh` and `release-macos.sh`, which sign and notarize a release; `bundle-windows.ps1` and `installer-windows.ps1`, which make the Windows app, its archive and its installer. |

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
`~/.nsh-0.11.0/bin/nsh`, else `nsh` on the path, and writes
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
(the iOS and Android development builds use the same scheme). Only an app made
without `--profile`, the released one, registers `hatch:`, so the browser's
approval page does not bring a development app back. Copies with different profiles share the
scheme: name the one that opens a link.

```bash
open -a "clients/desktop/target/bundle/Hatch Next (dev).app" 'hatch-next-dev://agent'
```

### Shortcuts and Siri

The Apps' actions ([docs/app-actions.md](../../docs/app-actions.md#the-macos-client))
are in Shortcuts only from an app signed with a developer certificate. Name
yours by its SHA-1; `security find-identity -v -p codesigning` lists them:

```bash
clients/desktop/scripts/bundle-macos.sh --profile dev --identity <SHA-1> --out <dir>
```

- It needs Xcode, which reads the actions out of the Swift part
  (`scripts/build-intents-macos.sh`), and the network, for Apple's timestamp.
- Move the app to `/Applications` or `~/Applications` and open it once.
  Shortcuts lists the actions of an app that is elsewhere, but may not run
  them.
- Shortcuts shows them beside those of an installed Hatch, under this app's
  name. When you are done, delete the app and have the system forget it, or
  its actions stay:

  ```bash
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -u <app>
  ```

Without `--identity` the app is built with none of this. In CI only a release
has a certificate; every other run builds the part into the smoke copy, to see
that it links and starts.

On Windows `clients\desktop\scripts\bundle-windows.ps1` (`-Profile dev`) lays
the app out in a directory of its own: the program, `Hatch.png` (the icon of its
notifications) and `hatch.json`, which names its id as the bundle does on macOS.
The released app registers `hatch:` for the user at each start
(`HKEY_CURRENT_USER\Software\Classes\hatch`), and a copy with a profile
registers no scheme. The uninstaller takes the key away; where the app was only
unpacked, deleting it leaves the key: take it away with
`Remove-Item HKCU:\Software\Classes\hatch -Recurse`, or start the copy that
shall have the links. For the debug build a script registers `hatch-next-dev:`
(`-Remove` undoes it).

```powershell
clients\desktop\scripts\register-links-windows.ps1
Start-Process 'hatch-next-dev://agent'
```

Checks, as CI runs them (`.github/workflows/desktop-host.yml`, on macOS and
Windows). On Windows the tests show a widget built with `@hatch/ui`:
`node_modules/.bin/tsx clients/desktop/scripts/build-test-widget.ts` first, in
the root of the repository.

```bash
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
HATCH_DESKTOP_SMOKE=1 cargo run -p hatch-desktop
```

## Installing a build

Each push to master uploads the app as artifacts of the "Desktop Host"
workflow, kept 30 days:
`Hatch-<version>-macos-aarch64.tar.gz` (Apple silicon),
`Hatch-<version>-macos-x86_64.tar.gz` (Intel), and for Windows
`Hatch-<version>-windows-x86_64-setup.exe`, the installer, and
`Hatch-<version>-windows-x86_64.zip`, the archive an update downloads.
`clients/desktop/scripts/package-macos.sh` and `bundle-windows.ps1 -Release`
make the same archives. No developer certificate signs them, so macOS and
Windows warn before the first start.

A release, built from its tag, uploads the same for Windows. For macOS it
uploads the app signed with a Developer ID certificate and notarized by Apple,
which opens without a warning and offers the Apps' actions: as an archive and as
the disk image people download, `Hatch-<version>-macos-<arch>.dmg`.
[docs/desktop-release.md](../../docs/desktop-release.md) says how, and what the
first of them means for an installed Hatch.

They are told of the central server ("Announcements", "Updates") by the
repository variables of the same names: `HATCH_CENTRAL_SERVER_URL`,
`HATCH_UPDATE_PUBLIC_KEY`, `HATCH_CENTRAL_SERVER_KEYS` and
`HATCH_RELEASE_CHANNEL`. All four are public values. Until they are set, the
app has no announcements and no updates, and everyone who installed it
installs the first one that has them by hand.

### The Windows installer

`installer-windows.ps1` makes it with [Inno Setup](https://jrsoftware.org) 6.7
from the directory `bundle-windows.ps1` laid out
(`-App "…\Hatch Next (dev)"` for a profile's, which installs beside the others):

```powershell
winget install JRSoftware.InnoSetup
clients\desktop\scripts\bundle-windows.ps1 -Release
clients\desktop\scripts\installer-windows.ps1
```

It installs for the user alone, without an administrator, in
`%LOCALAPPDATA%\Programs\Hatch`, with an entry in the Start menu and one in
Settings › Apps, and registers `hatch:`. Where the WebView2 runtime is missing
(Windows 10 may lack it) it installs that too, with Microsoft's own setup, which
downloads it; without the network Hatch installs all the same. A newer installer
takes the place of the installed version, and asks the app to close if it runs.
An update of the app itself leaves the uninstaller where it is, and the next
start tells Windows the new version. The uninstaller closes the app too and
takes away what the installer and the app registered. What Hatch saved ("What it
keeps") stays, sessions included: sign out first to end those. `/VERYSILENT
/SUPPRESSMSGBOXES` does either without a question.

`test-installer-windows.ps1` checks all this on a computer that has no Hatch,
as CI does.

## Running

| Variable                | Effect                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `HATCH_DESKTOP_PROFILE` | A separate copy of everything (instances, the UI's storage, credentials), named by 1 to 32 of `a-z`, `0-9` and `-`. Use one for development and acceptance. A development run (`cargo run`: a program outside an app bundle, or on Windows with no `hatch.json` beside it) without it uses the profile `dev`, never the released app's data and credentials. |
| `HATCH_DESKTOP_SMOKE=1` | Keeps nothing (a scratch directory, credentials in memory) and exits 0 once the platform UI started and the host answered its `hello` and `instances.list`; 1 after 60 s, or on Windows when the window closes first.                                                                                                                                        |
| `HATCH_DESKTOP_QUIET=1` | On macOS, a development build with a profile starts as Shortcuts starts Hatch: nothing shows until the app is opened, and it ends 2 minutes after its last use. Any other copy ignores it.                                                                                                                                                                   |
| `HATCH_DESKTOP_LOG`     | The log filter (`env_logger` syntax), `info` by default.                                                                                                                                                                                                                                                                                                     |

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
  again. The token of a sign-out is listed as `unrevoked` until the instance
  was asked to revoke it: a start asks for a sign-out that stopped before.
- The platform UI's storage beside it, under `ui/`: one directory per saved
  instance, named by its entry's random id (new each time the instance is
  saved, so an instance added again starts empty), and one for the picker.
  The instance's platform UI package and its trust store are kept the same
  way, under `platform-ui/` and `trust/`. What its Apps save has the same name
  until a sign-out could not clear it: then the entry names new storage for
  them (`apps`), and the next start deletes the old one.
  Removing an instance takes it off the list first, then deletes its directories. A start whose list was read
  whole deletes any directory no entry names; one whose list could not be
  read deletes none, and deletes no credential. The next change to the list
  still writes over one it could not read, so the entries it held are lost
  from then on; it is written marked incomplete, so no later start deletes
  storage either.
- The first start with no `instances.json` lists the instance the Tauri app of
  the same id showed, signed out: its address is read from that app's
  `settings.json` (in the same directory on macOS, in
  `%APPDATA%\app.hatch.desktop` on Windows). Nothing else of that app is read,
  and none of its files are changed.
- Where the window was: `window.json` on Windows; macOS keeps it in the app's
  defaults.
- `host.lock`: one process holds a copy's data at a time. A second one
  started on the same data has it show its window and open the link the start
  was for, and quits; when it gives no answer for 10 seconds, the second one
  says that it runs.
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

macOS ties a Keychain item to the code signature of the build that wrote it.
That of a build signed ad hoc is its own, so a new one asks once to read the
sessions an older one saved. Builds signed by certificates of one team
(`--identity`, and every release) read each other's. An item is replaced rather
than changed, as a changed one stays with the build that wrote it. The window
shows first, and the first engine starts once the Keychain answered.

## What it serves

The picker and device sign-in (client `hatch-desktop`), sign-out, the
session check when the app comes to the front, the instance's theme
(`hatch.theme.get`, `theme.changed`, and read again each time the app comes
to the front), `language.changed`, `clipboard.write`, `instances.choose` and `url.open`. Signed
in, it runs the instance's platform UI package (`docs/platform-ui-host.md`,
"The instance's package"): it fetches the package and the instance's trust
material in the background, checks it (signature, identity, host contract,
and capabilities within the built-in copy's grant), caches it per instance
under `platform-ui/` with NSH's trust store under `trust/`, and runs it from
the next start; until then, and whenever one fails, the built-in copy. A
revocation of the package that runs restarts the engine on the built-in copy
at once. NSH 0.11.0 reports an engine that failed to start only in its
development build, so a package that does not call `hello` within 20 seconds
counts as not started: its digest is refused and the built-in copy starts. A
cached file damaged on disk is not a refusal: it is deleted and downloaded
again.

Every engine runs under the built-in copy's grant, narrowed for its role:
each names only the host calls its role is answered, the picker reaches
no host and shows no web view, and a signed-in engine reaches only its
instance's host, scheme and port (one `network.http` rule, no
WebSocket). One thing is added rather than narrowed: a signed-in engine may
read (`fs.read`) every local drive, because NSH opens a file the user pastes
or drops only within the grant. A package's own `fs.read` and `fs.write` are
cleared before it runs, so NSH opens nothing but those files
(`docs/platform-ui-host.md`, "The grant it runs under"). A loopback instance is reached directly, never through a
system proxy; others through the proxy the system names, trusting the
system's certificate roots.

A signed-in engine opens Apps (`apps.open`, `apps.attach`,
`apps.close`): a `native` App in an NSH engine of its own, its package
verified in the instance's trust store and cached under `apps/packages/`,
its storage and NSH's caches under
`apps/data/<instance>/accounts/<account>/`; a `web` App in a `WKWebView`
whose store nothing keeps (on Windows a WebView2 with an InPrivate profile of
its own), signed in with a handoff of its own, whose `alert`, `confirm`, `prompt` and file inputs show on the window. Up to 12
run at once: one more ends the one shown least recently, once it started.
Signing out ends them and moves what they saved aside before the session is
revoked, then deletes it; a launch deletes what a stopped sign-out left.
Windows without the WebView2 runtime opens no `web` App, and says where to get
it; the app looks for it as it starts.

It runs the Desk's `native` widgets too (`apps.open` with a `widget:<id>`
surface, `widgets.*`): each placement in an NSH engine of its own with a
smaller heap (32 MB, an App has 96 MB) and its own storage under `.widgets/`
beside the Apps'. Up to 12 run at once, counted apart from the Apps; one more
is refused, and none is ended to make room. They run while the Desk shows.

It shows the pages only the web has (an App's management, some of the
settings) inside the app, signed in (`apps.open` with `surface: "page"`):
in a web view like a web App's, which the instance's other pages, its Apps
and its endpoints never take over; a frame in it never shows an App either.
`crates/core/src/pages.rs` holds the rule, with the cases of
`packages/hatch-platform-ui/page-vectors.json`.

It opens `hatch:` links (`link.open`): those a web App's page
follows, and those the system hands the app. A link for another instance the
device is signed in to asks before it switches; one for an instance without
a session says so. Windows hands a link to a new process, which passes it to
the copy that runs with the same data and ends; a second start without a link
only brings that window to the front. macOS hands links to the app that runs;
a second process started anyway (`open -n`, a copy of the bundle) does as on
Windows. It reaches the copy with its data through a message port named after
that directory (`platform/macos_links.rs`), so of two profiles of one bundle
it is the right one.

Downloads (`url.open` with `download`, and what a web App's page
starts) are written under `downloads/` in the app's data, which each launch
empties, and copied to the user's Downloads folder once whole: numbered beside
a file of the same name, never over it, and marked as coming from the
network. The app only creates files in that folder, and neither lists it nor
links into it, which macOS would ask the user about. A failure shows on the
window, once that is in view. On Windows a link answered with nothing (204) shows as one too: WebView2 does not tell it from a 404.

The signed-in instance's new notifications show in the system's while
the app runs ("Notifications on the desktop" in `docs/platform-ui-host.md`).
On macOS only an app bundle can show them: `cargo run` follows none. On Windows
each start registers the app for them under `HKEY_CURRENT_USER\Software\Classes`
(`AppUserModelId\<id>` and a `CLSID` the system starts it by); a copy whose
profile only `HATCH_DESKTOP_PROFILE` names is not started by a press.

The macOS menu shows the instance's sections (`⌘1` Desk, `⌘2` Agent, `⌘3` All
Apps, `⌘4` Notifications, `⌘,` Settings) and what is about the page on screen:
New Chat (`⌘N`, the Agent section; it creates nothing), Back (`⌘[`), Open in
Browser (`⇧⌘O`) and Toggle Sidebar (`⌃⌘S`). It switches instance, signs out and opens the instance on the web; without a signed-in
instance those are disabled. Closing the window (`⌘W`) hides it and the app
goes on: `⌘0` or the Dock shows it again. On Windows the same commands but the
sidebar's are in the window's own menu (its icon, or Alt+Space) with `Ctrl+1`
to `Ctrl+4`, `Ctrl+,`, `Ctrl+N`, `Alt+Left` and `Ctrl+Shift+O`, and closing the
window quits.

On macOS an App with the `fullscreen` capability can fill the window and the
screen ("Full screen" in `docs/app-native-runtime.md`). When it may and what
follows what is in `crates/core/src/apps/fullscreen.rs`, for every platform;
`app/src/platform/macos_fullscreen.rs` puts the App's view over the platform
UI's, asks the system for the change and shows the note. Esc has to work while an
App hangs and before its views, so the app object is a class of ours that
sees every event first (`HatchApplication`). Its test runs the window below
the desktop picture and the app never active, so nothing shows on the screen;
the system's space, the green button and VoiceOver are looked at by hand.

On macOS 14 and later a build signed with a certificate offers the Apps'
actions to Shortcuts and Siri ("Shortcuts and Siri" above).

On macOS the instance's Apps have their items in the menu bar, with the window
open or closed ("The menu bar" in `docs/platform-ui-host.md`;
`crates/core/src/menu_bar.rs`, `crates/core/src/host/menu_bar.rs`,
`app/src/platform/macos_menu_bar.rs`). Each is an `NSStatusItem` of the host's
own: NSH's `Tray` is one per process and comes with the application menu,
global shortcuts and quitting, so no App is granted it. An action of an App
that does not run gets an engine without a window for at most 25 seconds, two
at a time. While an item shows the app asks the system not to slow it down
(App Nap). What the user hid is in `menu-bar.json` in the app's data; where
each item is, the system keeps in the preferences of the bundle id
(`NSStatusItem …`). Up to macOS 26 it forgets that when an item is taken out:
hidden, signed out, or left to the App's own application, an item comes back at
the place of a new one. An item that goes counts as hidden by the user only if
Command was held or just let go, as for dragging it out: macOS 26 takes all of
an app's items out when "Allow in Menu Bar" is turned off for it in System
Settings, and Hatch has those ask to show again whenever the user goes to
another app. `HATCH_DESKTOP_SMOKE` shows none.

On macOS an App with the `media` capability plays sound and video ("On macOS"
in `docs/media.md`). Whose queue plays, what ends it and how its files are
asked for is in `crates/core/src/media/`, for every platform;
`app/src/platform/macos_media.rs` plays on `AVPlayer`, which asks the core for
each byte, and `macos_media/controls.rs` shows Now Playing. Its tests play
silent files with a real, muted player; the system's controls are looked at by
hand. `HATCH_DESKTOP_SMOKE` plays nothing.

"Open Hatch at login", off by default, is `SMAppService.mainApp`
(`app/src/platform/macos_login.rs`), which System Settings lists under Login
Items by the bundle id. Nothing but that switch changes it, and only an app
bundle that runs with its own data from where it was put offers it.

On macOS an App with the `device-http` capability can answer other devices on
the network (`docs/device-http.md`; `crates/core/src/apps/device_http.rs`).
`hyper` reads the requests. What decides who gets in is
`device_http/check.rs`, which has no socket and runs the shared cases;
`crates/core/src/apps/sessions/serving.rs` ties a server to the App's session,
grant and consent, and starts the Apps in `device_http/restarts.rs` again with
Hatch. The core asks the shell for the networks
(`Runner::networks`): without them, as on Windows, no App is offered a server.
The question is a sheet of ours (`app/src/platform/macos_serving.rs`) whose
buttons work once it had the focus for a second. Tests listen on 127.0.0.1
only, never on the network of the machine they run on.

Not yet: the other capabilities of `hatch.native.*`.

The title bar has the colour of the theme's `background` and goes dark or light
with it, whatever the system is set to: the user's theme, or that of the App
that fills the window (`theme.shown`, `crates/core/src/host/themes.rs`); so does a web App's
`prefers-color-scheme`. Windows 10 cannot colour it, only darken it. A web App's
widget on the Desk is NSH's own web view, which sets the scheme of its InPrivate
profile only: WebView2 158 and 159 ignore that, so there the widget follows the
system.

## The application of one App

On macOS one App of an instance can run as an application of its own: its
name, icon and Dock tile, its own process, data, sign-in and notifications,
and that App in the whole window. Windows builds the same code but runs no
such application.

Its bundle holds no copy of Hatch. Its program is the launcher
(`macos/launcher`), which finds the installed Hatch, loads
`Contents/Frameworks/libhatch_desktop_shell.dylib` from it and calls
`hatch_desktop_main_1`. Hatch.app starts the same way, from its own bundle.
So the process is the application's for the system (its bundle id, Keychain
access, notification settings), an update of Hatch reaches it at its next
start, and its own files, and with them its signature, never change.
`hatch_desktop_main_1` stays for good: applications made earlier call it. A
start that needs more takes a new symbol beside it.

The launcher looks for Hatch where Hatch said it is at its last start (its
path in `app-path`, then the bookmark in `app-bookmark`, which follows a move,
both in Hatch's data), then asks LaunchServices for its bundle id. It takes
only an app that has that id and the library, and never one in the Trash. When
there is none, or it cannot be loaded (another processor, a library without
the symbol), it says what to do, in English or Chinese; nothing else of it
shows. A run nobody watches (`HATCH_DESKTOP_SMOKE` and the like) only prints.

An application that runs while Hatch is updated goes on with the version it
started with until it quits, and its next start loads the new one. The update
neither waits for it nor ends it: `nsh-updater` swaps the bundle's `Contents`
by a rename, so the library the application has mapped stays as it is.

`Info.plist` names the App: `HatchOwner` (the bundle id of the Hatch it was
made by), `HatchOrigin`, `HatchAppId`, `HatchAppSlug` and `HatchAppName`. The
bundle id is `<owner>.app.<20 hex digits>`, from the SHA-256 of the origin and
the App's id (`crates/core/src/standalone.rs`), so one App has one id however
often its application is made, and no two share data. A bundle whose id does
not fit what it names does not start, and neither does one with an id this app
does not know. Everything under "What it keeps" uses that id: the data
directory, the Keychain service, `host.lock` and the window's place.

Hatch makes one from the App's details in the platform UI
(`crates/core/src/applications.rs`, `app/src/platform/macos_applications.rs`,
`macos_icon.rs`):

- It writes the bundle from nothing: `Info.plist`, an icon file drawn from the
  App's icon or its monogram, and the bytes of the launcher Hatch itself runs.
  Then it signs the whole bundle ad hoc, never with the hardened runtime,
  which would refuse Hatch's library, with the system's `codesign`, which
  needs no developer tools, and moves it to `~/Applications` in one rename. No
  file is copied with its attributes, so a quarantined Hatch makes
  applications that are not.
- macOS knows an ad hoc signed application by the digest of its contents:
  Keychain access and the permission to notify hold for that digest. So the
  bundle has no date and no version of Hatch in it, and making it again
  changes nothing unless the App's name or icon did, it is damaged, its
  launcher is for another processor than Hatch's, or `FORM` was raised.
- Nothing lists the applications. One is found by its bundle id and
  `HatchOwner`, in `~/Applications` and where LaunchServices knows it, so the
  user may rename or move it. Hatch replaces and deletes only what passes that
  check, and follows no link.
- It is put together in a hidden directory beside its place
  (`.hatch-making-*`), locked while Hatch works in it. One that a Hatch which
  ended left behind is cleared the next time one is made, and an application
  that was aside in it goes back to its place.
- Only the application itself can read its Keychain items, so nobody else can
  revoke its session. Before Hatch replaces or removes it, it has it quit and
  starts its program with `HATCH_DESKTOP_END_SESSION=1`: no window, no question
  of the system's; it revokes the session, deletes the token and any an
  unfinished sign-in left, and exits. Hatch starts no program with a quarantine mark so: that one was
  downloaded, whatever its bundle id says. What its App saved on the
  Mac stays for the next sign-in, unless the application is removed: then
  Hatch deletes its data, WebKit storage, caches and preferences too.
- An application put in the Trash by hand is no longer there for Hatch. Its
  session and data stay, as those of any app do, and are used again if it is
  made again; the session can be ended in the web's account settings.

What differs from Hatch itself (`docs/platform-ui-host.md`, "The application
of one App"):

- It is signed in to the App's instance alone, with a session of its own,
  and always runs the built-in platform UI.
- It opens no other App, page or widget. A link to anything else, and Show in
  Hatch in its File menu, open Hatch. A link names an App by its slug, which
  is the one the App has now once the UI opened it, and the one in the bundle
  before that.
- Its App runs until it quits. In Hatch one ends after the user's background
  minutes off screen.
- It shows the notifications this App sends, and no others.
- While it runs signed in it draws its App's menu bar item, and Hatch does
  not: it holds a lock on `menu-bar.lock` in its data, and tells Hatch by a
  distributed notification when it takes it or lets it go. Show in Menu Bar in
  its own menu hides the item, for Hatch too as long as it runs. It never opens
  at login.
- It registers no link scheme, shows no announcements and updates nothing:
  Hatch does.

## Announcements

The app asks the central server (`docs/central-server-protocol.md`) for
announcements while its window is in view, checks their signature, and shows
them in the picker and above a signed-in instance's sections
(`announcements`), on macOS and Windows. Three variables name
the server when the app is built:

| Variable                    | Value                                                                                                                                                                                          |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HATCH_CENTRAL_SERVER_URL`  | Its URL, the same one as for the updates, which also need their own key. Empty, the default: the app asks nobody and lists no `announcements`. `http:` to this computer only in a debug build. |
| `HATCH_CENTRAL_SERVER_KEYS` | The public keys its answers may be signed with, in base64, separated by spaces. Without one the app has no announcements. Never the updates' key.                                              |
| `HATCH_RELEASE_CHANNEL`     | `stable` (the default) or `beta`, which the server is told with the app's and the system's version.                                                                                            |

The last answer is kept in `announcements.json` in the app's data, which
signing out and removing an instance leave alone. A smoke run asks nobody.

## Updates

The app updates itself from the central server, with `nsh-updater`.
Both come with the build: `HATCH_CENTRAL_SERVER_URL` (an origin, `https:`
or loopback) and `HATCH_UPDATE_PUBLIC_KEY`, together or not at all. Without
them, which is the default, the app asks no server and its menu names no
updates. On Windows an update replaces everything in the app's directory but
the uninstaller's files (`unins000.exe`), so none installs while anything else
is in there (where the app was unpacked into Downloads, say): the app looks
before it downloads one and again right before it replaces the files, and
names what is in the way.

It asks for `<server>/v1/updates/desktop/latest.json` and its signature
`latest.json.sig` 10 seconds after the launch, then once a day, and when the
user chooses "Check for Updates…" in the Hatch menu (on Windows the window's
own). The request is the same
for everyone (`User-Agent: Hatch`): it names no version, user or instance.
An answer must be signed with the key and name a newer
version; the archive must have the size and SHA-256 the manifest gives. A
manifest's address is not redirected; an archive's may be, to `https:`.

1. The app says that a version is available, with the manifest's notes.
   "Later" puts that version off for a day; the menu offers it at any time.
   A dialog that comes by itself waits until the window is in view and no
   other dialog of the host shows, and Return does not agree to it. A link
   for another instance that comes while it shows is asked about after it.
2. After "Download and Install" it downloads in the background (a patch from
   the running version if the manifest has one that fits, else the whole
   archive), unpacks it beside the app and, on macOS, checks its code signature.
3. It asks again before it restarts. "When I Quit" installs the update as
   the app quits. An update that fails there leaves the app as it was, and
   the next start says why. That holds for a quit of the app: when Windows
   shuts down or the user signs out nothing is installed, since the system may
   end the app halfway, and the version is offered again.

An app that cannot be replaced where it is (on a disk image, or run by macOS
from a read-only copy because it was never moved after its download) says so
after "Download and Install" and asks to be moved to the Applications folder.
Before that yes it reads and writes nothing beside itself: macOS asks the user
about some folders (Documents, Downloads, the desktop), and that question must
not come out of the blue. Only a launch after a run that unpacked an update and
did not install it looks there, in the background, to delete it. After an
update from or to a build signed ad hoc macOS asks once more for the saved
sessions; between two releases it does not.

To release, pack the archives that the release's run made
([docs/desktop-release.md](../../docs/desktop-release.md#publishing-an-update))
with the secret key; publish the directory it prints at
`<server>/v1/updates/desktop/`, the manifest and its signature last:

```bash
HATCH_CENTRAL_SERVER_URL=https://central.example.com \
HATCH_UPDATE_PUBLIC_KEY="$(cat hatch-updates.pub)" \
  clients/desktop/scripts/package-update-macos.sh --key hatch-updates.secret \
  --mac Hatch-1.1.0-macos-aarch64.tar.gz --mac Hatch-1.1.0-macos-x86_64.tar.gz \
  --previous Hatch-1.0.0-macos-aarch64.tar.gz --notes notes.txt
```

Without `--mac`, for acceptance, the script makes an archive for each macOS
architecture itself, signed ad hoc (on Apple silicon the Intel one needs
`rustup target add x86_64-apple-darwin` and Rosetta). Either way it lets each
packed app check its address and key (`HATCH_DESKTOP_CHECK_UPDATES=1`,
which opens no window): an app released with a mistyped one could never be
updated. It checks the announcements' keys
too, and says so when there are none. With `--rotate`, compare the new
public key yourself, since nothing here has the other half.

One manifest names both systems. Build the Windows app of the same version
first, with the same variables, and give its archive to the script:
`--with Hatch-<version>-windows-x86_64.zip`. Each archive's predecessor takes a
`--previous` of its own. A manifest without the Windows archive offers Windows
nothing.

```powershell
clients\desktop\scripts\bundle-windows.ps1 -Release
```

The key pair is made once, before the first release
(`nsh keygen hatch-updates`), and kept: an app takes only updates signed with
the key it was built with. To replace the pair, build one release with the
new public key and sign it with the old secret one (`--rotate`); from the
next release on use the new pair alone. An app that skipped that release
takes no later one, so leave it time.
