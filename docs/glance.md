# Glance layouts: widgets and Live Activities

A native App can show a small layout outside its own window: a home-screen
widget and a Live Activity (the lock screen and the Dynamic Island). The App
describes the layout as a **glance document**, a small JSON view tree that
every shell draws with its own interpreter, without running the App. The App
needs the `widget` or `live-activity` native capability, declared in
`app.native` and granted on the platform
([native capabilities](app-native-runtime.md)).

| Piece                  | Where                                                                                         |
| ---------------------- | --------------------------------------------------------------------------------------------- |
| Format and validator   | `packages/hatch-platform-api/glance.ts`                                                       |
| Shared fixtures        | `mobile/native/fixtures/glance/`                                                              |
| TSX components and API | `@hatch/app/glance` (`sdk-internal/app/src/glance*.ts`); `@hatch/ui/glance` re-exports        |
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
200 in all, depth 8, 200 characters of text or data string, 64 of a label,
32 data keys, a widget document of 16 KiB as JSON, and a Live Activity push
of 4096 bytes (the whole APNs payload, checked before sending).

### How interpreters draw it

The platform refuses anything it does not know, so an App learns at once
that a field is wrong. Interpreters do the opposite, so a newer platform
never breaks an older shell: they skip node types they do not know, ignore
unknown fields, and use the default for an unknown value.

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
  text, and `primary` and the hues the ramp shade that reads on its
  surfaces (`glanceThemeColors` in `packages/hatch-design-tokens`). The
  interpreters carry the built-in `desk` and `desk-dark` values for a shell
  that has not read the user's theme.
- **Icons** are drawn from their SVG path data on a 24-point grid as a
  2-point stroke with round caps and joins, scaled to the icon size.

## Taps

A button's tap runs the App on the device without opening it. The shell
receives `(appId, actionId, source)`, where `source` is
`{ "kind": "widget", "widgetId": … }` or `{ "kind": "activity",
"activityId": … }`, and starts a fresh engine for the App with no window:

- `host.params.surface` is `"glance-action"` and `host.params.glanceAction`
  is `{ requestId, actionId, source }`.
- iOS and Android views start their engine only at the first layout with a
  non-zero size, so the shell lays the view out itself (iOS
  `setNeedsLayout()` + `layoutIfNeeded()`, Android `measure` + `layout`).
  `lifecycle()` is not a headless signal (Android reports `active`); the
  params are.
- The App answers with `host.call('hatch.native.<capability>.actionDone',
  { requestId, ok })`, where the capability is `widget` for a widget's tap
  and `live-activity` for an activity's. The shell grants that one name to
  that engine only, and stops the engine when the App answers or after 25 s.
- In the App, `onGlanceAction(handler)` from `@hatch/app/native` runs the
  handler when the engine was started for a tap and answers for it.

On iOS the tap is a `LiveActivityIntent` (`GlanceActionIntent`), compiled
into the app and its widget extension, so iOS runs it in the app process,
launching it in the background when needed. On Android it is a Glance
`ActionCallback`, which runs in the app process. The router, the request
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
priority 10):

- **start** goes to each iOS device's push-to-start token, with
  `attributes-type: "HatchGlanceAttributes"`, the attributes, the document as
  `content-state` and an `alert` (iOS requires one to start).
- **update** and **end** go to each activity's own update token, which the
  device registers after the activity starts. A token registered after an
  update or an end immediately receives the current state.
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

Android draws widgets with Jetpack Glance in the app process. It has no Live
Activity: the closest system surface is a promoted `ProgressStyle`
notification, and the platform has no FCM to reach Android devices, so the
platform's Live Activity calls report Android as `unsupported`, and the
Kotlin core says so (`GlanceLiveActivities.supported`).

## Who receives a Live Activity

Every signed-in iOS device on the instance that registered a push-to-start
token receives an App's Live Activities: Apps on a Hatch instance belong to
everyone who uses it, and App backends do not know which user called them.
