# Home-screen widgets, Live Activities and the menu bar

A native App can show a small layout outside its window: a home-screen
widget (`widget` native capability), a Live Activity on the iPhone lock
screen and Dynamic Island, or an ongoing notification on Android
(`live-activity`), and an item in the macOS menu bar (`menu-bar`,
[below](#a-menu-bar-item)). These are not Desk widgets
([Widgets](frontend-widgets.md)): the App's **backend** sends a layout, the
platform stores or pushes it, and the phone or Mac draws it without running the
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

## A menu bar item

An App can have one item in the menu bar of every signed-in Mac. Send it
whole each time something it shows changes: after a write, from a cron job,
a task or a webhook. Sending the same one again costs nothing.

```tsx
/** @jsxImportSource @hatch/app/glance */
import {
  glance,
  HStack,
  Image,
  Menu,
  MenuDivider,
  MenuItem,
  Text,
} from '@hatch/app/glance';

const sendGlasses = (glasses: number, reminders: boolean) =>
  glance.menuBar.update({
    bar: (
      <HStack>
        <Image icon="droplet" />
        <Text>{glasses}</Text>
      </HStack>
    ),
    menu: (
      <Menu>
        <MenuItem>{glasses} of 8 glasses</MenuItem>
        <MenuDivider />
        <MenuItem icon="plus" action="add-glass">
          Add a glass
        </MenuItem>
        <MenuItem checked={reminders} action="toggle-reminders">
          Remind me
        </MenuItem>
        <MenuItem label="History">
          <MenuItem route="/week">This week</MenuItem>
          <MenuItem route="/month">This month</MenuItem>
        </MenuItem>
      </Menu>
    ),
  });

/** Call this once the change is stored. It never throws. */
export async function showGlasses(glasses: number, reminders: boolean) {
  try {
    await sendGlasses(glasses, reminders);
  } catch (error) {
    console.error('The menu bar item was not sent', error);
  }
}
```

In the handler that adds a glass, store it first, then
`await showGlasses(...)`, then answer. Without the grant (before the user
gives it, or after they take it back) `update` throws `GLANCE_NOT_GRANTED`:
if that reached the user they would try again and add a second glass. So send
the item only after the write is safe, and log its failure instead of
returning it. The same goes for widgets and Live Activities sent from a
handler. The next change sends an item that failed.

- `bar` is one `Image`, one `Text`, or an `HStack` of an `Image` and then a
  `Text`, without color, size, style or spacing: the menu bar decides how
  its items look. Keep the text to a few characters; 24 are drawn.
- A `MenuItem` has an `action` (runs the App without opening it, see
  [Buttons](#buttons)), a `route` (opens the App there) or, with `label`, a
  submenu. With none of them it is a line of text. `checked` draws a check
  mark, `disabled` dims it. At most 50 rows, one level of submenus.
- A row's text, a submenu's `label` included, may have 200 characters and is
  drawn shorter, with an ellipsis. One that is longer, or cut in the middle
  of an emoji, refuses the whole item: shorten what users write, such as a
  task's title, with `[...title].slice(0, 100).join('')`.
- Hatch adds its own rows below: open the App and hide the item. Do not add
  them yourself. The input's `route` says where the first of them opens the
  App.
- **Every user of the instance sees the same item.** Never put one user's
  private data in it.
- An App without a backend has no item. Data that exists only on the Mac
  cannot show there.
- Nothing in it moves by itself: write "until 14:30", not a countdown.
- It stays until `glance.menuBar.remove()`, also while the App is closed.
  Each user can hide it on their own Mac, so never make it the only way to
  do something.

## Buttons

A `Button`'s tap or a `MenuItem`'s `action` runs the App on the device
without opening it. In the frontend, handle it first thing at startup:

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

While the App is open the action may come to it there: `onGlanceAction` has
then returned `false`, the App has rendered, and the handler runs beside the
screen. So call it once, change state where the screen reads it, and do not
rely on a fresh start. `source.kind` is `widget`, `activity` or `menu-bar`.

An action reported as failed may still have taken effect: the handler of an
open App runs on after its 25 s, also beside the next tap's, and a request can
reach the backend before its answer is lost. The user then chooses it again.
Where doing it twice is wrong, send the state to set ("reminders on") rather
than a change ("toggle"): nothing else helps against a second press, which has a
`requestId` of its own. `requestId` guards against one press whose request is
sent twice, for example when your handler tries again after a lost answer:
send it along, and let the backend ignore one it has seen.

Keep what a tap changes in the backend: the App may be open at the same time,
and if it writes back a `Storage` value it read earlier, the tap's is lost. For
the menu bar the backend then sends the new item, and `Storage` could not hold
it at all: Hatch and an application made of the App alone each have their own.

Await everything the handler does (storage writes included) before it
returns: the tap ends when it returns, and the engine stops right after.
A tap has 25 s; a repeated tap of the same App waits for the one before it
within that time.

A tap on a locked device runs nothing until the user unlocks it, so a button
never acts for whoever holds a locked phone. iOS asks to unlock, and so does
Android 12 and later for a Live Activity; Android drops every other tap.

Inspect what an App stored with `hatch app glance widgets <app>`,
`hatch app glance menu-bar <app>` and `hatch app glance activities <app>`; end an activity with
`hatch app glance end <app> <activity-id>`.
