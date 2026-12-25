# Home-screen widgets and Live Activities

A native App can show a small layout outside its window: a home-screen
widget (`widget` native capability) and a Live Activity on the iPhone lock
screen and Dynamic Island, or an ongoing notification on Android
(`live-activity`). These are not Desk widgets
([Widgets](frontend-widgets.md)): the App's **backend** sends a layout, the
platform stores or pushes it, and the phone draws it without running the
App. Declare the capability in `app.native` and get it granted
([Native capabilities](native-capabilities.md)); every call fails with
`GLANCE_NOT_GRANTED` until it is.

## Layouts

Write layouts in a backend `.tsx` file whose first line is the pragma
below. The components come from `@hatch/app/glance`; never write the JSON.

```tsx
/** @jsxImportSource @hatch/app/glance */
import {
  glance,
  HStack,
  Image,
  Progress,
  Spacer,
  Text,
  VStack,
} from '@hatch/app/glance';

export const deliveryLock = (
  <VStack padding="md">
    <HStack align="center">
      <Image icon="truck" color="primary" />
      <Text bind="title" style="headline" lines={1}>
        Delivery
      </Text>
      <Spacer />
      <Text bind="eta" style="headline" monospacedDigits>
        --
      </Text>
    </HStack>
    <Progress bind="progress" label="On its way" />
  </VStack>
);
```

- Components: `Text` (`style` caption, footnote, body, headline, title,
  largeTitle; `weight`; `color`; `lines` 1-4; `align`; `monospacedDigits`),
  `Image` (`icon` from a fixed set of Tabler icon names, `size` sm/md/lg),
  `HStack` / `VStack` / `ZStack` (`spacing` and `padding`: none, xs, sm, md,
  lg, xl; `align`: start, center, end), `Spacer`, `Progress` (0-1), `Gauge` (`min`, `max`) and
  `Button` (`action`, label between the tags). Colors: foreground, muted,
  primary, destructive, red, orange, amber, green, teal, blue, violet, pink;
  they follow the user's theme.
- `bind="<key>"` shows `data[key]`. A Live Activity `update` can send new
  `data` alone; a widget `update` replaces the whole document, so it resends
  the layouts with the new data. Keep layouts small: 64 nodes per layout, depth
  8, 200 characters of text, 32 data keys.
- Widgets: a layout per size, `small`, `medium`, `large` (a missing size
  shows the first of these that exists). A Lock Screen widget is made from
  the smallest layout: its first icon, first texts and first `Progress` or
  `Gauge`, so put what matters first there. Live Activities: `lock` (required),
  `compactLeading`, `compactTrailing`, `minimal`, `expanded`.

## Sending them

```ts
await glance.widgets.update('orders', {
  layouts: { small: deliveryLock },
  data: { title: 'Order #1042', eta: '18:40', progress: 0.4 },
  route: '/orders/1042',
});

await glance.liveActivities.start({
  key: 'order-1042',
  layouts: { lock: deliveryLock },
  data: { title: 'Order #1042', eta: '18:40', progress: 0.4 },
  alert: { title: 'Order #1042', body: 'Your order is on its way.' },
});
await glance.liveActivities.update({
  key: 'order-1042',
  data: { title: 'Order #1042', eta: '18:35', progress: 0.9 },
});
await glance.liveActivities.end({ key: 'order-1042' });
```

- `route` is the App route a tap outside a button opens; without it the App
  opens at its home. An App that is already open only comes to the front,
  where the user left it.
- A widget's document is stored; an iPhone draws the new one about a second
  after this App, open on it, called its backend, when the user brings Hatch
  to the front, after a tap on one of its buttons, and otherwise when iOS
  reloads the widget (asked for every 15 minutes, granted when iOS likes). For something the
  user must see at once, use a Live Activity or a notification.
- A Live Activity starts on every signed-in iPhone whose notifications are
  on and that has given a push-to-start token. `update` and `end` replace
  only the parts they give. The whole push must fit 4096 bytes; a larger
  one fails with `GLANCE_PUSH_TOO_LARGE` and nothing changes. iOS ends an
  activity 8 hours after it starts.
- **Live Activity content goes to Apple unencrypted.** Never put secrets or
  private details in one; use a widget or a notification for those.
- Results say where the push went: `delivery.ios` counts devices, sent and
  failed. Nothing is pushed to Android (`android: "unsupported"`), whose app
  reads the App's widgets and activities itself. A device whose iOS app
  has no APNs key on the instance always counts as failed;
  `hatch notification destination list` names those devices, and the user
  adds the key (`hatch notification apns-credential add`).

## On Android

The Android app fetches: when it comes to the front and every 30 seconds
while it stays there, right after the App called its backend from that phone
or a button was tapped there, and otherwise every 15 minutes at best, later
while the phone sleeps. Tell the user so
when the App depends on it, and design for it:

- Do not count on an Android phone showing a change the backend made on its
  own within minutes. Nothing the backend can send reaches it sooner:
  notifications are not pushed to Android phones either. For something
  urgent, tell the user to use another way (an iPhone, the desktop app, a
  message to a notification destination).
- Show times that stay true ("Arrives 18:40"), not ones that age ("12 min").
- A Live Activity is a notification with fixed parts, so its `lock` layout
  is read, not drawn: the largest text is the title, the other texts one
  line, the first `Progress` or `Gauge` the bar, the first icon and up to
  three buttons. Give `lock` one clear title and short texts, and a
  `compactTrailing` text for the status bar's chip. `alert` is not shown.
  After `end` it shows its last content for 15 minutes, or until `dismissAt`.
- Widgets are drawn as laid out. The user adds Hatch's "App widget" to the
  home screen and picks the App's widget by its id, so give widgets ids that
  read well (`today`, `next-delivery`), and send each widget once before the
  user looks for it.

## Buttons

A `Button`'s tap runs the App on the device without opening it. In the
frontend, handle it first thing at startup:

```tsx
import { onGlanceAction } from '@hatch/app/native';

if (
  !onGlanceAction(async ({ actionId, source }) => {
    if (actionId === 'order.refresh') await refreshOrder();
  })
) {
  // Not started for a tap: render the App as usual.
}
```

Keep what a tap changes in the backend: the App may be open at the same time,
and if it writes back a `Storage` value it read earlier, the tap's is lost.
Await everything the handler does (storage writes included) before it
returns: the tap ends when it returns, and the engine stops right after.
A tap has 25 s; a repeated tap of the same App waits for the one before it
within that time.

A tap on a locked device runs nothing until the user unlocks it, so a button
never acts for whoever holds a locked phone. iOS asks to unlock, and so does
Android 12 and later for a Live Activity; Android drops every other tap.

Inspect what an App stored with `hatch app glance widgets <app>` and
`hatch app glance activities <app>`; end an activity with
`hatch app glance end <app> <activity-id>`.
