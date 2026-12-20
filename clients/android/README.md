# Hatch for Android

The native Android client: a Kotlin host that runs the platform UI
(`packages/hatch-platform-ui`) on NSH and answers its `hatch.host.*` calls
(`docs/platform-ui-host.md`). It replaces the Expo app in `mobile/`, which
keeps working until this client covers everything it does. It has no push
notifications yet: the push channel (Firebase Cloud Messaging needs Google
Play services) is still undecided, so `hello` lists no `push` capability.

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

| Path                     | What it is                                                                                                                                                                                    |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shell-core/`            | The host logic without Android or NSH (plain JVM): saved instances, the native sign-in, which calls each engine may make and the grant it runs under, the origins the UI writes. Unit tested. |
| `app/`                   | The app: the screen, the engine that runs the platform UI, the Android Keystore, the local network permission, open source notices; engine tests in `src/androidTest`.                        |
| `scripts/build.sh`       | Fetches the NSH SDK, builds the built-in platform UI and the notices into `build/assets`, and builds the APK.                                                                                 |
| `scripts/test-device.sh` | Builds the engine tests' signed fixtures and runs the tests on the connected device or emulator.                                                                                              |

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
matches the engine) and the notices into `build/assets/notices`. Open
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
| `files/platform-ui/instance-<key>/`, `.../picker` | The platform UI's storage for an instance, and the picker's.                              |
| `cache/platform-ui-engine/instance-<key>/`        | NSH's caches for the instance's engine.                                                   |

`<key>` is the SHA-256 of the instance's origin. Removing an instance
deletes its sessions, its Keystore key and both of its directories. A list
the app cannot read (another version's, or a read error) is renamed to
`files/instances/instances.unreadable-<time>.json` before the app saves a new
one, never written over. The app's data is left out of cloud backups and
device transfers: a session is bound to this device's Keystore.

The shell keeps a sign-in going while the screen is rebuilt (the system may
destroy it while the browser is open) and checks the current instance's
session each time the app comes to the foreground.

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
declares, and the engine runs a package that needs every optional runtime
part NSH records (`plot`, `editor`, …).

CI builds the Debug and Release APKs and runs the unit tests on Linux
(`.github/workflows/android-client.yml`), for changes to the client, the
phone runtime it links and the platform UI it ships.
