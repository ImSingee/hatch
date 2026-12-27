# One App as an iPhone app of its own

An App can be built as an iPhone app of its own: its own name, icon and bundle
id, for one App on one instance. It is the iOS client (`clients/ios`) with
another identity, not another client. The App itself still comes from the
instance, so deploying a new version of it needs no new build.

`docs/standalone-android.md` is the same for Android.

You build it, with your own Apple account, and hand it out by TestFlight or ad
hoc. The platform holds no signing certificate and signs for nobody.

## What it is like

- It opens the App at once, in the whole screen: no Desk, no list, no other App.
  Signed out it shows the sign-in to its instance, and no other.
- Its icon has two quick actions (touch and hold it): **Reload** opens the App
  again in its newest version, and **Settings** has its notifications, what you
  allowed it on this phone, the language, the App in the browser, versions,
  licences and signing out. Every screen that is not the App itself has a button
  to Settings too.
- A link to this App opens here, with the scheme below; anything else of the
  instance opens in Hatch, or on the web when the phone has no Hatch. So does
  another App that this one opens.
- After the App was renamed its links open here still, without a new build. Only
  a notification's link with the new slug may go to Hatch, when it is pressed
  before this app has read the App from the instance again.
- The App keeps running in the background for as long as iOS lets it. One that
  is archived or deleted while it runs stays open until the app starts again.
- Files the App has the user pick, save or share work as in Hatch, and its
  [background tasks](background-tasks.md) run here too. With Hatch on the same
  phone both apps run them, each once the App was opened in it.
- What the App plays is to go on off screen, with its title in the lock
  screen's controls, as in Hatch ([Sound and video](media.md)). No iPhone has
  shown it yet. Only an App that declares `media` when `hatch-app.json` is
  written gets the `audio` background mode. One that declares it later needs
  the file and the app made again; until then its sound stops off screen.
- [Alarms](alarms.md) the App sets here ring by this app's name. The App needs
  your consent here, and iOS asks for this app too: what you allowed Hatch does
  not count, and each of the two rings what was set in it.
- [Health data](health.md) works the same way: the App needs your consent here,
  and iOS asks for this app too.
