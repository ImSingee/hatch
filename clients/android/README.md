# Hatch for Android

The native Android client: a Kotlin host that runs the platform UI
(`packages/hatch-platform-ui`) on NSH and answers its `hatch.host.*` calls
(`docs/platform-ui-host.md`). It replaced the Expo app, whose last
version is 0.1.7. It has no push
notifications yet: the push channel (Firebase Cloud Messaging needs Google
Play services) is still undecided, so `hello` lists no `push` capability.
A channel plugs in as a `PushProvider` (`shell-core/.../Push.kt`) that
`Shell` returns from `ShellServices.push`; the host then lists, grants and
serves push on its own.

It opens `hatch:` links (`hatch-next-dev:` in a Debug build, so it never
takes the Expo app's), for example
`adb shell am start -a android.intent.action.VIEW -d 'hatch-next-dev://agent'`.

Release builds are `app.hatch.mobile.next`, signed with a key of their own
("Signing a Release" below). They install beside the Expo app
(`app.hatch.mobile`) rather than over it: Android updates an app only with
the key that signed it, and the Expo app's Android Release was signed with
React Native's public debug key, which anyone can sign with, so this app
does not take that key. Sessions are not carried over: the user signs in
once in this app, then signs out in the Expo app before uninstalling it.
Uninstalling the Expo app deletes its session tokens on the device without
revoking them, and this app does not revoke them for it (as the iOS client
does, `ExpoSessions`): it cannot read another app's data. While both are
installed, Android asks which one opens a `hatch:` link. A Release's
version code follows from its version (1.2.3 is 1002003), so each release
updates the one before; set `HATCH_ANDROID_VERSION_CODE` to a higher number
for another build of the same version.
Debug builds are `app.hatch.mobile.next.dev` ("Hatch Dev"), with data of
their own, signed with this machine's debug key, so a development or
acceptance build never replaces the Release app on an emulator or device.

| Path                     | What it is                                                                                                                                                                                                                        |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shell-core/`            | The host logic without Android or NSH (plain JVM): saved instances, the native sign-in, which calls each engine may make and the grant it runs under, the origins the UI writes, the instance's platform UI package. Unit tested. |
| `app/`                   | The app: the screen, the engine that runs the platform UI, the Android Keystore, the local network permission, open source notices; engine tests in `src/androidTest`.                                                            |
| `scripts/build.sh`       | Fetches the NSH SDK, builds the built-in platform UI and the notices into `build/assets`, and builds the APK.                                                                                                                     |
| `scripts/test-device.sh` | Builds the engine tests' signed fixtures and runs the tests on the connected device or emulator.                                                                                                                                  |

The App runtime it will embed (`hatch-app-core`, then the runtime and
glance renderer) still lives in `clients/phone-core/android` and is referenced
from there.

## Building

Needs a JDK (17 or newer), the Android SDK with platform 37 (`ANDROID_HOME`,
or `sdk.dir` in `local.properties`), Node and the repository's dependencies
(`pnpm install`).

```bash
clients/android/scripts/build.sh prepare
```

writes the built-in platform UI into `build/assets/platform-ui` (built with
the NSH release the app links, `clients/phone-core/nsh-sdk.json`, so its bytecode
matches the engine) and NSH's notice into `build/assets/notices`. The
build adds the notice of every library the APK bundles: it lists the
modules of the Release runtime classpath with the license their POM names,
and fails on a license it does not know, so a new dependency never ships
without one (all but Glance's Protocol Buffers are Apache-2.0, whose text
NSH's notice carries). The notice of a library under another license
(`ownNotice` in `app/build.gradle`) or of code copied into a library, such as
Tink's Protocol Buffers, is committed in `app/src/main/assets/notices`.
Open
`clients/android` in Android Studio, or run `clients/android/scripts/build.sh`
to build the debug APK (`HATCH_ANDROID_VARIANT=release` builds Release). Run
`prepare` again after changing the platform UI. The APKs hold the arm64 and
32-bit ARM engines (NSH ships no 32-bit x86 one); an arm64 emulator image
runs them.

Debug builds take plain `http://` for an instance on the device's loopback
(`http://localhost:3000`); Release builds take `https://` only. From an
emulator, forward the instance's port first, so the emulator's loopback
reaches it:

```bash
adb reverse tcp:3000 tcp:3000
```

On Android 17 (API 37) reaching an instance on the local network (a private
or link-local address) needs the nearby devices permission
`ACCESS_LOCAL_NETWORK`: the app asks for it before it opens such an
instance.

## On the device

| Path                                              | What it holds                                                                             |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `files/instances/instances.json`                  | The saved instances, their users and which one is current.                                |
| `files/instances/sessions/<key>.bin`              | An instance's session token, encrypted with an Android Keystore key of its own (AES-GCM). |
| `files/instances/sessions/<key>.retired.bin`      | A session a new sign-in replaced, until the instance revokes it (tried again at launch).  |
| `files/instances/<key>/trust/`                    | The instance's NSH trust store, with the roots of the last trust material applied.        |
| `files/platform-ui-packages/<key>/`               | The instance's platform UI packages: `<sha256>.nshpkg`, `current.json`, `refused.json`.   |
| `files/platform-ui/instance-<key>/`, `.../picker` | The platform UI's storage for an instance, and the picker's.                              |
| `cache/platform-ui-engine/instance-<key>/`        | NSH's caches for the instance's engine.                                                   |
| `files/apps/<key>/packages/<app id>/`             | The instance's App packages, keyed on the App id the platform UI asked for.               |
| `files/apps/<key>/accounts/<user>/`               | What the Apps keep for one signed-in user (`<user>` is the SHA-256 of their id).          |
| `cache/apps-engine/<key>/`                        | NSH's caches for the instance's App engines.                                              |
| `app_webview/`                                    | WebView's data: a `hatch-web-<random>` profile per web App session.                       |

`<key>` is the SHA-256 of the instance's origin. Removing an instance
deletes its sessions, its Keystore key and all of its directories. If a
directory cannot be deleted, the removal fails: the instance stays listed,
signed out, and removing it again finishes the job. A list
the app cannot read (another version's, or a read error) is renamed to
`files/instances/instances.unreadable-<time>.json` before the app saves a new
one, never written over. The app's data is left out of cloud backups and
device transfers: a session is bound to this device's Keystore.

The shell keeps a sign-in going while the screen is rebuilt (the system may
destroy it while the browser is open) and checks the current instance's
session each time the app comes to the foreground.

## Apps

The platform UI opens Apps through the host (`docs/platform-ui-host.md`,
"App sessions"): a `native` App runs on an NSH engine of its own from the
signed package the shell downloads and verifies in the instance's trust
store, a `web` App in a WebView with a profile of its own, signed in with a
handoff. The sessions belong to the screen's engine: they end when it
stops, when the user signs out (which first moves aside what the Apps of
every account kept for that instance on the device and deletes it in the
background; what cannot be moved stays under its account, as "Signing out"
in `docs/platform-ui-host.md` says) and after the user's background minutes
hidden or in the background. Web widgets store into WebView's one default
profile, which the shell keeps to one account: it deletes what is there
before another account's screen starts (or does not start it), and after
a sign-out. A web App session's cookies and storage are cleared when it
ends; WebView keeps the profile itself until the process ends, so it is
deleted at the next launch, once the first screen is up.

On a tablet (a smallest width of 600 dp) the engine runs 6 Apps at a time,
on a phone 3. A foldable opened into a tablet raises the limit at once;
folding it back keeps the Apps that run (the activity keeps its engine
through the change, as it does through a rotation). The engine tells the
platform UI where the display folds (`hatch.host.window.changed`, from
Jetpack WindowManager's `FoldingFeature`s mapped into the engine view's
dp): over a vertical fold the UI keeps its tab bar, puts a section's list
and its open item on either side, and opens an App beside the sections at
the fold.

The web view keeps a web App on its own pages: other pages of the instance
are blocked and other sites open in the browser. (A page of the instance,
which the platform UI opens in a view of the same kind, may move between the
pages only the web has: `docs/platform-ui-host.md`, "Pages of the instance".) A web
App and such a page take files from the system's picker, and save what they
download where the user picks ("Downloads" in the same document).

## Widgets and Live Activities

The Apps' home-screen widgets and Live Activities (`docs/glance.md`,
"Android", says what they do and when they change). There is no push: the
host reads them (`GlanceHost` in `shell-core`, with what it keeps and when
it clears it) and `app` shows them.

| File                     | What it is                                                                               |
| ------------------------ | ---------------------------------------------------------------------------------------- |
| `Glances.kt`             | When they are read: in front, after an App's call or a tap, and every 15 minutes at best |
| `HatchWidget.kt`         | The widget, the screen that chooses what it shows, and opening an App from it            |
| `GlanceNotifications.kt` | A Live Activity as an ongoing notification, which Android 16 and later may promote       |
| `HeadlessApps.kt`        | The work a tapped button starts, and the engine with no window for a tap or a task       |

An App that is open runs its taps in its own engine (`GlanceTaps` in
`shell-core`, which has them take turns).

What the Apps sent is in `files/glances/<instance>/glances.json`. In a Debug
build,
this prints it:

```sh
adb shell "run-as app.hatch.mobile.next.dev sh -c 'cat files/glances/*/glances.json'"
```

## Background tasks

The Apps' tasks that run while they are not open
(`docs/background-tasks.md`, "The Android client").

| File                                | What it is                                                                                            |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `BackgroundTaskHost` (`shell-core`) | What the Apps registered, which task runs next, what a run came to and when it is all cleared         |
| `BackgroundTaskRuns` (`shell-core`) | A run in an engine with no window, and one in the App that is open                                    |
| `BackgroundApps.kt`                 | WorkManager's one periodic work, moved to when a task is due; picks the engine; what holds Hatch back |

## Alarms

The Apps' alarms (`docs/alarms.md`, with what Android allows from version to
version). `AlarmHost` in `shell-core` keeps them and says when they go;
`NativeStanding` there learns that an App may not have them any more.

