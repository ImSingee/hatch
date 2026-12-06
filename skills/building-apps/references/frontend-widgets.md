# Widgets

Widgets are the cards an App puts on the user's Desk (dashboards). Turn them
on with `capabilities.widgets: true` and list each one in the manifest's
`widgets`. Each widget has a `runtime`:

- `native`: a component of the App's native frontend, built from `@hatch/ui`
  and shipped in the App's own bundle. Only a native App
  (`app.runtime: 'native'`) can have native widgets. Give a native App's new
  widgets this runtime.
- `web` (the default when `runtime` is absent): a standalone React bundle
  with a `mount` function. Every widget made before native widgets is a web
  widget, and they keep working unchanged, in web and native Apps alike.

Keep an existing widget's runtime during ordinary changes; move it to native
only when the user asks (see Migrating a web widget to native).

Widget ids are stable URL and dashboard identifiers: never rename one. Set
`defaultSize` to an integer `w`/`h` footprint from 1 through 12. Build a
responsive widget and omit `supportedSizes`; declare `supportedSizes` only
after implementing and verifying every listed footprint.

## Native widgets

```ts
// manifest.ts
widgets: [
  {
    id: 'counter',
    name: 'Counter',
    entry: 'app/widgets/counter.tsx',
    runtime: 'native',
    defaultSize: { w: 4, h: 3 },
  },
],
```

The entry is a `.tsx` file under `app/` (by convention `app/widgets/<id>.tsx`)
that default-exports the widget's component. It is not the App's entry, and
the App does not import it. Hatch generates the rest at deploy: a registry of
the widgets and an entry that loads it before `app/main.tsx`, and `mount` in
`app/main.tsx` renders the widget the Desk asks for in place of the App.

```tsx
// app/widgets/counter.tsx
import { createClient } from '@connectrpc/connect';
import { createAppTransport } from '@hatch/app/native/rpc';
import { useWidgetRefresh, useWidgetSize } from '@hatch/app/widget';
import { If, Stack, Stat, Text, signal } from '@hatch/ui';
import { CounterService } from '../../gen/service_pb.ts';

const client = createClient(CounterService, createAppTransport());

export default function CounterWidget() {
  const count = signal<number | null>(null);
  const failed = signal(false);
  const size = useWidgetSize();
  // A failed refetch keeps the last count and rethrows, so the refresh
  // settles as failed.
  const load = async () => {
    try {
      count.set((await client.getCount({})).count);
      failed.set(false);
    } catch (cause) {
      failed.set(true);
      throw cause;
    }
  };
  void load().catch(() => {});
  useWidgetRefresh(load);
  return (
    <Stack gap="sm" align="center" justify="center" grow>
      <Stat
        label="Count"
        value={count() === null ? (failed() ? '—' : '…') : String(count())}
      />
      <If when={failed()}>
        <Text tone="muted">Offline</Text>
      </If>
      {/* Taller cards have room for a caption. */}
      <If when={(size()?.height ?? 0) >= 120}>
        <Text tone="muted" size="sm">
          Kept by the App's backend
        </Text>
      </If>
    </Stack>
  );
}
```

### How a native widget runs

Each widget on screen runs on an engine of its own, which starts the App's
whole bundle on the widget's surface. So:

- `app/main.tsx` must start the App with `mount(App)` from `@hatch/ui`: it
  renders the widget the Desk asks for in place of the App.
- **Every engine runs the top-level code of `app/main.tsx` and of every
  module it imports.** Keep side effects out of module scope: start requests,
  `watch` subscriptions, timers and notifications inside components, where
  they stop with the component. Creating a client at module scope is fine; a
  call made at module scope runs once per widget engine, and once more in
  the App's window.
- A widget runs only while it is visible on the Desk. Scrolling it out of
  view or hiding the page stops its engine after a moment, and showing it
  again starts it anew, so it keeps no state in memory between showings.
  Keep anything that should last in the backend, Data Tables or KV.
- The widget fills the content area of its Desk card, under the card's
  title, with the Desk's theme and accent. The card draws the background
  and padding, so give the widget's root no background or outer padding.
  Lay it out with `@hatch/ui` (`Stack`, `Row`, `Stat`, `List`,
  `Button`, `Text`), not with `Page` or `AppShell`: a widget has no title,
  navigation or page padding of its own. Dialogs and toasts work as in the
  App.