- The App can [answer other devices](device-http.md#on-ios) here too, while it
  is on screen. It asks for your consent here, and has a key and a port of its
  own: a link shared from Hatch does not open this app's server, nor the other
  way round. You take the consent back in Settings.
- [Actions](app-actions.md#the-ios-client) of the App are in the Shortcuts app
  under this app's name, and Siri takes "Log water in Todo". Hatch on the same
  phone offers them too, under its own.
- A build for another App under the same bundle id takes the place of the one
  before. What that one's App left on the phone does nothing any more: its
  background tasks, the taps on its widgets and the shortcuts with its actions do not run, and its alarms and
  what you allowed it go when the new app starts.
- To sign in, the browser asks to approve "Hatch Mobile", not this app's name.
- It always runs the platform UI it was built with, not the instance's newer one.

## Make the folder

```sh
hatch app standalone todo --ios-bundle-id com.example.todo --out todo-ios \
  --icon todo-1024.png
```

It writes `hatch-app.json` and `icon.png` and changes nothing on the platform:

```json
{
  "version": 1,
  "app": {
    "origin": "https://hatch.example.com",
    "id": "4f1c",
    "slug": "todo",
    "name": "Todo"
  },
  "name": "Todo",
  "icon": "icon.png",
  "native": ["media"],
  "ios": { "bundleId": "com.example.todo" }
}
```

`app` names the App on its instance; `name` is the name on the Home Screen;
`native` lists the native capabilities the App declares now: the app has the
HealthKit entitlement only with `health` among them. With `--android-app-id` as
well the folder also has the Android app's id. The folder holds no secret, so it
can be kept in a repository. Everything else follows from the bundle id:

| What                    | From `com.example.todo`                |
| ----------------------- | -------------------------------------- |
| Notification extension  | `com.example.todo.NotificationService` |
| Widgets                 | `com.example.todo.Widgets`             |
| Shared Keychain group   | `com.example.todo.shared`              |
| URL scheme              | `com.example.todo`                     |
| All of it, Debug builds | the same with `com.example.todo.dev`   |

- The bundle id is yours to choose, once: another one is another app to iOS.
  Ids under `app.hatch` are refused.
- Give an icon of 1024 px. The platform keeps App icons up to 256 px, so without
  `--icon` the app's looks soft. Transparent parts become white.
- The address must be `https://`. `http://` is taken on this computer
  (`localhost`, `127.0.0.1`, `[::1]`) for a Debug build in the Simulator, and a
  Release build refuses it.

## Build it

On a Mac with what `clients/ios/README.md` lists, in a checkout of the Hatch
version your instance runs:

```sh
pnpm install --frozen-lockfile
export HATCH_IOS_TEAM=ABCDE12345
HATCH_APP_CONFIG=todo-ios clients/ios/scripts/build.sh prepare
open clients/ios/Hatch.xcodeproj
```

`prepare` checks the folder and writes `Hatch.xcodeproj` with the app's
identity. The scheme keeps the name `Hatch`. Each `prepare` sets a higher build
number (the time, in UTC), as TestFlight wants for each upload. Without
`HATCH_APP_CONFIG` the next `prepare` makes the project of Hatch again.

The account needs an App ID for each of the three bundle ids: the app with Push
Notifications and Time Sensitive Notifications, the notification extension with
Push Notifications, and the widgets. With `health` in `native` the app's also
needs HealthKit. Xcode's automatic signing is expected to create them; this has not
been tried with a real account.

Then archive (Product → Archive) and distribute:

- **TestFlight** needs an app record in App Store Connect. A build ends after 90
  days.
- **Ad hoc** needs each phone's UDID registered, up to 100 iPhones a year.

What was tried is a Debug build in the Simulator. A signed build on a phone and
an upload to TestFlight **were not**.

EAS can run the same `prepare`, with an `app.json`, `eas.json` and workflow of
your own: those in `clients/ios` name Hatch's project, team and bundle id. The
folder must lie where `.easignore` uploads it, which `clients/ios/build` is not.
This path is **untested**.

## Notifications

Apple lets only a key of your team push to your bundle id. Create one (`.p8`) in
the developer account and add it to the instance; TestFlight and ad hoc builds
both use the production environment:

```sh
hatch notification apns-credential add --help
```

"Keys for other iOS apps" in `docs/notifications.md` has the details. The app
registers for its one App only (`app_id`), so it gets that App's notifications
and Live Activities and no others. On an instance too old to limit a device to
one App it leaves notifications off, and once the App was deleted it turns them
off.

A push through Apple's servers to such an app **was not tried**: only what the
app does with one, in the Simulator.

The app asks for permission when the App first runs. With Hatch on the same
phone a notification can show in both; pressing it here shows the App, as the
notification's own page is in Hatch. The icon shows no count. One that was
deleted on the instance stays on the phone, where Hatch takes it back: the app
follows no list of notifications, and pressing it still shows the App.

## When to build again

- The name, icon, bundle id or the instance's address change.
- The instance or the App needs a newer iOS client than the one built in.
- The App declares `media` or `health` and did not when `hatch-app.json` was
  written: write the file again too.

A new version of the App needs no build.

## How the build reads it

`clients/ios/scripts/prepare-app.ts` writes `clients/ios/build/app/`: an XcodeGen
spec that includes `project.yml` and overrides what names the app, its
`Info.plist` (without the background mode the App does not use), the icon set
and the checked `hatch-app.json`, which the app has in its bundle.

`packages/hatch-platform-api/standalone-app.ts` holds the file's rules for the
CLI and the build, and `StandaloneApp.swift` those of the app;
`standalone-app-vectors.json` holds the cases both run.
