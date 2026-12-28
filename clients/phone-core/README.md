# What the phone clients share (iOS and Android)

The parts of Hatch's phone runtime that `clients/ios` and `clients/android`
have in common: the core that decides what an App may do and when it runs,
the glance interpreters, the NSH release both link, and the cases and fixture
Apps their tests run. The engines and views themselves are the clients'.

| Path                        | What                                                                                                                                                                                                       |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nsh-sdk.json`              | The NSH embedding SDK: release URL and SHA-256 per platform (NSH 0.11.0).                                                                                                                                  |
| `scripts/fetch-nsh-sdk.mjs` | Downloads and checks the SDK into `ios/vendor` and `android/vendor`, and the `nsh` CLI of that release (macOS arm64 or Linux x86_64) into `cli/` (all gitignored). The clients' `scripts/build.sh` run it. |
| `ios/HatchAppCore`          | Swift package, Foundation only: the host bridge, the platform client, the run rules.                                                                                                                       |
| `ios/HatchAppRuntime`       | Swift package: the NSH SDK (`NativeShell`), and how an engine registers a native capability's components.                                                                                                  |
| `ios/HatchGlance`           | Swift package: the glance interpreter (`docs/glance.md`).                                                                                                                                                  |
| `android/core`              | Kotlin (JVM): the same core, and the glance model.                                                                                                                                                         |
| `android/glance`            | Android library: the glance interpreter.                                                                                                                                                                   |
| `fixtures/grant-probe`      | An App that declares every capability and reports what it reached, run by the engine tests of both clients.                                                                                                |
| `fixtures/storage-probe`    | An App whose engines share one storage directory, run by both.                                                                                                                                             |
| `fixtures/task-probe`       | An App that runs a background task while it is open, run by both.                                                                                                                                          |
| `fixtures/parts-probe`      | An App that uses every optional runtime part, run by both.                                                                                                                                                 |
| `fixtures/*` (the others)   | Cases as JSON, which the core of every shell that has the feature runs in its own language.                                                                                                                |

## What every engine gets

- Its App's package from `GetAppPackage` (the session's bearer), checked for
  size and SHA-256, verified by a trust store per instance with the roots and
  revocation list of `GetAppRuntimeTrust`. The store refuses older builds.
  The live build is cached; a cached package the store refuses (its release
  key was revoked since, say) is deleted and the live package is downloaded
  and opened at once, once. Only a package just downloaded that is refused
  fails the open.
- Packages built with an older NSH release run on the newer runtime, their
  bytecode included while its version is unchanged. A package built for a
  newer runtime than the app's is refused as `incompatible_package`
  (`AppOpenFailure.refused` in both clients).
- A 96 MB heap (32 MB for a widget's engine) and exactly the grant
  `{ "host": [...] }` of `HostCalls`: the platform's host calls, the widget
  calls for a widget's engine, those for files, links, the clipboard and sharing
  for the App's own session, and the calls of each native capability the App
  holds. The grant is always set: without one NSH lets a package do whatever
  it declares (the engine tests show both).
- `host.params`: `platform`, `route`, `packageBuild` (the package header's
  build; NSH's `appInfo().build` is the bundle's compiled-in 1) and `theme`, the
  theme the App's first frame draws in, when the app has read one.
- A bridge that checks every argument and builds every request from the App's
  own scope: `/api/app/<its id>/rpc/...` and `/data/...`, data calls with the
  live deployment in `x-hatch-data-deployment`.

## Run rules (as the web Desk)

One engine per App. Leaving an App's page hides it; the engine keeps
running. At the limit (3 running Apps on a phone, 6 on a tablet) the App shown
least recently stops. A hidden App, or every App while the whole app is in the
background, stops after the user's background minutes
(`GetDeskPreferences`). A stopped App reopens at its last route; one whose
page stayed open starts again when the app returns.

## Tests

- CI (`mobile-native` job): `swift test` in `ios/HatchAppCore` and
  `ios/HatchGlance`, and
  `./gradlew :hatch-app-core:test :hatch-app-glance:testDebugUnitTest` in
  `android`.
- On real engines: the clients' own tests (`clients/ios/scripts/build.sh test`,
  `clients/android/scripts/test-device.sh`). They build and sign the fixture
  Apps with the `nsh` of the release `nsh-sdk.json` pins.
