# Hatch for iOS

The native iOS client: a UIKit host that runs the platform UI
(`packages/hatch-platform-ui`) on NSH and answers its `hatch.host.*` calls
(`docs/platform-ui-host.md`). It replaces the Expo app in `mobile/`, which
keeps working until this client covers everything it does.

Release builds use the Expo app's bundle id `app.hatch.mobile` (the shared
APNs credentials are issued for it), so they install over the Expo app;
sessions are not carried over, and the user signs in once after updating.
Debug builds are `app.hatch.mobile.next.dev` ("Hatch Dev"), with Keychain
items of their own, so a development or acceptance build never replaces the
Expo app on a Simulator or device.

| Path               | What it is                                                                                                                                                 |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HatchShellCore/`  | The host logic without UIKit or NSH: saved instances, the native sign-in, which calls each engine may make, the grant it runs under. `swift test` runs it. |
| `App/`             | The app target: scenes, the engine that runs the platform UI, the Keychain, open source notices.                                                           |
| `project.yml`      | The Xcode project, generated with xcodegen (`Hatch.xcodeproj` is not committed).                                                                           |
| `scripts/build.sh` | Fetches the NSH SDK, builds the built-in platform UI, generates the project and builds for the Simulator.                                                  |

The App runtime it will embed (`HatchAppCore`, `HatchAppRuntime`) still
lives in `mobile/native/ios` and is referenced from there.

## Building

Needs Xcode 27 (the NSH SDK's Swift interface needs Swift 6.4), xcodegen,
Node and the repository's dependencies (`pnpm install`).

```bash
clients/ios/scripts/build.sh prepare
```

writes the built-in platform UI into `build/PlatformUI` (built with the
NSH release the app links, `mobile/native/nsh-sdk.json`, so its bytecode
matches the engine) and generates `Hatch.xcodeproj`. Open it in Xcode, or
run `clients/ios/scripts/build.sh` to build for the Simulator
(`HATCH_IOS_SIMULATOR` names one). Run `prepare` again after changing the
platform UI.

Signing stays development or ad hoc: set `HATCH_IOS_TEAM` before
`prepare`, or pick a team in Xcode, to run on a device. Simulator builds
are signed to run locally; an unsigned app has no Keychain and cannot keep
a session.

Debug builds take plain `http://` for an instance on this Mac's loopback
(`http://127.0.0.1:3000`), which the Simulator reaches; Release builds take
`https://` only.

## Tests

```bash
cd clients/ios/HatchShellCore && swift test
```

after `scripts/build.sh prepare`: one test checks the narrowed grants
against the built-in UI's grant, which `prepare` builds.

CI runs these and the Simulator build on macOS (`ios-client` in
`.github/workflows/ci.yml`).