| File                  | What it is                                                                            |
| --------------------- | ------------------------------------------------------------------------------------- |
| `Alarms.kt`           | Setting them in the system, the ringing notification, what the phone's settings allow |
| `AlarmService.kt`     | Keeps the process while one rings                                                     |
| `AlarmSound.kt`       | The sound and vibration of all that ring                                              |
| `AlarmActivity.kt`    | The ring screen over the lock, and opening an App from its alarm                      |
| `ConsentQuestions.kt` | Asks the phone's user before an App first uses a sensitive capability                 |

In a Debug build, this prints what is kept, and what the system has:

```sh
adb shell "run-as app.hatch.mobile.next.dev sh -c 'cat files/apps/*/accounts/*/alarms.json'"
adb shell dumpsys alarm | grep -A3 ALARM_DUE
```

## App actions

What Apps offer behind the icon (`docs/app-actions.md`, "The Android client").

| File                             | What it is                                                                  |
| -------------------------------- | --------------------------------------------------------------------------- |
| `AppActionLists` (`shell-core`)  | What each instance offers, kept per account; which of it the launcher shows |
| `AppActionCenter` (`shell-core`) | Reads the lists; a run, from its questions to its answer                    |
| `Actions.kt`                     | The shortcuts, theirs and an app of one App's own; a press on one           |
| `ActionActivity.kt`              | The card over the home screen                                               |

