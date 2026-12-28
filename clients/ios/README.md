# Hatch for iOS

The native iOS client: a UIKit host that runs the platform UI
(`packages/hatch-platform-ui`) on NSH and answers its `hatch.host.*` calls
(`docs/platform-ui-host.md`). It replaced the Expo app, whose last
version is 0.1.7.

Release builds use the Expo app's bundle id `app.hatch.mobile` (the shared
APNs credentials are issued for it), so they install over the Expo app;
sessions are not carried over, and the user signs in once after updating.
On its first launch a Release build takes over the addresses of the
instances the Expo app knew, each signed out, then signs the Expo app's sessions out on
their instances and deletes that app's Keychain items, retrying at later
launches while an instance does not answer.
Debug builds are `app.hatch.mobile.next.dev` ("Hatch Dev"), with Keychain
items of their own, so a development or acceptance build never replaces the
Expo app on a Simulator or device.

| Path                     | What it is                                                                                                                                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `HatchShellCore/`        | The host logic without UIKit or NSH: saved instances, the native sign-in, which calls each engine may make, the grant it runs under, each instance's package and trust store, App sessions and the `web` App's page rules. `swift test` runs it. |
| `App/`                   | The app target: scenes, the engine that runs the platform UI, the App engines and web views, the Keychain, open source notices.                                                                                                                  |
| `Widgets/`               | The widget extension: Home and Lock Screen widgets and Live Activities of `native` Apps (`docs/glance.md`, "The iOS client"). SwiftUI only.                                                                                                      |
| `NotificationService/`   | The Notification Service Extension that decrypts pushes.                                                                                                                                                                                         |
| `project.yml`            | The Xcode project, generated with xcodegen (`Hatch.xcodeproj` is not committed).                                                                                                                                                                 |
| `scripts/build.sh`       | Fetches the NSH SDK, builds the built-in platform UI, generates the project and builds for the Simulator.                                                                                                                                        |
| `scripts/prepare-app.ts` | Makes `prepare` build an app of its own for one App instead, from the folder `hatch app standalone` wrote (`docs/standalone-ios.md`).                                                                                                            |
| `.eas/`, `eas.json`, …   | The TestFlight build on EAS (`docs/mobile-release.md`): its workflow, the Expo project it belongs to (`app.json`) and where it is submitted.                                                                                                     |

What it shares with the Android client (`HatchAppCore`, `HatchGlance`, the
NSH SDK in `HatchAppRuntime`) is in [`clients/phone-core`](../phone-core).

## Building

Needs Xcode 27 (the NSH SDK's Swift interface needs Swift 6.4), xcodegen,
Node and the repository's dependencies (`pnpm install`).

```bash
clients/ios/scripts/build.sh prepare
```

writes the built-in platform UI into `build/PlatformUI` (built with the
NSH release the app links, `clients/phone-core/nsh-sdk.json`, so its bytecode
matches the engine) and generates `Hatch.xcodeproj`. Open it in Xcode, or
run `clients/ios/scripts/build.sh` to build for the Simulator
(`HATCH_IOS_SIMULATOR` names one). Run `prepare` again after changing the
platform UI.

Signing stays development or ad hoc: set `HATCH_IOS_TEAM` before
`prepare`, or pick a team in Xcode, to run on a device. A profile is needed
for each of the three bundle ids: the app's, and it with
`.NotificationService` and `.Widgets` added. Simulator builds
are signed to run locally; an unsigned app has no Keychain and cannot keep
a session.

Debug builds take plain `http://` for an instance on this Mac's loopback
(`http://127.0.0.1:3000`), which the Simulator reaches; Release builds take
`https://` only, and only Debug's `App/Info.plist` (preprocessed per
configuration) carries App Transport Security's local networking
exception.

## The app of one App

Built from a folder with `hatch-app.json` (`docs/standalone-ios.md`), the same
code is the app of one App. `HatchHost.standalone` is nil in Hatch itself; what
differs is in files of its own:

- `StandaloneApp.swift` (HatchShellCore) reads `hatch-app.json` from the bundle.
- `StandaloneHost.swift` (HatchShellCore): which calls and capabilities its
  engines get, and which links are the App's, as `standalone.rs` of the desktop.
