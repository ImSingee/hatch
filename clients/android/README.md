# Hatch for Android

The native Android client: a Kotlin host that runs the platform UI
(`packages/hatch-platform-ui`) on NSH and answers its `hatch.host.*` calls
(`docs/platform-ui-host.md`). It replaces the Expo app in `mobile/`, which
keeps working until this client covers everything it does. It has no push
notifications yet: the push channel (Firebase Cloud Messaging needs Google
Play services) is still undecided, so `hello` lists no `push` capability.
A channel plugs in as a `PushProvider` (`shell-core/.../Push.kt`) that
`Shell` returns from `ShellServices.push`; the host then lists, grants and
serves push on its own.

It opens `hatch:` links (`hatch-next-dev:` in a Debug build, so it never
takes the Expo app's), for example
`adb shell am start -a android.intent.action.VIEW -d 'hatch-next-dev://agent'`.

Release builds use the Expo app's application id `app.hatch.mobile`; sessions
are not carried over, and the user signs in once after updating. Android
installs an update only when it is signed with the same key as the installed
app: Release is signed with the keystore `HATCH_ANDROID_KEYSTORE` names
(`HATCH_ANDROID_KEYSTORE_PASSWORD`, `HATCH_ANDROID_KEY_ALIAS`,
`HATCH_ANDROID_KEY_PASSWORD`), else with this machine's debug key, which
does not replace an Expo build signed with another key. It also needs a
version code no lower than the installed app's: 1 by default (as the locally
built Expo app), or `HATCH_ANDROID_VERSION_CODE`.
Debug builds are `app.hatch.mobile.next.dev` ("Hatch Dev"), with data of
their own, so a development or acceptance build never replaces the Expo app
on an emulator or device.

| Path                     | What it is                                                                                                                                                                                                                        |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shell-core/`            | The host logic without Android or NSH (plain JVM): saved instances, the native sign-in, which calls each engine may make and the grant it runs under, the origins the UI writes, the instance's platform UI package. Unit tested. |
| `app/`                   | The app: the screen, the engine that runs the platform UI, the Android Keystore, the local network permission, open source notices; engine tests in `src/androidTest`.                                                            |
| `scripts/build.sh`       | Fetches the NSH SDK, builds the built-in platform UI and the notices into `build/assets`, and builds the APK.                                                                                                                     |
| `scripts/test-device.sh` | Builds the engine tests' signed fixtures and runs the tests on the connected device or emulator.                                                                                                                                  |

The App runtime it will embed (`hatch-app-core`, then the runtime and
glance renderer) still lives in `mobile/native/android` and is referenced
from there.

## Building

Needs a JDK (17 or newer), the Android SDK with platform 37 (`ANDROID_HOME`,
or `sdk.dir` in `local.properties`), Node and the repository's dependencies
(`pnpm install`).

```bash
clients/android/scripts/build.sh prepare
```

writes the built-in platform UI into `build/assets/platform-ui` (built with
the NSH release the app links, `mobile/native/nsh-sdk.json`, so its bytecode
matches the engine) and NSH's notice into `build/assets/notices`. The
build adds the notice of every library the APK bundles: it lists the
modules of the Release runtime classpath with the license their POM names,
and fails on a license it does not know, so a new dependency never ships
without one (all are Apache-2.0 today, whose text NSH's notice carries).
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
the fold. A UI from before contract 1.7 gets no fold.

The web view keeps a web App on its own pages: other pages of the instance
are blocked and other sites open in the browser. A web App cannot choose or
download files yet.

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

No answer is read whole without a limit: the host's own calls (sign-in,
session, theme, the package's description) and the platform calls of the
App runtime stop at 1 MiB, an App's package at the size of a 64 MiB
package's stream, and an App's own RPC and data answers at 32 MiB.

## Before Release replaces the Expo app

Release installs over the Expo app only once these are settled; until
then the two stay apart (Debug is `app.hatch.mobile.next.dev`):

- Push: no channel yet (see above).
- The signing key. The Expo app's Android Release was built locally with
  the keystore Expo's prebuild generates, React Native's public debug key
  (SHA-256 `FA:C6:17:45:DC:09:03:78:6F:B9:ED:E6:2A:96:2B:39:9F:73:48:F0:BB:6F:89:9B:83:32:66:75:91:03:3B:9C`),
  which anyone can sign with. Android installs an update over it only
  with the same key: a Release signed with a key of its own needs the
  Expo app uninstalled first, which deletes its sessions on the device
  without revoking them (sign out in the Expo app first). Which way the
  Release goes is not decided yet.
- The Expo app's sessions: Release does not read or revoke them yet (the
  iOS client does, `ExpoSessions`); this depends on the key above.
- Camera capture, and choosing or downloading files in a web App.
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
- a device from another maker than Google, whose WebView may be older.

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
NSH records (`plot`, `editor`, …), and an instance's trust store on NSH
itself records builds, probes and revocations as the host relies on.

CI builds the Debug and Release APKs and runs the unit tests on Linux
(`.github/workflows/android-client.yml`), for changes to the client, the
phone runtime it links and the platform UI it ships.