A run takes its turn among the taps (`GlanceTaps`). What the launcher has:

```sh
adb shell dumpsys shortcut | grep -A40 'Package: app.hatch.mobile.next.dev'
```

## Health data

What an App with `health` reads and adds in the phone's Health Connect
(`docs/health.md`, "Android"), from Android 14 on. In `shell-core`,
`HealthCalls` says what an App may do and when the user is asked, and
`HealthQuestions` about what.

| File in `app`                    | What it does                                                             |
| -------------------------------- | ------------------------------------------------------------------------ |
| `SystemHealth.kt`                | The calls of Health Connect: reading, daily totals, adding, removing     |
| `HealthRecords.kt`               | Health Connect's record for each type, and the way between the two       |
| `HealthPermission.kt`            | The system's permissions for them, and what is kept of the answers       |
| `HealthText.kt`                  | The names of the types, and the page that says what Hatch does with them |
| `src/health/AndroidManifest.xml` | The permissions: left out of the app of one App that does not declare it |

`HealthTest` runs against the Health Connect of the device. It answers the
system's sheet itself, in English, and clears what this app has there from March
18 to April 2, 2026.

## Sound and video

What the Apps play (`docs/media.md`): one queue for the whole device.

| File                                     | What it is                                                                                     |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `MediaCenter` (`shell-core`)             | The queue, whose it is and what ends it                                                        |
| `MediaCalls`, `MediaFile` (`shell-core`) | An engine's calls; an item's bytes, with the token only where it may go                        |
| `AppMedia.kt`                            | Puts it together for the app; `HatchMediaView`                                                 |
| `ExoMediaDevice.kt`                      | The sound and the picture (Media3 ExoPlayer)                                                   |
| `MediaService.kt`                        | The notification, the lock screen and the headphones, and the service that keeps Hatch playing |

## The Apps' HTTP servers

An App with `device-http` answers other devices on the network
(`docs/device-http.md`, "On Android").

