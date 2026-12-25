# Glance layouts: widgets, Live Activities and the menu bar

A native App can show a small layout outside its own window: a home-screen
widget, a Live Activity (the lock screen and the Dynamic Island) and an item
in the macOS menu bar ([below](#the-macos-menu-bar)). The App
describes the layout as a **glance document**, a small JSON view tree that
every shell draws with its own interpreter, without running the App. The App
needs the `widget`, `live-activity` or `menu-bar` native capability, declared
in `app.native` and granted on the platform
([native capabilities](app-native-runtime.md)).

| Piece                  | Where                                                                                         |
| ---------------------- | --------------------------------------------------------------------------------------------- |
| Format and validator   | `packages/hatch-platform-api/glance.ts`                                                       |
| Shared fixtures        | `mobile/native/fixtures/glance/`                                                              |
| TSX components and API | `@hatch/app/glance` (`sdk-internal/app/src/glance*.ts`), for App backends                     |
| Platform               | `src/server/glance/`, routes under `/api/app/<appId>/glance/`                                 |
| iOS interpreter        | `mobile/native/ios/HatchGlance` (SwiftUI; no NSH, no JS)                                      |
| Android interpreter    | `mobile/native/android/core` (`dev.hatch.app.core.glance`) and `mobile/native/android/glance` |
| Generated assets       | `pnpm glance:generate` (icon paths, built-in theme colors)                                    |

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
- `route` is the App route a tap outside a button opens.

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
  `small`, `medium`, `large` the document has. A Live Activity draws `lock`
  on the lock screen and in the banner, `expanded` or else `lock` when the
  island is held open, and the compact and minimal families or nothing.
- **Binding.** `bind` wins when `data` has a non-null value for the key:
  text shows it (integers without a fraction, `true` / `false`), progress
  and gauge read a number. Otherwise `text` or `value` apply. Progress is
  clamped to 0-1; a gauge shows `(value - min) / (max - min)` clamped.
- **Defaults.** Text: `body`, `regular`, `foreground`, 2 lines, `start`.
  Stack: spacing `sm`, no padding, `start` (`center` for `z`). Image: `md`,
  `foreground`. Progress, gauge and button: `primary`.
- **Colors** come from the device's current Hatch theme, light or dark:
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
  better on it, which is at least 4.5:1 on any color. Theme colors are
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
  pushes APNs accepted and pushes that failed, and `android: "unsupported"`.
- iOS ends an activity 8 hours after it started; the platform then lists it
  as ended and its key is free again.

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
receives `(appId, actionId, source)`, where `source` is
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
- **An App that is open.** A shell may send the action to the App's own
  engine instead, as the event `hatch.glance-action` with the value of
  `host.params.glanceAction` as its payload, so only one engine of the App
  changes its data and its screen follows. The App answers with the same
  `actionDone`, which that engine must be granted; there is no other
  answer, and an action without one fails after the same 25 s. The shell
  cannot stop a handler there as it stops an engine of its own, so an action
  reported as failed may still take effect. Before it sends the event the
  shell reads the App's grant again (an open App keeps the one it started
  with), and it takes `actionDone` only for a request it waits for. The desktop
  host does so for the menu bar; the phones start an engine for every
  tap.
- In the App, `onGlanceAction(handler)` from `@hatch/app/native` does all of
  this: it runs the handler for the action the engine was started for (and
  returns `true`) or for each event in the App's own engine (and returns
  `false`), and answers for it. In a Desk widget's or a background task's
  engine it does nothing.
- A tap runs App code with the signed-in user's credentials, so nothing runs
  on a locked device: iOS asks to unlock first (the intent's
  `authenticationPolicy` is `.requiresAuthentication`), and Android drops a
  tap while the device is locked.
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
  heap). A tap waits for its turn within its 25 s; one that times out or is
  given up while it waits, for its turn or for another load of its App's
  package, starts nothing and gives its turn back at once.
- Ending a tap on Android (it timed out, was given up, or the user signed
  out) also ends its package load's requests, so a stalled download is cut
  off at once, and a request waits to connect only until the tap's 25 s
  are up, so a load never holds a worker past its tap.
- After the App answers, the iOS engine runs on for 0.25 s before it stops,
  so work the App started but did not await can finish; that is no promise,
  and Apps await their writes before they answer.
- Signing out of the instance, or switching instances, ends the taps whose
  engines are running or loading at once, on both platforms.

On iOS the tap is a `LiveActivityIntent` (`GlanceActionIntent`), compiled
into the app and its widget extension, so iOS runs it in the app process,
launching it in the background when needed. On Android it is a Glance
`ActionCallback`, which runs in the app process: in Glance's broadcast
receiver, or on some devices (vivo below API 35) in a WorkManager worker
that may start late. The router, the request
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
- `mobile/native/fixtures/glance/activity-push-*.json` are payloads exactly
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
push token can ask the device to reload; this batch stores the token and
does not send widget pushes yet.

## Android

Android draws widgets with Jetpack Glance in the app process. On API 26-30
Glance cannot round a view's corners or tint a progress bar, so a button is a
filled rectangle there and a progress bar has the system's colors; API 31
and later draw both as on iOS. Android has no Live
Activity: the closest system surface is a promoted `ProgressStyle`
notification, and the platform has no FCM to reach Android devices, so the
platform's Live Activity calls report Android as `unsupported`, and the
Kotlin core says so (`GlanceLiveActivities.supported`). The Android
headless launcher (`AppEngineManager` in the runtime) has no automated test;
the tap router it plugs into does.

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
Live Activities: Apps on a Hatch instance belong to
everyone who uses it, and App backends do not know which user called them.
