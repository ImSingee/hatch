# Home-screen widgets and Live Activities

A native App can show a small layout outside its window: a home-screen
widget (`widget` native capability) and a Live Activity on the iPhone lock
screen and Dynamic Island (`live-activity`). These are not Desk widgets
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
  data: { title: 'Order #1042', eta: '12 min', progress: 0.4 },
  route: '/orders/1042',
});

await glance.liveActivities.start({
  key: 'order-1042',
  layouts: { lock: deliveryLock },
  data: { title: 'Order #1042', eta: '12 min', progress: 0.4 },
  alert: { title: 'Order #1042', body: 'Your order is on its way.' },
});
await glance.liveActivities.update({
  key: 'order-1042',
  data: { title: 'Order #1042', eta: '3 min', progress: 0.9 },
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
  failed; Android has no Live Activities (`android: "unsupported"`). A
  device whose iOS app has no APNs key on the instance always counts as
  failed; `hatch notification destination list` names those devices, and
  the user adds the key (`hatch notification apns-credential add`).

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

Await everything the handler does (storage writes included) before it
returns: the tap ends when it returns, and the engine stops right after.
A tap has 25 s; on iOS a repeated tap of the same App waits for the one
before it within that time.

A tap on a locked device runs nothing until the user unlocks it (iOS asks
to unlock; Android drops the tap), so a button never acts for whoever holds
a locked phone.

Inspect what an App stored with `hatch app glance widgets <app>` and
`hatch app glance activities <app>`; end an activity with
`hatch app glance end <app> <activity-id>`.