- It reaches the App's backend and Data Tables as the App does, through
  `@hatch/app/native` and `@hatch/app/native/rpc`. `openApp(slug, route)`
  from `@hatch/app/native` opens an App page.
- The Web Desk, and Hatch's apps through it, show native widgets today.

### Hooks (`@hatch/app/widget`)

- `useWidgetSize()`: a signal of the widget's content size in points
  (`{ width, height }`), null until it is laid out. It changes as the user
  resizes the widget or the window.
- `useWidgetUnits()`: a signal of the widget's Desk footprint in grid units
  (`{ w, h }`), null outside a widget.
- `useWidgetRefresh(handler)`: runs `handler` when the user refreshes the
  widget or the whole Desk, for as long as the calling component lives.
  Return the refetch's promise: the Desk shows the refresh running until it
  settles. The Desk offers a refresh button only while a handler is
  registered, so register one only when the widget does real refresh work.

Outside a widget (in the App's own window) the hooks report null and the
refresh handler never runs, so a component may be shared between a screen
and a widget.

### Checks

`nsh check` type-checks every file under `app/`, widgets included. The
deploy also starts the App and then each native widget headless, on the web
platform at its `defaultSize`, and fails if one throws while starting: as in
the App, a failed request must show an error state, not crash.

## Web widgets

Each web widget is a standalone bundle and must export
`mount(element, context)` and return an unmount function:

```tsx
import { createRoot } from 'react-dom/client';

type WidgetSize = { w: number; h: number; width: number; height: number };
type WidgetContext = {
  size: WidgetSize;
  onResize: (callback: (size: WidgetSize) => void) => () => void;
  onRefresh: (callback: () => void | Promise<unknown>) => () => void;
};

export function mount(
  element: HTMLElement,
  context?: WidgetContext,
): () => void {
  const root = createRoot(element);
  root.render(<Widget context={context} />);
  return () => root.unmount();
}
```

Use `context.size` and `context.onResize` to adapt to grid and pixel
dimensions.

Register `context.onRefresh` only when the widget performs real refresh work.
Return the actual refresh Promise so the dashboard spinner tracks completion.
For TanStack Query, return `invalidateQueries`/`refetchQueries`; use
`Promise.all` for multiple independent queries.

Web widgets use the web Connect transport and `createDataClient` from
`@hatch/app/data`, as a React SPA does, in native Apps too: the
`@hatch/app/native` clients and `@hatch/ui` work only in the native
frontend and native widgets. Browser storage works as in
[Web frontend](frontend-web.md#browser-storage).

## Loading, refresh and errors

Both runtimes follow the same rules:

- Before any successful data, show a loading state; an error may replace it
  with an error plus Retry action.
- After data has loaded, keep it visible throughout refresh. Replace it only
  after a successful request.
- On refresh failure, retain the previous data and use a non-destructive error
  indicator.
- Do not add a routine refresh button inside the widget; the dashboard provides
  it when the widget registers a refresh handler.

## Migrating a web widget to native

Migrate only when the user asks, and only in a native App (migrate the App
first: see Migrating a web App to native in the Skill). For each widget:

1. Read the React widget: what it shows at each size, the RPC and Data Table
   calls it makes, and what its refresh does.
2. Write `app/widgets/<id>.tsx` that default-exports a `@hatch/ui` component
   showing the same: `useWidgetSize`/`useWidgetUnits` in place of
   `context.size`/`onResize`, `useWidgetRefresh` in place of
   `context.onRefresh`, and the `@hatch/app/native` clients in place of the
   web transport and `createDataClient`.
3. In the manifest, set the widget's `entry` to the new file and
   `runtime: 'native'`. Keep its `id`, so the widget stays on users' Desks.
4. Delete the old `widgets/<id>.tsx`. Once no web widget and no web frontend
   needs them, remove `react`, `react-dom`, `@tanstack/react-query`,
   `@connectrpc/connect-web` and their `@types/*` from `package.json`, and
   refresh the lockfile.
5. Run the checks, commit and deploy. Rolling back to a version from before
   the migration brings the web widget back.