| File                              | What it is                                                                                       |
| --------------------------------- | ------------------------------------------------------------------------------------------------ |
| `DeviceHttpHost` (`shell-core`)   | Which App may have one, by grant and consent, and what ends it                                   |
| `DeviceHttpServer` (`shell-core`) | When it listens, and what the App hears; `DeviceHttpConnection` and `DeviceHttpSockets` below it |
| `DeviceHttp`, `DeviceHttpHead`    | What a request has to be, run against the cases every client shares                              |
| `Servers.kt`                      | The networks the device is in, the system's permission, what keeps it awake                      |
| `ServerService.kt`                | The service and the notification of those that go on off screen                                  |
| `app/src/servers`                 | Their part of the manifest: not in the app of an App that has no server                          |

In a Debug build, on a network that reaches the device:

```sh
adb shell dumpsys activity services ServerService | grep -E 'isForeground|types'
adb logcat -s HatchServers
```

## Files, links, the clipboard and sharing

Every native App has them, without a capability (`docs/app-native-runtime.md`).

| File                       | What it is                                                                   |
| -------------------------- | ---------------------------------------------------------------------------- |
| `AppDevice` (`shell-core`) | An engine's calls: the files the App holds, its uploads, saves and shares    |
| `NativeDevice.kt`          | The system's pickers and share sheet, the browser, the clipboard             |
| `Downloads.kt`             | Asks where a saved file goes, as for what a web App or the platform UI saves |

## Full screen

An App with `fullscreen` fills the screen (`docs/app-native-runtime.md`,
"Full screen"). `FullscreenRule` in the shared core decides when it may
enter; `ShellRoot` holds the App in a `FullscreenLayer` above the platform UI
and gives back to it alone; `FullscreenCalls` answers the App; `AppWindows`
hears a press in the App's own dialogs and menus. `ShellRootTest` covers the
order of back and what counts as a press on a device.

The system's own explanation comes once per install. To see it again:

```sh
adb shell settings delete secure immersive_mode_confirmations
```

## Announcements

The app asks the central server (`docs/central-server-protocol.md`) for
announcements while it is in the foreground, checks their signature, and
shows them in the picker and above a signed-in instance's sections. Three
Gradle properties name it, in `gradle.properties` or with `-P`:

| Property                           | Value                                                                              |
| ---------------------------------- | ---------------------------------------------------------------------------------- |
| `hatch.android.centralServer.url`  | Its URL. Empty, as committed: the app asks nobody and lists no `announcements`.    |
| `hatch.android.centralServer.keys` | The public keys its answers may be signed with, in base64, separated by spaces.    |
| `hatch.android.releaseChannel`     | `stable` or `beta`, which the server is told with the app's and Android's version. |

Tink verifies the signature, since Android itself has Ed25519 only from
API 33. The last answer is kept in `no_backup/announcements.json`, which
signing out and removing an instance leave alone.

## The instance's package

A signed-in engine runs the instance's own platform UI package once it
passed every check (`docs/platform-ui-host.md`, "The instance's package"),
and the built-in copy until then; the picker and the sign-in always run the
built-in copy. A start never waits for the network: it runs the cached
package if it still opens against the last trust material applied. The
engine checks the instance in the background (`PlatformUiPackages` in
`shell-core`): at its start, 5 seconds after a failed check and then at most
a minute apart, and at once when the app returns to the foreground or the
network comes back. A newer package runs from the next start; a revocation
of the one that runs restarts the engine on the built-in copy at once. A
package that does not call `hello` within 20 seconds (or reports an error
first) falls back to the built-in copy and is not downloaded again while
the instance serves it and this build of the app runs. NSH records a
package's build as it opens it, so a download is opened first in a
throwaway copy of the trust store. Packages larger than 64 MiB are not
downloaded: the description's size is checked before the download, and
the download stops reading past that.

No answer is read whole without a limit, a failure's included: the host's
own calls (sign-in, session, theme, the package's description) and the
platform calls of the App runtime stop at 1 MiB, an App's package at the
size of a 64 MiB package's stream, and `GetApp` (it lists every
deployment of the App, which the platform keeps) and an App's own RPC and
data answers at 32 MiB. An App's package larger than 64 MiB does not
open (`incompatible_package`), and that build is not downloaded again
until the App's live build changes; the platform accepts larger builds,
and the iOS app takes them.

## Signing a Release

The Release key is the user's: it is never in the repository, and a
Release build without it fails, naming what is missing. The build reads it
from environment variables or from Gradle properties. An environment variable
goes first, and with `HATCH_ANDROID_KEYSTORE` set nothing is read from the
properties, so another app's key (`docs/standalone-android.md`) is never mixed
with the one kept there. Keep the passwords
in `~/.gradle/gradle.properties` (readable by you alone) or in environment
variables, not on the command line with `-P`, where they stay in the
shell's history and show in `ps`. The keystore's path must be absolute:
`~` is not expanded, and a relative path is read from `clients/android/app`.

