# One App as an Android app of its own

An App can be built as an Android app of its own: its own name, icon and
application id, for one App on one instance. It is the Android client
(`clients/android`) with another identity, not another client. The App itself
still comes from the instance, so deploying a new version of it needs no new
build. `docs/standalone-ios.md` is the same for the iPhone.

**This app shows no notifications the App sends.** Hatch has no push on Android,
so neither has this app, and its Settings has no switch for them. It shows the
App's widgets, and its Live Activities as ongoing notifications, which it reads
from the instance every 30 seconds while it is in front and at best every 15
minutes when it is not.

You build it and sign it with a key of your own, and hand out the APK. The
platform holds no signing key and signs for nobody.

## What it is like

- It opens the App at once, in the whole screen: no Desk, no list, no other App.
  Signed out it shows the sign-in to its instance, and no other.
- Its icon has the App's first two [actions](app-actions.md#the-android-client),
  if it has any, and two shortcuts (touch and hold it), from its first start on:
  **Reload** opens the App again in its newest version, and **Settings** has what
  the user allowed the App, the language, the App in the browser, versions,
  licences and signing out. Every screen that is not the App itself has a button
  to Settings too.
- A link to this App opens here, with the scheme below; anything else of the
  instance opens in Hatch, or on the web when the phone has no Hatch. So does
  another App that this one opens. An `https` link opens in the browser.
- After the App's slug changed, links with the new one open here without a new
  build, once this app has read the App from the instance again. Links with the
  old one then go to Hatch, as another App may have it. The app's own widgets,
  Live Activities and alarms open here in any case.
- The App keeps running in the background until Android stops the app; then it
  starts anew.
- With one widget the App offers, a placed "App widget" shows it without asking.
- Files the App has the user pick, save or share work as in Hatch.
- [Sound and video](media.md) play on behind other apps and with the phone locked,
  under this app's icon. This app and Hatch each have a player of their own.
- [Alarms](alarms.md) the App sets ring under this app's name and icon. The user
  allows them here, apart from Hatch.
- The App can [answer other devices](device-http.md#on-android) here too. It
  asks for the user's consent here, and has a key and a port of its own: a link
  shared from Hatch does not open this app's server, nor the other way round.
  The user takes the consent back in Settings.
- Its [background tasks](background-tasks.md) run here too, apart from those in
  Hatch: with both on a phone, each runs them.
- To sign in, the browser asks to approve "Hatch Mobile", not this app's name.
- It always runs the platform UI it was built with, not the instance's newer one.
- To Android it is another app than Hatch: with both on a phone each has its own
  sign-in, data and permissions, and a Live Activity shows in both.

## Make the folder

```sh
hatch app standalone todo --android-app-id com.example.todo --out todo-app \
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
  "native": ["alarm"],
  "android": { "applicationId": "com.example.todo" }
}
```

`native` lists the native capabilities the App declares now. The app can do what
Hatch can on Android, but for two of them. Only with `health` among them has it
Android's permissions for [health data](health.md), and only with `device-http`
what a [server](device-http.md#on-android) needs. Where the App declares one of
them later, write the folder and build the app again.

With `--ios-bundle-id` as well, one folder serves both builds. The two ids may be
the same, but not every bundle id can be an application id: that one has at least
two parts of lower-case letters and digits, each starting with a letter, and no
hyphen. The id is also the scheme of the app's links.

- The id is yours to choose, once: another one is another app to Android. Ids
  under `app.hatch` are refused. A Debug build adds `.dev`.
- Give each App an id of its own. A build for another App under an id that is in
  use replaces the app on the phone: what the first App left there no longer runs,
  rings or shows (background tasks, alarms, widgets, Live Activities), and the
  user's permissions for it go. A widget on the home screen asks to be chosen anew.
- An icon of 512 px is enough. The platform keeps App icons up to 256 px, which
  is slightly soft on the sharpest screens.
- The address must be `https://`. `http://` is taken on this computer
  (`localhost`, `127.0.0.1`, `[::1]`) for a Debug build, and a Release build
  refuses it.

## The signing key

Create it once, outside any repository (`keytool` asks for the password):

```sh
keytool -genkeypair -keystore ~/todo-release.p12 -storetype PKCS12 \
  -alias todo -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Todo"
```

**Back up the file and its password before the first APK goes out.** Android
installs an update only when the same key signed it. With the key lost no phone
takes another update: every user has to sign out, uninstall the app and install
the new one, and loses what the App kept on the phone and the placed widgets.
What the App keeps on the instance stays. Anyone who holds the key can sign an
update the phones take.

## Build it

On a machine with what "Building" in `clients/android/README.md` lists (macOS or
Linux), in a checkout of the Hatch version your instance runs:

```sh
pnpm install --frozen-lockfile
export HATCH_ANDROID_KEYSTORE="$HOME/todo-release.p12" HATCH_ANDROID_KEY_ALIAS=todo
read -rs HATCH_ANDROID_KEYSTORE_PASSWORD && export HATCH_ANDROID_KEYSTORE_PASSWORD
HATCH_APP_CONFIG=todo-app HATCH_ANDROID_VARIANT=release \
  clients/android/scripts/build.sh
```

The APK is `clients/android/app/build/outputs/apk/release/app-release.apk`. The
build prints its application id and the SHA-256 of the certificate it was signed
with. The key comes from the environment here because on a machine that also
builds Hatch, `~/.gradle/gradle.properties` names Hatch's: a keystore named in
the environment takes nothing from that file.

Each build has a higher version code than the one before (the minutes since
1970), so it updates it. Without `HATCH_APP_CONFIG` the next build is Hatch's
again. For a Debug build leave out `HATCH_ANDROID_VARIANT` and the key.

## Hand it out

Send the APK file any way you like. The phone asks once to allow installs from
the app that opened it. **There is no automatic update**: a new version is a new
APK, sent again. Installing it keeps the sign-in and the data.

### Google's registration of developers

Google is closing direct installs step by step. In 2027 it wants every app on a
certified Android phone (8.0 and later) to be registered, application id and
signing certificate, by a verified developer; parts of it are in force in Brazil,
Indonesia, Singapore and Thailand since 2026-09-30. An app that is not registered
can then be neither installed nor updated, except

- with a developer account for limited distribution: free, up to 50 phones, no
  identity document;
- on a phone whose owner turned on the advanced flow for unverified apps, once,
  with a day's wait;
- by `adb`, or from an organization's own store on phones it manages.

Register the id and SHA-256 the build prints. Hatch does not do it for you, and
its own APK has the same need. A new key after a lost one has to be registered
too, which Google may refuse for an id that has one; then only another id is
left. This was read on 2026-12-25 and may have changed:
[overview](https://developer.android.com/developer-verification),
[guides](https://developer.android.com/developer-verification/guides),
[questions](https://developer.android.com/developer-verification/guides/faq),
[limited distribution](https://developer.android.com/developer-verification/guides/limited-distribution).

## When to build again

- The name, icon, application id or the instance's address change.
- The instance or the App needs a newer Android client than the one built in.

A new version of the App needs no build.

## How the build reads it

`clients/android/scripts/prepare-app.ts` writes `clients/android/build/app/`: the
id and version code (`build.json`), the icon and name as resources, and the
checked `hatch-app.json`, which the app has in its assets. `app/build.gradle`
takes them from there when the folder exists.

`packages/hatch-platform-api/standalone-app.ts` holds the file's rules for the
CLI and the build, and `StandaloneApp.kt` those of the app;
`standalone-app-vectors.json` holds the cases both run.
