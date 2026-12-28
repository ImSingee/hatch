# Glance layouts: widgets, Live Activities and the menu bar

A native App can show a small layout outside its own window: a home-screen
widget, a Live Activity (the lock screen and the Dynamic Island; on
Android an ongoing notification) and an item in the macOS menu bar
([below](#the-macos-menu-bar)). The App
describes the layout as a **glance document**, a small JSON view tree that
every shell draws with its own interpreter, without running the App. The App
needs the `widget`, `live-activity` or `menu-bar` native capability, declared
in `app.native` and granted on the platform
([native capabilities](app-native-runtime.md)).

| Piece                  | Where                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------- |
| Format and validator   | `packages/hatch-platform-api/glance.ts`                                                                 |
| Shared fixtures        | `clients/phone-core/fixtures/glance/`                                                                   |
| TSX components and API | `@hatch/app/glance` (`sdk-internal/app/src/glance*.ts`), for App backends                               |
| Platform               | `src/server/glance/`, routes under `/api/app/<appId>/glance/`                                           |
| iOS interpreter        | `clients/phone-core/ios/HatchGlance` (SwiftUI; no NSH, no JS)                                           |
| iOS client             | `clients/ios`: the `Widgets` extension, `GlanceCenter`, `HeadlessApps` (below)                          |
| Android interpreter    | `clients/phone-core/android/core` (`dev.hatch.app.core.glance`) and `clients/phone-core/android/glance` |
| Generated assets       | `pnpm glance:generate` (icon paths, built-in theme colors)                                              |

## The document

```json
{
  "v": 1,
  "layouts": {
    "small": {
      "type": "stack",
      "axis": "v",
      "children": [
        { "type": "image", "icon": "droplet", "color": "blue" },
        { "type": "text", "bind": "glasses", "text": "0", "style": "title" },
        { "type": "progress", "bind": "goal" }
      ]
    }
  },
  "data": { "glasses": "5 of 8", "goal": 0.625 },
  "route": "/today"
}
```

- `layouts` holds one tree per **family**. Widgets: `small`, `medium`,
  `large`. Live Activities: `lock` (lock screen and banner, required),
  `compactLeading`, `compactTrailing`, `minimal` (the Dynamic Island) and
  `expanded` (the island held open).
- `data` holds the values nodes bind to (`bind: "<key>"`): strings, numbers,
  booleans or null. An update can send new data and keep the layouts.
- `route` is the App route a tap outside a button opens; without it the tap
  opens the App's home. An App that is already open comes to the front where
  the user left it.

Nodes (`type`; every other field optional unless noted):

| Type       | Fields                                                                                       |
| ---------- | -------------------------------------------------------------------------------------------- |
| `text`     | `text` and/or `bind`, `style`, `weight`, `color`, `lines` (1-4), `align`, `monospacedDigits` |
| `image`    | `icon` (required, one of `GLANCE_ICONS`), `size` (`sm`, `md`, `lg`: 14, 20, 28 pt), `color`  |
| `stack`    | `axis` (required: `h`, `v`, `z`), `children` (required), `spacing`, `align`, `padding`       |
| `spacer`   | `size` (a fixed gap; without it the spacer takes the free space)                             |
| `progress` | `value` (0-1) and/or `bind`, `label`, `color`                                                |
| `gauge`    | `value` and/or `bind`, `min` (0), `max` (1), `label`, `color`                                |
| `button`   | `label` (required), `action` (required, an action id), `icon`, `color`                       |

Vocabularies: `style` `caption`, `footnote`, `body`, `headline`, `title`,
`largeTitle`; `weight` `regular`, `medium`, `semibold`, `bold`; `align`
`start`, `center`, `end`; spaces `none` 0, `xs` 2, `sm` 4, `md` 8, `lg` 12,
`xl` 16 points; colors `foreground`, `muted`, `primary`, `destructive` and
the hues `red`, `orange`, `amber`, `green`, `teal`, `blue`, `violet`,
`pink`. Icons are a fixed subset of `@hatch/ui`'s Tabler outline icons.

Limits (the platform refuses a document beyond them): 64 nodes per layout,
200 in all, depth 8, 200 characters of text, menu item label or data string,
64 of any other label, 32 data keys, a widget document of 16 KiB as JSON, and
a Live Activity push of 4096 bytes (the whole APNs payload, checked before
sending).

### How interpreters draw it

The platform refuses anything it does not know, so an App learns at once
that a field is wrong. Interpreters do the opposite, so a newer platform
never breaks an older shell: they skip node types they do not know, ignore
unknown fields, and use the default for an unknown value.

- **Versions.** A document without `v` is version 1; one whose `v` is newer
  than the interpreter draws nothing. A node it cannot draw (an unknown
  icon, a stack with an unknown axis, a button without label or action) is
  skipped; a button keeps its label when only its icon is unknown.
- **Background.** The format has none: the host (the widget extension, the
  Android widget) draws the surface behind the layout, in the theme's
  background, card or muted color, the surfaces the text colors are
  checked on.
- **Family fallback.** A widget draws its own family, or else the first of
  `small`, `medium`, `large` the document has. A Lock Screen widget has no
  family of its own: the iOS client derives it from the document
  ([Lock Screen widgets](#lock-screen-widgets)). A Live Activity draws `lock`
  on the lock screen and in the banner, `expanded` or else `lock` when the
  island is held open, and the compact and minimal families or nothing.
- **Binding.** `bind` wins when `data` has a non-null value for the key:
  text shows it (integers without a fraction, `true` / `false`), progress
  and gauge read a number. Otherwise `text` or `value` apply. Progress is
  clamped to 0-1; a gauge shows `(value - min) / (max - min)` clamped.
- **Defaults.** Text: `body`, `regular`, `foreground`, 2 lines, `start`.
  Stack: spacing `sm`, no padding, `start` (`center` for `z`). Image: `md`,
  `foreground`. Progress, gauge and button: `primary`.
- **Colors** come from the user's current Hatch theme, or the one they gave
  the App (`docs/app-native-runtime.md`, "Themes in the native hosts"), light
  or dark:
  `foreground` and `muted` are its text colors, `destructive` its error
  text, and `primary` and the hues the first of the ramp's text shades
  (7, then 8 and 9) that reads at 4.5:1 or better on its background, card
  and muted colors (`glanceThemeColors` in `packages/hatch-design-tokens`). The
  interpreters carry the built-in `desk` and `desk-dark` values for a shell
  that has not read the user's theme; such a shell draws the built-in
  surfaces too, since the built-in colors are checked only against them. A
  shell that has read the user's theme passes every color
  `glanceThemeColors` gives for it and draws that theme's surface, so no
  built-in color is drawn on a custom surface. A button is a capsule filled with its
  color (opaque); its label and icon are white or black, whichever reads
  better on it, which is at least 4.5:1 on any color. Where iOS keeps only
  the opacity of what a widget draws (the Tinted and Clear Home Screens), the
  capsule is see-through, so the label still reads. Theme colors are
  opaque: a user theme color that is not (`#FFFFFF00`, say) is ignored and
  the built-in one is drawn, on both platforms.
- **Icons** are drawn from their SVG path data on a 24-point grid as a
  2-point stroke with round caps and joins, scaled to the icon size.

## From the App backend

Glance documents come from the App's backend, never from its frontend: the
platform stores widgets and pushes Live Activities, so the App need not be
running. A backend `.tsx` file renders layouts with the components of
`@hatch/app/glance`, which turn into the format above (an Agent never writes
the JSON). The pragma on the first line selects their JSX runtime instead of
React's:

```tsx
/** @jsxImportSource @hatch/app/glance */
import {
  glance,
  HStack,
  Image,
  Progress,
  Text,
  VStack,
} from '@hatch/app/glance';

const lock = (
  <VStack padding="md">
    <HStack align="center">
      <Image icon="truck" color="primary" />
      <Text style="headline" lines={1}>
        Delivery
      </Text>
    </HStack>
    <Progress bind="progress" label="On its way" />
  </VStack>
);

await glance.widgets.update('orders', { layouts: { small: lock } });
const { activity, delivery } = await glance.liveActivities.start({
  key: 'order-1042',
  layouts: { lock },
  data: { progress: 0.4 },
  alert: { title: 'Order #1042', body: 'Your order is on its way.' },
});
await glance.liveActivities.update({
  key: 'order-1042',
  data: { progress: 0.9 },
});
await glance.liveActivities.end({ key: 'order-1042' });
```

Components: `Text`, `Image`, `Stack` (and `HStack`, `VStack`, `ZStack`),
`Spacer`, `Progress`, `Gauge` and `Button` (its label between the tags), and
for a menu `Menu`, `MenuItem` and `MenuDivider`;
`<>…</>` puts its children into the parent stack. Text between a stack's tags
becomes a `text` node.

The calls go to the signed App runtime endpoints
`/api/app/<id>/glance/widgets/update|remove`,
`/glance/live-activities/start|update|end` and
`/glance/menu-bar/update|remove` (`HATCH_GLANCE_URL`, injected while the live
deployment declares `widget`, `live-activity` or `menu-bar`). Each call
needs the capability in effect: declared by the live deployment and granted
(`hatch app native grant`), checked on every call, so revoking stops the App
at once. Failures are `{ error: { code, message } }` (`GlanceError` in the
SDK): `GLANCE_NOT_GRANTED` (403), `GLANCE_INVALID_REQUEST` and
`GLANCE_INVALID_DOCUMENT` (400, naming every wrong place),
`GLANCE_PUSH_TOO_LARGE` (413, nothing stored),
`GLANCE_ACTIVITY_NOT_FOUND` (404), `GLANCE_ACTIVITY_KEY_IN_USE` and
`GLANCE_ACTIVITY_ENDED` (409).

- A widget id is the App's choice; `update` replaces its document.
- `start` takes a `key` (unique among the App's active activities), the
  layouts (`lock` required), data, route, the required `alert`, and
  optionally `staleAt` and `relevance` (0-100). `update` and `end` name the
  activity by `id` or `key`; each of `layouts` and `data` given replaces the
  current one and is kept when omitted. Only `update` takes `route`
  (`route: null` clears it), `staleAt` and `relevance`; `end` may set
  `dismissAt`.
- Each call that pushes answers with `delivery`: iOS devices addressed,
  pushes APNs accepted and pushes that failed, and `android: "unsupported"`:
  nothing is pushed to Android, whose app reads the activities itself
  ([Android](#android)).
- iOS ends an activity 8 hours after it started; the platform then lists it
  as ended and its key is free again.
- The platform keeps an ended activity for 3 days, then deletes it with its
  update tokens (`src/server/retention.ts`, a sweep every 12 hours, so up to
  half a day later). One that nobody ended counts from the 8 hours after its
  start, or from its last change if that was later. No device shows it by
  then: iOS removes an ended activity within 4 hours, whatever `dismissAt`
  says. From then on its id answers `GLANCE_ACTIVITY_NOT_FOUND` (404) instead
  of `GLANCE_ACTIVITY_ENDED`.

Operators read widgets and activities, and end the latter, with
`hatch app glance widgets|activities|end`
(`AppService/ListAppGlanceWidgets`, `ListAppLiveActivities`,
`EndAppLiveActivity`). Ending needs no grant. Widget layouts are listed (and
will be served to devices) only while the App may use widgets: an archived
App's, or one whose `widget` grant is revoked or no longer declared, are
kept but not listed, and come back with the grant.

## The macOS menu bar

An App has at most one item in the menu bar. It is a glance document with
parts of its own, which its backend stores like a widget's, so it needs no
running App and phones never meet it. The format, its validator
(`validateGlanceMenuBar`) and a shared fixture
(`packages/hatch-platform-api/fixtures/menu-bar.json`) are beside the others:

```tsx
await glance.menuBar.update({
  bar: (
    <HStack>
      <Image icon="droplet" />
      <Text bind="glasses">0</Text>
    </HStack>
  ),
  menu: (
    <Menu>
      <MenuItem disabled>5 of 8 glasses</MenuItem>
      <MenuDivider />
      <MenuItem icon="plus" action="add-glass">
        Add a glass
      </MenuItem>
      <MenuItem checked action="toggle-reminders">
        Remind me
      </MenuItem>
      <MenuItem label="History">
        <MenuItem route="/week">This week</MenuItem>
      </MenuItem>
    </Menu>
  ),
  data: { glasses: '5' },
  route: '/today',
});
await glance.menuBar.remove();
```

- **`layouts.bar`** (required): an `image`, a `text`, or an `h` stack of an
  `image` and then a `text`, with no color, size, style or spacing: the
  menu bar follows the wallpaper behind it, and theme colors are checked
  only against the theme's surfaces. Hosts draw 24 characters.
- **`layouts.menu`**: `{ "type": "menu", "children": [...] }` of `menu-item`
  and `menu-divider`, which only a menu has. A `menu-item` has a `label`
  (required, up to 200 characters, since it may show what a user wrote;
  hosts draw it shorter, with an ellipsis), `icon`, `checked` and
  `disabled`, and one of `action` (an action id), `route` (an App route) and
  `children` (a submenu, one level deep). With none of the three it is a
  line of text. At most 50 rows, dividers and submenus included.
- The document's `route` is what the host's own row that opens the App opens.
  `v`, `data` and the 16 KiB limit are as for a widget.
- The host adds its own rows below the App's: open the App, hide the item,
  and what is wrong when something is. The App cannot change them.

`update` replaces the whole item, and changes nothing when it is equal to the
stored one. What an App author should know of this model:

- Every user of the instance sees the same item.
- An App without a backend has none.
- Data that exists only on the Mac cannot show, and a Mac that is offline
  when Hatch starts shows no items.
- There is no running clock: a time stands still until the next `update`.

`AppService/ListMenuBarItems` lists the items hosts draw: of every App that is
not archived and whose live deployment declares `menu-bar` and holds the
grant, the App granted it first first. An item whose App loses that is kept
and comes back with it. Hosts follow the platform events
(`GET /api/events`) and read the list again after `menu-bar.updated`
(`{ appId }`: an item was stored, changed or removed), `apps.updated` (an App
was archived, restored, deleted or renamed, or a capability granted or
revoked), `app.deployment.activated` and each `resync`.

`hatch app glance menu-bar <app>` prints an App's item.

Hatch for Mac draws them (`docs/platform-ui-host.md`, "The menu bar"): 12 at
most, of the instance it shows, while it runs, with its window open or closed.
A menu item is drawn with at most 64 characters, then an ellipsis.
An App with an application of its own that runs signed in has its item there
instead. Windows shows none.

## Taps

A button's tap runs the App on the device without opening it. The shell
receives `(appId, actionId, source)`, and in the iOS client the instance a
widget's tap came from, where `source` is
`{ "kind": "widget", "widgetId": … }`, `{ "kind": "activity",
"activityId": … }` or, for a row of its menu bar item, `{ "kind":
"menu-bar" }`, and starts a fresh engine for the App with no window:

- `host.params.surface` is `"glance-action"` and `host.params.glanceAction`
  is `{ requestId, actionId, source }`.
- iOS and Android views start their engine only at the first layout with a
  non-zero size, so the shell lays the view out itself (iOS
  `setNeedsLayout()` + `layoutIfNeeded()`, Android `measure` + `layout`).
  `lifecycle()` is not a headless signal (Android reports `active`); the
  params are.
- The App answers with `host.call('hatch.native.<capability>.actionDone',
  { requestId, ok })`, where the capability is `widget` for a widget's tap,
  `live-activity` for an activity's and `menu-bar` for a menu bar item's. The shell grants that one name to
  that engine only, and stops the engine when the App answers, when it
  fails, or after 25 s; calls the App queued before it stopped are refused.
- The App must still hold that capability when it starts: the shell reads
  the App again after loading its package and refuses the tap if the grant
  was revoked, the App was archived or its deployment changed meanwhile.
  When the instance revokes the package's release key, the iOS and Android
  clients end the engine, and one that has not started its App does not.
- **An App that is open.** A shell may send the action to the App's own
  engine instead, as the event `hatch.glance-action` with the value of
  `host.params.glanceAction` as its payload, so only one engine of the App
  changes its data and its screen follows. The App answers with the same
  `actionDone`, which that engine must be granted; there is no other
  answer, and an action without one fails after the same 25 s. The shell
  cannot stop a handler there as it stops an engine of its own, so an action
  reported as failed may still take effect, and one that ran out of time may
  still run when the next comes: the next does not wait for it, or a handler
  that never ends would block every later tap. Before it sends the event the
  shell reads the App's grant again (an open App keeps the one it started
  with), and it takes `actionDone` only for a request it waits for. The iOS and
  Android clients do so for each tap of an App that is open, on screen or off,
  and the desktop host for the menu bar.
- On the phones an open App gets its taps one after the other, each once
  the one before it was answered or ran out of time, on the
  deployment it was opened with, also when a newer one is live. A tap while
  the App opens waits for it. An App the user opens while a tap runs with no
  window waits up to 5 s for that tap, which then ends as failed; the taps
  behind it go to the App. A tap that was sent to the App never runs a second
  time, also when the App closes before it answers. Two kinds of open App
  could not answer, so their taps still get an engine: one opened before it
  was granted the capability, and one whose page is still a `web` frontend.
  Android checks the lock again just before it sends the event, as before an
  App starts.
- In the App, `onGlanceAction(handler)` from `@hatch/app/native` does all of
  this: it runs the handler for the action the engine was started for (and
  returns `true`) or for each event in the App's own engine (and returns
  `false`), and answers for it. In a Desk widget's or a background task's
  engine it does nothing.
- A tap runs App code with the signed-in user's credentials, so no tap runs
  on a locked device: whoever holds the phone would act as its user. A
  [background task](background-tasks.md#the-users-session) does run there,
  once the device was unlocked since it started, because nobody at the phone
  picks when. For a tap, iOS asks to unlock first (the intent's
  `authenticationPolicy` is `.requiresAuthentication`), and so does Android
  12 and later for an activity's notification; Android drops any other tap
  while the device is locked. Android sends the tap it asked to unlock for
  moments before the device counts as unlocked, so the client waits up to
  3 seconds for that.
- Android checks the lock again just before the App starts, because a tap
  that began on an unlocked device can wait for its package while the
  device locks. A tap whose App would start on a locked device fails as
  `device_locked`; a device whose lock state cannot be read counts as
  locked.
- The shell starts the App only through the dispatcher, which runs the
  start unless the tap has ended and holds back an end (a timeout, say) that
  comes while the App starts. A tap that already timed out or was given up
  never runs its App, and no tap ends while its App is starting.
- On iOS the dispatcher runs one engine per App at a time, so a repeated
  tap waits for the one before it, and two engines in all (each has its own
  heap), those of background tasks included. A tap ends its App's own
  background task instead of waiting for it, if the task has an engine of
  its own, and no other task of the App gets one until the tap ended; a task
  that the open App runs goes on beside the tap. A tap waits for
  that task and for its turn within its 25 s; one that times out or is given
  up while it waits, also for another load of its App's package, starts
  nothing and gives its turn back at once. The Android
  client takes turns the same way (`GlanceTaps` in `shell-core`; its background
  tasks do not count among the two), and counts
  the 25 s from when Glance hands the tap over: it does not say when the
  button was tapped. On the devices where it does so in a worker (vivo below
  API 35, see below) that can be late, so an old tap may still run there.
- Ending a tap on Android (it timed out, was given up, or the user signed
  out) also ends its package load's requests, so a stalled download is cut
  off at once, and a request waits to connect only until the tap's 25 s
  are up, so a load never holds a worker past its tap.
- After the App answers, the iOS engine runs on for 0.25 s before it stops,
  so work the App started but did not await can finish; that is no promise,
  and Apps await their writes before they answer.
- In the iOS client a tap's engine has the App's own `Storage`, also in the
  two cases in which it runs beside the open App: NSH gives the engines of
  one process that name the same directory one set of entries, so neither
  loses what the other saves. A
  value that both read, change and write back can still lose one change:
  an App keeps one entry per item instead of a list.
- Signing out of an instance ends the taps on it whose engines are running
  or loading, at once, on both platforms. In the iOS client it also ends
  those still waiting for their turn, and so does any other end of the
  session: a tap never runs with the session that follows. A shell that is signed in to one
  instance at a time (the Expo app) ends them on a switch too; the iOS
  client stays signed in to all of its instances, so a switch ends none. On
  Android too a tap runs on for its own instance after a switch.
- On Android a tap runs only for the account whose glance was tapped, and
  with the session it was made under: if that ended while the tap waited, its
  App does not start and gets no event, also when the same account signed in
  again. Signing out while an open App runs a tap ends both.

On iOS the tap is a `LiveActivityIntent` (`GlanceActionIntent`), compiled
into the app and its widget extension, so iOS runs it in the app process,
launching it in the background when needed. On Android a widget's tap is a
Glance `ActionCallback`, which runs in the app process: in Glance's broadcast
receiver, or on some devices (vivo below API 35) in a WorkManager worker
that may start late. An activity's tap is a broadcast to the app from its
notification's button. The Android client starts the App from neither:
both enqueue a WorkManager job of the app's own (`GlanceTapWorker`,
expedited from Android 12 on), which keeps the process running until the App
answered, also when the tap had to start the process. A tap runs its App at
most once: a job the system stopped half way is not run again. The router, the request
and the timeout are host-independent (`GlanceAction` in `HatchAppCore` and
the Kotlin core); each runtime supplies the headless engine.

## Live Activities on iOS

One generic attributes type serves every App:

```swift
struct HatchGlanceAttributes: ActivityAttributes {
  typealias ContentState = GlanceDocument // the glance document
  var appId: String
  var activityId: String // the platform's id
}
```

The platform starts, updates and ends activities with APNs pushes
(`apns-push-type: liveactivity`, topic `<bundle id>.push-type.liveactivity`,
priority 10). The bundle id is the one the device registered with, and picks
the key ([notifications.md](notifications.md#keys-for-other-ios-apps)); a
device whose app has no key counts as failed:

- **start** goes to each iOS device's push-to-start token, with
  `attributes-type: "HatchGlanceAttributes"`, the attributes, the document as
  `content-state`, an `alert` (iOS requires one to start) and
  `input-push-token: 1`, which asks iOS 18 and later for the activity's
  update token.
- Every push carries the activity's whole current document as
  `content-state`, so a device that missed one still shows the latest.
  `start` and `update` add `stale-date` and `relevance-score` when they are
  set; `end` carries neither, and carries `dismissal-date` when the App set
  `dismissAt`.
- **update** and **end** go to each activity's own update token, which the
  device registers after the activity starts. A token registered after an
  update or an end immediately receives the current state: an update only
  while the App is active with `live-activity` in effect, an end always
  (like an operator's end, it only takes the activity down). An activity
  past iOS's 8 hours is ended first, so its late token gets the end.
- Each change of an activity carries a later `timestamp` than the one
  before, in the order the changes were written: APNs takes whole seconds,
  iOS shows the push with the newest timestamp, and Apple does not say what
  it does with two equal ones. So each change moves the push timestamp on
  by at least a second; an App that changes one activity more than once a
  second gets push timestamps ahead of the clock by one second for each
  change beyond that rate. The lead shrinks only by the seconds the App
  leaves without a change. The activity's `startedAt`, `updatedAt` and
  `endedAt` stay on the platform's clock. An activity iOS ended after 8
  hours ends, and was last updated, 8 hours after its start, or at its last
  change if one waiting for the activity was written after that.
  `ListAppLiveActivities` gives the push time as `pushAt`: a device that
  updates or ends the activity itself dates it so, or iOS would drop the
  newer content as older than the last push.
- `clients/phone-core/fixtures/glance/activity-push-*.json` are payloads exactly
  as the platform builds them; the interpreter's tests decode them.

Tokens rotate: a device registers its push-to-start token whenever iOS
hands it a new one (`RegisterGlanceTokens`, one per device session), and an
activity's update token whenever it changes (`RegisterLiveActivityToken`).
APNs rejecting a token (410, `BadDeviceToken`, `Unregistered`) deletes that
token only; the device's notification destination is unaffected.

**Content goes to Apple in plaintext.** A Live Activity push carries the
glance document itself: ActivityKit draws it without a Notification Service
Extension, so the end-to-end encryption of notifications
([notifications.md](notifications.md#ios-push-without-a-relay)) cannot
apply. Granting `live-activity` accepts this for that App; Apps should not
put secrets in a Live Activity.

Widgets are not pushed with content: the platform stores each widget's
latest document (`ListAppGlanceWidgets` reads it) and the device's widget
extension reads it when its timeline reloads. On iOS 26 and later a widget
push token can ask the device to reload; the platform can store the token
(`RegisterGlanceTokens`) but sends no widget pushes, so the iOS client
registers none.

## The iOS client

`clients/ios` offers `widget` and `live-activity` on iOS 17 and later
(`hatch.native.supports`), `live-activity` only while the user has Live
Activities on for the app. iOS can start one by push from 17.2.

| Part                                     | What it does                                                                                                                       |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `clients/ios/Widgets`                    | The WidgetKit extension: one widget the user points at an App's widget, and the Live Activity. SwiftUI only: no NSH, no JS.        |
| `HatchGlanceStore` (in `HatchShellCore`) | What the app and the extension share, and the extension's own reader of the platform.                                              |
| `GlanceCenter`, `GlanceAccount`          | Reads the instances, keeps the shared data, starts and ends activities, registers tokens, clears.                                  |
| `App/Sources/GlanceDeviceKit.swift`      | WidgetKit and ActivityKit behind `GlanceCenter`'s `GlanceDevice`.                                                                  |
| `App/Sources/HeadlessApps.swift`         | The engine a tap or a background task runs in, on the app's `HeadlessRuns`.                                                        |
| `App/Sources/HatchHost.swift`            | Owns the instances, sessions, push and glance state for the whole app, because iOS launches it for a tap or a token with no scene. |

### Shared data

The app and the extension share the Keychain group the Notification Service
Extension already uses (`app.hatch.mobile.shared`), not an App Group. The
data holds the instance's session, which belongs in the Keychain, and the
group's name starts with the signing team's own prefix, so whoever signs the
app with their own team registers nothing. It holds, per signed-in instance:
its origin and session token, the granted Apps with their widget ids, the
glance colors of the user's theme and of each App with one of its own, whose
each activity is, and the last document of each widget. Items are `AfterFirstUnlockThisDeviceOnly`: a widget can reload on a
locked device, and nothing is backed up or synced.

A build signed without the group cannot share them. The app writes and reads
a probe before it offers anything: when that fails it offers neither
capability, registers no glance tokens, and a widget placed anyway asks the
user to sign in.

### Widgets

- The user adds the "App Widget" widget and picks one App's widget in its
  settings, from every granted App of every signed-in instance. The picker
  adds the slug of Apps that share a name. With no App widget to choose, the
  placement says that an App has to offer one first. Home Screen sizes are
  small, medium and large.
- The extension reads the document itself (`ListAppGlanceWidgets`, with the
  instance's session) when iOS reloads the timeline, and asks to be reloaded
  after 15 minutes; iOS decides when. While the app runs, it also has the
  widgets redrawn after a read that changed one: when it comes to the
  foreground (at most every 30 seconds, or at once while an activity waits
  to be started there), a second after an App that holds a capability last
  called its backend, and after a tap.
- A placement whose widget the user never chose shows the only widget there
  is, and keeps it when others come (`GlanceStore.unchosenWidget`): iOS asks
  for the default again at every reload.
- Without an answer the last document stays. When the instance says that
  the App or the widget is gone, or refuses the session, the widget says so
  and drops the document.
- A tap outside a button opens
  `<scheme>://app/<slug>?instance=<origin>#<route>`, like any other Hatch
  link. In a phone app made for one App it has `&appId=<id>` too, so it opens
  there also when iOS drew it before the App was renamed.

### Lock Screen widgets

The format has no Lock Screen family. `GlanceSummary` derives one from the
document's smallest layout: its first icon, its texts and its first
progress or gauge. The rectangular widget shows the icon, two texts and the
progress (or a third text), the circular one the progress around the icon,
or the icon and the first text, and the inline one the first two texts in a
line. They have no buttons: a tap opens the App.

### Colors

The app reads the user's theme (`GetTheme`), which Apps have one of their own
(`ListAppThemes`) and the theme of each of those that may show a widget or an
activity (`GetAppTheme`). It computes the glance colors of each as
`glanceThemeColors` does (`GlanceUserTheme`, checked against
`clients/phone-core/fixtures/glance-themes/resolved-themes.json`). Widgets and the
Lock Screen use their App's on that theme's own background, whatever the
system's appearance is. The Dynamic Island is always black, so it uses the built-in
dark colors. So do widgets where iOS takes their background away: in StandBy,
CarPlay and on the iPad's Lock Screen.

### On a locked device

iOS shows widgets on a locked device unless the user turns that off
(Settings, Face ID & Passcode, Allow Access When Locked). Then a widget says
only that it shows after unlocking (`glancePrivate`): no text, bar, icon or
color of the document, and nothing of it for VoiceOver.

### Which Apps are read

The app lists the instance's Apps (`ListApps`) and asks each one with a page
and a backend once per version what it declares (`ListNativeGrants`), for as
long as the app runs. After that it asks only those that declare `widget` or
`live-activity` for their grants and glances: a grant changes without a new
version.

### Live Activities

Pushes start, update and end them, and the app reconciles with
`ListAppLiveActivities` whenever it reads an App: it starts a listed
activity that is not on screen (iOS allows that only in the foreground or
while a tap runs; a refused start is repeated as soon as the app is in
front), updates one whose state differs, ends one the instance has ended or
no longer lists, and ends a duplicate as soon as iOS reports it (a start
push can arrive long after the app started the activity itself). An activity
the user dismissed is not started again; nor is one iOS ended because the
app was updated, which looks the same. So an instance without APNs
credentials still has Live Activities that follow the App while the app is
open.

The push-to-start token goes to an instance while one of its Apps holds
`live-activity`, each activity's update token to the instance that lists it.
The app also asks iOS for the ones it holds, since iOS may not report one it
has since an earlier launch. Both are sent again when iOS changes them, and
after every `RegisterDevice`, since the platform keeps them under the
notification destination: a device with Hatch notifications off gets no Live
Activity pushes. An empty token takes one back.

### Taps in the client

A widget's button says which instance it is on. A Live Activity's attributes
do not, so its tap goes to the one signed-in instance that lists the
activity, and is refused when none or several do. A tap on an app that is not
running launches it in the background; the client waits until its saved
instances can be read, which is after the first unlock. The iPhone app made
for one App ([standalone-ios.md](standalone-ios.md)) runs the taps of that App
alone, also where a widget of another is left from an earlier build.

### What clears it

| Event                                                          | What goes                                                                                                                               |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-out, a session the instance refused, instance removed     | The instance's shared data, its activities (also ended ones iOS still shows), its running taps. Its tokens go with the sign-in session. |
| Grant revoked, App archived or deleted                         | That App's documents and activities, its activities' tokens, and the push-to-start token with the last App.                             |
| A tap refused because the App lost its grant or was archived   | The same, at once.                                                                                                                      |
| The app starts with data of an instance it is not signed in to | That data.                                                                                                                              |

Only an explicit answer or event clears: an instance that does not answer
changes nothing, and neither does a proxy's own 401 or 404 while it restarts.
Revoking a grant or archiving an App sends nothing to devices, so they learn
of it at the next read (the app comes to the foreground, a widget reloads,
or a tap). Until then the last document can stay on screen, but a button
runs nothing: the shell asks the instance again before it starts the App.

## Android

The native Android client (`clients/android`) offers `widget` (where the
device has app widgets) and `live-activity`. The Expo app offers neither.

**Fetched, never pushed.** The platform has no push to Android, so the client
reads what to show with the public RPCs: `ListApps`, `ListNativeGrants`,
`ListAppGlanceWidgets`, `ListAppLiveActivities`, and for the colors `GetTheme`,
`ListAppThemes` and `GetAppTheme`. It does so for every instance the user is signed in to (`GlanceHost` in
`shell-core`):

- while the app is in front: at once when it comes to the front, then every
  30 seconds (every 5 minutes while no widget is placed and no App may
  start activities);
- about a second after an App that holds either capability called its
  backend, and right after a tap;
- when a widget is placed, and after a restart of a device that has one;
- while the app is closed: every 15 minutes, the shortest period Android
  allows (WorkManager), and only with a network. The system runs it later
  while the device sleeps or saves battery, and for an app the user rarely
  opens.

So with the app closed, a widget and an activity's notification show what
they showed at the last read, and an activity the App's backend starts,
updates or ends meanwhile appears, changes or goes away only at the next one.
`alert` is not shown: a new activity's notification sounds instead. An
activity's own end (8 hours, or its `dismissAt`) needs no read: the system
takes the notification down on time. A `dismissAt` counts up to 12 hours
after the activity's start (8 hours, and the 4 that iOS shows an ended one
for), which is also how far back ended ones are read. One ended without it
shows what it ended with for 15 minutes after its end, but never past the 8
hours, so that the App's last update is seen; one that began and ended
between two reads is shown without a sound.

**Widgets.** The launcher offers one "App widget". Placing it opens a screen
that lists the widgets of the user's Apps by App and widget id (and by the
App's slug where two Apps share a name), and its settings change the choice.
A widget appears there once its App has sent it. It draws the layout for its
size with Jetpack Glance in the app process from the copy on the device, so
drawing asks nobody. Its card and its texts are both in its App's theme, which
is the user's until they give the App another: the device's dark mode and Material You colors change neither, so it
stays readable. Resizing it picks another family: narrower than 250 dp is
`small`, wider is `medium`, and `large` from 250 dp of height. On API 26-30
Glance cannot round a view's corners or tint a progress bar, so a button is a
filled rectangle there and a progress bar has the system's colors; API 31 and
later draw both as on iOS.

**Live Activities.** An activity is an ongoing notification. Android 16 and
later may promote it (the chip in the status bar, the top of the lock
screen), if the user and the device allow it; earlier versions show it as a
plain ongoing notification. A notification has fixed parts, so the `lock`
layout is not drawn but read (`GlanceNotice`): the most prominent text is
the title, the other texts and labels are one line of text, the first
progress or gauge is the progress bar, the first icon is the notification's,
and the first three buttons are its actions. The first text of
`compactTrailing`, `compactLeading` or `minimal` is the chip's. After
`staleAt` it says that it is out of date, from the next read on. The app asks
for Android 13's notification permission once, when there is an activity to
show and the app is in front; a question the system closed before the user
answered is asked again. Without the permission no activity is shown. The user can
swipe an activity away (Android 14 and later allow it for ongoing
notifications), and it does not come back.

**Clearing.** What an App sent is on the device only while the App may show
it:

| What happens                                            | Widgets                                                  | Notifications | Kept on the device              |
| ------------------------------------------------------- | -------------------------------------------------------- | ------------- | ------------------------------- |
| The grant is revoked, or the App is archived or deleted | say the App can't show widgets; come back with the grant | gone          | which App and widget was chosen |
| The session ends (expired, or revoked on the instance)  | say to sign in again; come back for the same account     | gone          | which App and widget was chosen |
| The user signs out, or removes the instance             | ask to choose a widget                                   | gone          | nothing                         |

Signing out and removing an instance clear at once. A grant revoked or an App
archived elsewhere clears at the next read, like any other change; the
platform refuses its taps from the moment it happened. An instance that does
not answer changes nothing, and neither does a proxy in front of it: only the
instance's own error code in the answer's body counts, not a bare HTTP 404 or 401. A grant that was read counts even when what the App sent cannot be read:
a revoked capability clears then too, and the other keeps what it showed. Android lets no app take its widgets off the home screen, so the cleared
ones stay there, with the text above.

The runtime of the Expo app has a headless launcher of its own
(`AppEngineManager`), which nothing uses.

Glance drops a container's children past its tenth, and shares a row's or
column's free room equally among the children that spread along it (it has
no other weights). A stack of more than 10 children is drawn with nested
stacks: the children that spread along it stay its own children, and the
runs of other children between them become nested stacks of their
content's size, so the free room is shared as in one stack. When the
spreading children and those runs come to more than 10, they are grouped by
ten, and each group that spreads gets one share of the free room however
many spreading children it holds, so the layout can differ from iOS.

A gauge's ring is a bitmap, so the gauge tells TalkBack its label, if any,
and its percentage in the device's locale.

## Who receives a Live Activity

Every signed-in iOS device on the instance that registered a push-to-start
token, and whose notification destination is enabled, receives an App's
Live Activities, except an iOS app made for another App
([notifications.md](notifications.md#an-ios-app-made-for-one-app)): Apps on a Hatch instance belong to
everyone who uses it, and App backends do not know which user called them.
So does every Android device signed in with the native client, as it reads
them (above).