- `StandaloneShell.swift` (App): the quick actions, and handing a link to Hatch
  or the web.

It saves its instance before anyone signs in and removes any other, runs the
built-in platform UI only, and ends no App for its time in the background.

## Announcements

The app asks the central server (`docs/central-server-protocol.md`) for
announcements while it is in the foreground, checks their signature, and
shows them in the picker and above a signed-in instance's sections. Three
build settings in `project.yml` name it:

| Setting                     | Value                                                                           |
| --------------------------- | ------------------------------------------------------------------------------- |
| `HATCH_CENTRAL_SERVER_URL`  | Its URL. Empty, as committed: the app asks nobody and lists no `announcements`. |
| `HATCH_CENTRAL_SERVER_KEYS` | The public keys its answers may be signed with, in base64, separated by spaces. |
| `HATCH_RELEASE_CHANNEL`     | `stable` or `beta`, which the server is told with the app's and iOS's version.  |

The last answer is kept in `Application Support/Announcements/record.json`,
which signing out and removing an instance leave alone.

## The instance's package

A signed-in engine runs the platform UI its instance serves once it passed
every check (`docs/platform-ui-host.md`, "The instance's package"), and the
built-in copy otherwise; the picker and sign-in always run the built-in
copy. A start never waits on the network: it runs the cached package if it
still opens against the last trust material applied, and checks the
instance in the background. A newer package runs from the next start; a
revocation restarts the engine at once on the built-in copy, before any
download, and a package the instance re-signed runs from the start after.

| On the device                                     | What it holds                                                                                                       |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `Library/Caches/PlatformUI/<key>/`                | The verified packages by SHA-256, `current.json` (the description of the one a start runs) and `refused.json`.      |
| `Application Support/Instances/<key>/trust/`      | The instance's NSH trust store (`nsh-trust.json`), the roots it was last given (`roots.json`) and the list applied. |
| `Application Support/PlatformUI/instance-<key>/`  | The platform UI's storage for the instance, shared by both copies.                                                  |
| `Library/Caches/PlatformUIEngine/instance-<key>/` | NSH's caches for the instance's engine.                                                                             |