| Gradle property                          | Environment variable              | What it is                                        |
| ---------------------------------------- | --------------------------------- | ------------------------------------------------- |
| `hatch.android.release.keystore`         | `HATCH_ANDROID_KEYSTORE`          | The keystore file's path.                         |
| `hatch.android.release.keystorePassword` | `HATCH_ANDROID_KEYSTORE_PASSWORD` | Its password.                                     |
| `hatch.android.release.keyAlias`         | `HATCH_ANDROID_KEY_ALIAS`         | The key's alias in it.                            |
| `hatch.android.release.keyPassword`      | `HATCH_ANDROID_KEY_PASSWORD`      | The key's password; the keystore's when left out. |

A Release build prints its application id and the SHA-256 of the certificate it
was signed with.

Create the key once, outside the repository (`keytool` asks for the
password):

```bash
keytool -genkeypair -keystore ~/hatch-android-release.p12 -storetype PKCS12 -alias hatch-release -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Hatch"
```

then name it in `~/.gradle/gradle.properties`, with your home directory's
full path:

```properties
hatch.android.release.keystore=/Users/you/hatch-android-release.p12
hatch.android.release.keystorePassword=…
hatch.android.release.keyAlias=hatch-release
```

Back the keystore and its password up somewhere safe. Android installs an
update only when it is signed with the same key: with the key lost, the
next Release cannot update the app on any device, and every user has to
uninstall it (losing what it saved on the device) to install the new one.
Anyone who holds the key can sign an update the devices take.

With the key in place, `docs/mobile-release.md` has the commands that build a
released version's APK.

`-Phatch.android.release.unsigned=true` builds an unsigned Release APK
instead (`app-release-unsigned.apk`), which no device installs; CI builds
Release that way, since it holds no key.

## An app of one App

`HATCH_APP_CONFIG=<folder> clients/android/scripts/build.sh` builds this client
as an app of its own for one App, with that App's name, icon and application id,
signed with its deployer's key: `docs/standalone-android.md`. `StandaloneShell`
is what is different in it, and `hatch-app.json` in the assets turns it on.

## Before Release replaces the Expo app

- Push: no channel yet (see above).
- Signing out of the Expo app: users sign out in the Expo app before they
  uninstall it, since this app cannot revoke the Expo app's sessions (see
  above). Tell them so when the Release goes out.
- Camera capture in a web App.
- The real devices below.

The client has run on emulators only (Android 17, arm64: a phone, and a
foldable with its fold in the middle). Still to check on real devices:

- a phone on the oldest supported Android (8.0, API 26) and a 32-bit ARM
  one (`armeabi-v7a`): the engine, WebView and the Keystore;
- a device whose Keystore is in StrongBox, and one restored from another
  device's backup (the app's data is excluded, so it must start signed out);
- a foldable (book style, and a flip phone whose fold runs across) folded
  and unfolded with Apps open, and a tablet;
- an instance on the local network from Android 17 (the nearby devices
  permission) and over a VPN;
- an App's HTTP server from another device on the same Wi-Fi, also while the
  phone sleeps, with a VPN on and with its hotspot on;
- a device from another maker than Google, whose WebView may be older;
- a Release signed with the Release key installed beside the Expo app:
  both open, Android asks which one opens a `hatch:` link, and signing out
  in the Expo app before uninstalling it revokes its session on the instance.

## Tests

```bash
cd clients/android && ./gradlew :shell-core:test
```

after `scripts/build.sh prepare`: one test checks the narrowed grants
against the built-in UI's grant, which `prepare` builds.

```bash
clients/android/scripts/test-device.sh
```

runs the engine tests on the connected device or emulator: the grant the
shell gives the picker and a signed-in engine holds whatever a package
declares, the engine runs a package that needs every optional runtime part
NSH records (`plot`, `editor`, …), an instance's trust store on NSH
itself records builds, probes and revocations as the host relies on, a web
App's open ends at once when the instance's answers lead elsewhere, a
page of the platform UI has its place from its first layout
(`packages/hatch-platform-ui/app/dev/first-frame.tsx`), and a screen reader
finds what is in a page's named containers (`app/dev/a11y-tree.tsx`).

CI builds the Debug and Release APKs and runs the unit tests on Linux
(`.github/workflows/android-client.yml`), for changes to the client, the
phone runtime it links and the platform UI it ships.