NSH's Swift API records a package's build when it opens it, so a
downloaded package is first opened in a throwaway copy of the trust store
and accepted only once every check passed; the running package is checked
for revocations in a copy without the builds accepted since, so a newer
build waiting for the next start does not stop it. A package that fails a
check, or does not call `hello` (an error first, a major the host does not
serve, or nothing within 20 seconds), runs no more and is not downloaded
again until the instance serves another or the host changes
(`refused.json`, keyed on a digest of the built-in copy, its grant and the
`LC_UUID` of the host's own code, so any new build of the app tries again).
A package larger than 64 MiB is refused before it downloads. Only NSH's
verdict refuses a package: a file the store could not read stays cached and
is tried again, and a running package that can no longer be checked stops
(counts as revoked) without being refused. `<key>` is
the SHA-256 of the instance's origin. Removing an instance first waits for
its refresh under way, then deletes all four. Me → This app → Interface version tells the copies apart: the
built-in copy shows `1.0.0`, the instance's package its signed version
(`0.1.0+hostapi.<minor>.<commit>`).

## Apps

The signed-in platform UI opens Apps with `apps.open` and shows them in its
`HatchAppSurface` views (`docs/platform-ui-host.md`, "App sessions").
`AppSessions` keeps them: one session per App, ended at the limit, after
the background minutes off screen, on sign-out and when the engine stops.

- A `native` App runs in an NSH engine of its own. Its package is
  downloaded to `Caches/Apps/<key>/packages` and opened in the instance's
  one trust store, after the instance's roots and revocations are applied;
  what it saves lives under `Instances/<key>/accounts/<account>` and NSH's
  caches under `Caches/Apps/<key>/engine/<account>`. A sign-out moves
  both aside in a rename each and deletes them in the background after
  it; a launch deletes what is left.
- A `web` App runs in a web view with a store nothing keeps. It signs in
  with a handoff of its own (`AuthService.CreateHandoff`) posted into that
  view, then loads `/app/<slug>/embed/`. `WebSurface` keeps the page there:
  it cannot go to another page of the instance (frames inside it may load
  the instance's pages, as in the Mobile app), other sites open in the
  browser, and the sign-in page ends the session. Its dialogs show only
  while it is on screen.
- A page of the instance that only the web has runs in a view of the same
  kind, signed in the same way, and may move between the pages the platform
  UI has no screen for (`InstancePages`;
  `docs/platform-ui-host.md`, "Pages of the instance"). The photo picker's
  camera is why `Info.plist` names camera and microphone uses; the page
  itself gets neither.

## Widgets, push and links

- **Desk widgets.** Each `native` widget the Desk shows runs in an NSH
  engine of its own, up to 12 at once, apart from the App sessions and
  never ended by the background minutes. Each placement keeps its own
  storage (`Instances/<key>/accounts/<account>/widget-storage/<app>/<placement>`),
  as the host contract says. The host is not told when a placement or
  its App goes, so that storage stays, as an App's own does, until the
  instance is removed. A widget engine's JS heap is 32 MB, a third of an
  App's. The platform UI shows a `web` App's widgets itself; the host
  refuses only an `apps.open` for a `web` App's widget surface
  (`unsupported_runtime`).
- **App widgets and Live Activities.** A `native` App that holds `widget` or
  `live-activity` shows them outside the app (`docs/glance.md`, "The iOS
  client"). The `Widgets` extension reads what the app shares through the
  same Keychain group as push; a build signed without that group offers
  neither. iOS launches the app without a scene for a button's tap, so
  `HatchHost`, not a scene, owns the instances and sessions. An open App runs
  its taps itself (`GlanceTaps`), any other gets an engine with no window
  (`HeadlessApps`).
- **Actions in Siri and Shortcuts** (`docs/app-actions.md`, "The iOS client").
  `AppActionIntents` has the intents and Siri's phrases, `AppActionCenter` the
  lists they offer and the runs, which take their turn among the taps
  (`GlanceTaps`). `Localization/*/AppShortcuts.strings` holds the phrases, whose
  keys are the ones in the source. After a new build the Shortcuts app shows
  changed intents only once it was closed and opened again.
- **Background tasks.** A `native` App that holds `background-task` runs its
  due tasks when iOS gives the app a background refresh
  (`docs/background-tasks.md`): `BackgroundTaskCenter` picks them, an open App
  runs its own, any other gets an engine with no window (`HeadlessApps`).
  iOS starts no refresh on a Simulator; a Debug build launched there with
  `HATCH_RUN_BACKGROUND_TASKS=1` runs what is due whenever it goes to the
  background. Not yet seen on an iPhone.
- **Sound and video.** A `native` App that holds `media` has the app play its
  queue (`docs/media.md`): `HatchHost` owns the one player (`AppMedia`), so
  what plays outlives the App's engine, and ends with the session, the grant
  or when the user closes the App. Not yet seen on an iPhone: a Simulator
  plays on in the background even without the `audio` mode, so it cannot
  show that the mode works.
- **Consent of the device's user.** `ConsentQuestions` asks before an App
  uses a sensitive capability (`docs/app-native-runtime.md`, "Device
  consent"), and `NativeStanding` ends what the instance or the user takes
  back. `HatchHost.sensitive` names the capabilities the app offers that need
  one: `device-http`, `health` where the device has health data, and `alarm` on
  iOS 26 and later.
- **Files, links, the clipboard and sharing** (`docs/app-native-runtime.md`).
  Every native App has them, without a capability. `AppDevice` answers the
  calls and moves the files; `NativeDevice` shows the system's pickers and
  share sheet; what is saved goes through `Downloads`.
- **Health data** (`docs/health.md`, "iOS"). `HealthCalls` answers an App that
  has a window; `SystemHealth` is HealthKit. The App ID needs HealthKit. The
  app of one App has its entitlement only where that App declares `health`
  (`HATCH_HEALTH` in `project.yml`).
- **An App's HTTP server** (`docs/device-http.md`, "On iOS"). `DeviceHttpHost`
  says which App may have one and `DeviceHttpServer` listens, with
  Network.framework. `CLLHTTP` holds the released C files of llhttp, which
  reads the requests; its README says where they came from and how to check
  an upgrade. Not yet seen on an iPhone.
- **Alarms** (`docs/alarms.md`, "iOS"). `AlarmHost` keeps what the Apps set
  and says when it ends; `SystemAlarms` hands it to AlarmKit, which rings.
- **Push.** Push uses APNs and the Mobile app's encrypted payloads: the
  app keeps this device's push record (its key id and key) in its own
  Keychain items and the keys the extension decrypts with in the shared
  group (`app.hatch.mobile.shared`, `app.hatch.mobile.next.dev.shared` in a
  Debug build). Turning push off, signing out, a session the instance
  ended and removing an instance drop the key before the registration,
  so a push that still arrives shows nothing; a session that ends stops
  the instance's push work under way instead of waiting for it. A
  turn-off the instance did
  not confirm leaves push on, with no key, and is asked again at the
  next launch. Reply actions and forms are signed with the key and sent
  from the app, and a tapped push switches to its instance without
  asking only when the extension signed it with the key.
- **Links.** `hatch:` links (`hatch-next-dev:` in a Debug build), a web
  App's `hatch:` links and a verified push's link open on the instance
  they name, by `parseHatchLink`'s grammar: the shared vectors in
  `packages/hatch-platform-api/deep-link-vectors.json` test both. A link
  for another instance than the one shown asks first; one for an
  instance this app holds no session for opens nothing.
- **Folds and two panes.** On a display that folds (iPhone Duo), the
  app reports where across the platform UI it folds (
  `window.changed`): `FoldProbe`, a view laid out as the engine's, reads
  UIKit's division reserved regions (iOS 27.1), active or not, after
  layout, after the scene's geometry changes and on each hinge update,
  and sends only a change. The platform UI then puts its columns, and an
  App opened beside the sections, on either side of the fold.

## Tests

```bash
cd clients/ios/HatchShellCore && swift test
```

after `scripts/build.sh prepare`: one test checks the narrowed grants
against the built-in UI's grant, which `prepare` builds.

```bash
HATCH_IOS_SIMULATOR=<name or UDID> clients/ios/scripts/build.sh test
```

runs the tests that need the app itself (`AppTests`), inside it, on a
Simulator. They install the app on it, over what is there, so
`HATCH_IOS_SIMULATOR` has to name one; only CI picks an iPhone with the newest
iOS the selected Xcode can use. One checks that an App package that
needs every optional runtime part NSH records (`plot`, `editor`, …) runs: an
engine built without one would refuse every App that uses it. Another checks
that two engines on one storage directory lose none of each other's entries.

The script prints each test as it starts and ends, with how long it ran and
each failed assertion's file and line; `build/test.log` keeps the whole output.
A test that hangs is ended after ten minutes, unless the whole app stands
still: the limit is kept inside it. CI ends the step after 30. Before the web
view tests it prints how long the Simulator's Screen Time service took to
answer: minutes on a Simulator that never ran before
(`AppTests/ScreenTimeService.swift` says why they wait for it).

Another runs the platform UI's `NavStack` on the real
`UINavigationController`, with pages that change in the first milliseconds:
NSH's headless tests have no UIKit, where a slide that starts before the
first page is shown never ends. `prepare` builds what it runs
(`packages/hatch-platform-ui/app/dev/early-pages.tsx`), so after a change to
`sdk-internal/ui` run that first. A third holds that a page has its place
from its first layout (`app/dev/first-frame.tsx`): UIKit gives a page its
insets late, and one that waits for them starts under the status bar. A fourth
holds that a screen reader reaches what is in a page's named containers
(`app/dev/a11y-tree.tsx`): on iOS a view with a name stands for all of its
content unless its role says that it is a group.

CI runs them all, and the Release Simulator build, on macOS
(`.github/workflows/ios-client.yml`), for changes to the client, the phone
runtime it links and the platform UI it ships. `scripts/build.sh build`
builds again without preparing; `HATCH_IOS_CONFIGURATION=Release` builds
Release.
