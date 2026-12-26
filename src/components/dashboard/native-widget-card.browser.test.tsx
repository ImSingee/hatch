import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import type { DashboardItem } from '~server/dashboards';
import { NATIVE_WIDGET_START_TIMEOUT_MS } from './native-widget-frame';
import { WidgetCard } from './widget-card';
import { resolvePreset } from '../../../packages/hatch-design-tokens/src';

const fixtures = vi.hoisted(() => ({
  appThemes: [] as { app: { id: string }; accent: null; resolved: object }[],
  /** Holds the read of the App themes back, and counts it. */
  appThemesWait: undefined as Promise<void> | undefined,
  appThemesReads: 0,
}));

vi.mock('~auth/client', () => ({
  authClient: { useSession: () => ({ data: { user: { id: 'owner' } } }) },
}));
vi.mock('~server/theme', () => ({
  getAppThemesFn: async () => {
    fixtures.appThemesReads += 1;
    await fixtures.appThemesWait;
    return { userId: 'owner', apps: fixtures.appThemes };
  },
}));

// `native-*` slugs get the stand-in player page (vitest.config.ts): it keeps
// what the card sends in `received` and its end of the channel in
// `surfacePort`, through which a test answers as the player.
type PlayerWindow = Window & {
  received?: { type: string; [key: string]: unknown }[];
  surfacePort?: MessagePort;
  connects?: number;
};

const item: DashboardItem = {
  id: 'placement-beds',
  appId: 'app-garden',
  appSlug: 'native-garden',
  appName: 'Garden',
  widgetId: 'beds',
  name: 'Beds',
  url: '/api/app/app-garden/widget/beds',
  sortOrder: 0,
  defaultSize: { w: 4, h: 3 },
  supportedSizes: [],
  reservedShortcuts: [],
  runtime: 'native',
};

async function renderNativeWidget() {
  const fetch = vi.fn<typeof globalThis.fetch>(
    async () => new Response('unexpected', { status: 500 }),
  );
  vi.stubGlobal('fetch', fetch);
  const queryClient = new QueryClient();
  const rootRoute = createRootRoute();
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: function Harness() {
      const [w, setW] = useState(4);
      const [refreshSignal, setRefreshSignal] = useState(0);
      const [appSlug, setAppSlug] = useState(item.appSlug);
      const shown = useMemo(() => ({ ...item, appSlug }), [appSlug]);
      return (
        <MantineProvider>
          <QueryClientProvider client={queryClient}>
            <button type="button" onClick={() => setW(6)}>
              Widen
            </button>
            <button
              type="button"
              onClick={() => setAppSlug('native-garden-north')}
            >
              Rename App
            </button>
            <button
              type="button"
              onClick={() => setRefreshSignal((value) => value + 1)}
            >
              Refresh all test
            </button>
            <div
              data-testid="scroller"
              style={{ height: 320, overflow: 'auto' }}
            >
              <div style={{ width: 420, height: 280 }}>
                <WidgetCard
                  item={shown}
                  geometry={{ id: item.id, x: 0, y: 0, w, h: 3 }}
                  editing={false}
                  refreshSignal={refreshSignal}
                  onRemove={() => {}}
                />
              </div>
              <div style={{ height: 2000 }} />
            </div>
          </QueryClientProvider>
        </MantineProvider>
      );
    },
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const screen = await render(<RouterProvider router={router as never} />);
  const frame = () => screen.container.querySelector('iframe')!;
  const player = () => frame().contentWindow as PlayerWindow;
  const received = (type: string) =>
    (player().received ?? []).filter((message) => message.type === type);
  return { screen, fetch, frame, player, received };
}

afterEach(() => {
  fixtures.appThemes = [];
  fixtures.appThemesWait = undefined;
  fixtures.appThemesReads = 0;
  vi.unstubAllGlobals();
});

test('runs the widget on the App player page and talks to it over the surface channel', async () => {
  const { screen, fetch, frame, player, received } = await renderNativeWidget();

  // No widget script: the frame loads the player on the widget's surface.
  await vi.waitFor(() =>
    expect(frame().getAttribute('src')).toBe(
      '/app/native-garden/embed/?surface=widget%3Abeds',
    ),
  );
  await vi.waitFor(() => expect(received('init')).toHaveLength(1));
  expect(received('init')[0]).toMatchObject({
    route: '',
    visible: true,
    units: { w: 4, h: 3 },
  });
  expect(
    fetch.mock.calls.filter(([url]) => String(url).includes('/widget')),
  ).toEqual([]);
  await expect.element(screen.getByText('Loading…')).toBeInTheDocument();

  // No refresh button until the widget registers a refresh handler.
  player().surfacePort!.postMessage({ type: 'started' });
  await expect.element(screen.getByText('Loading…')).not.toBeInTheDocument();
  expect(screen.container.querySelector('[aria-label="Refresh widget"]')).toBe(
    null,
  );
  player().surfacePort!.postMessage({
    type: 'widget-refreshable',
    supported: true,
  });
  const refresh = screen.getByRole('button', { name: 'Refresh widget' });
  await expect.element(refresh).toBeEnabled();

  // The card's refresh runs until the widget reports that one finished.
  await refresh.click();
  await vi.waitFor(() => expect(received('widget-refresh')).toHaveLength(1));
  await expect.element(refresh).toHaveAttribute('aria-busy', 'true');
  const requestId = String(received('widget-refresh')[0].requestId);
  player().surfacePort!.postMessage({
    type: 'widget-refreshed',
    requestId: 'another request',
    ok: true,
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  await expect.element(refresh).toHaveAttribute('aria-busy', 'true');
  player().surfacePort!.postMessage({
    type: 'widget-refreshed',
    requestId,
    ok: true,
  });
  await expect.element(refresh).toHaveAttribute('aria-busy', 'false');

  // The Desk's refresh reaches it too.
  await screen.getByRole('button', { name: 'Refresh all test' }).click();
  await vi.waitFor(() => expect(received('widget-refresh')).toHaveLength(2));

  // A resize sends the new units to the running widget, without a restart.
  const running = frame();
  await screen.getByRole('button', { name: 'Widen' }).click();
  await vi.waitFor(() =>
    expect(received('widget-units')).toEqual([
      { type: 'widget-units', w: 6, h: 3 },
    ]),
  );
  expect(frame()).toBe(running);
  expect(received('init')).toHaveLength(1);
});

test('stops the widget off screen and starts it again when it comes back', async () => {
  const { screen, frame, player, received } = await renderNativeWidget();
  await vi.waitFor(() => expect(received('init')).toHaveLength(1));
  // A refresh is running when the card leaves the screen.
  player().surfacePort!.postMessage({ type: 'started' });
  player().surfacePort!.postMessage({
    type: 'widget-refreshable',
    supported: true,
  });
  const refresh = screen.getByRole('button', { name: 'Refresh widget' });
  await refresh.click();
  await expect.element(refresh).toHaveAttribute('aria-busy', 'true');

  const scroller = screen.getByTestId('scroller').element();
  scroller.scrollTop = 1500;
  // It keeps running for a moment, so a quick swipe past does not restart it.
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(frame().getAttribute('src')).not.toBeNull();
  await vi.waitFor(() => expect(frame().getAttribute('src')).toBeNull(), {
    timeout: 4_000,
  });

  scroller.scrollTop = 0;
  await vi.waitFor(() =>
    expect(frame().getAttribute('src')).toBe(
      '/app/native-garden/embed/?surface=widget%3Abeds',
    ),
  );
  // A fresh engine: the new frame's player gets its own init.
  await vi.waitFor(() => expect(received('init')).toHaveLength(1));
  // The stopped engine's refresh is over; the new one starts idle.
  player().surfacePort!.postMessage({ type: 'started' });
  player().surfacePort!.postMessage({
    type: 'widget-refreshable',
    supported: true,
  });
  await expect
    .element(screen.getByRole('button', { name: 'Refresh widget' }))
    .toHaveAttribute('aria-busy', 'false');
});

test('starts over when the player page is replaced mid-refresh', async () => {
  const { screen, player, received } = await renderNativeWidget();
  await vi.waitFor(() => expect(received('init')).toHaveLength(1));
  player().surfacePort!.postMessage({ type: 'started' });
  player().surfacePort!.postMessage({
    type: 'widget-refreshable',
    supported: true,
  });
  const refresh = screen.getByRole('button', { name: 'Refresh widget' });
  await refresh.click();
  await expect.element(refresh).toHaveAttribute('aria-busy', 'true');

  // The page reloads: its new document never hears of that refresh.
  const replaced = player().document;
  player().location.reload();
  await vi.waitFor(() => {
    expect(player().document).not.toBe(replaced);
    expect(received('init')).toHaveLength(1);
  });
  player().surfacePort!.postMessage({ type: 'started' });
  player().surfacePort!.postMessage({
    type: 'widget-refreshable',
    supported: true,
  });
  await expect
    .element(screen.getByRole('button', { name: 'Refresh widget' }))
    .toHaveAttribute('aria-busy', 'false');
  await screen.getByRole('button', { name: 'Refresh widget' }).click();
  await vi.waitFor(() => expect(received('widget-refresh')).toHaveLength(1));
});

test('shows the error state when the player page never reports', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const { screen, received } = await renderNativeWidget();
    await vi.waitFor(() => expect(received('init')).toHaveLength(1));
    // Its script never ran: no `started`, no `failed`.
    vi.advanceTimersByTime(NATIVE_WIDGET_START_TIMEOUT_MS);
    await expect
      .element(screen.getByText('This widget didn’t load'))
      .toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

test('shows the error state when the widget fails to start, and tries again', async () => {
  const { screen, frame, player, received } = await renderNativeWidget();
  await vi.waitFor(() => expect(received('init')).toHaveLength(1));
  const first = frame();

  player().surfacePort!.postMessage({
    type: 'failed',
    message: 'beds unavailable',
  });
  await expect
    .element(screen.getByText('This widget didn’t load'))
    .toBeInTheDocument();
  // A failed document stays failed, whatever it reports later.
  player().surfacePort!.postMessage({ type: 'started' });
  await new Promise((resolve) => setTimeout(resolve, 50));
  await expect
    .element(screen.getByText('This widget didn’t load'))
    .toBeInTheDocument();
  await screen.getByRole('button', { name: 'Try again' }).click();
  await vi.waitFor(() => expect(frame()).not.toBe(first));
  await vi.waitFor(() => expect(received('init')).toHaveLength(1));
  player().surfacePort!.postMessage({ type: 'started' });
  await expect
    .element(screen.getByText('This widget didn’t load'))
    .not.toBeInTheDocument();
  // The engine of a running widget can stop too.
  player().surfacePort!.postMessage({ type: 'stopped', message: 'panicked' });
  await expect
    .element(screen.getByText('This widget didn’t load'))
    .toBeInTheDocument();
});

test('connects each player document once, however its load is reported', async () => {
  const { screen, frame, player, received } = await renderNativeWidget();
  await vi.waitFor(() => expect(received('init')).toHaveLength(1));
  expect(player().connects).toBe(1);

  // A document can be connected from its `load` event, or at once when it
  // had loaded before the card looked; then its `load` event, still queued,
  // arrives as well. The player takes one `connect`, so a second one would
  // leave the card talking to nobody.
  frame().dispatchEvent(new Event('load'));
  frame().dispatchEvent(new Event('load'));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(player().connects).toBe(1);
  expect(received('init')).toHaveLength(1);

  player().surfacePort!.postMessage({ type: 'started' });
  await expect.element(screen.getByText('Loading…')).not.toBeInTheDocument();
});

test('starts a new frame at the new address when the App is renamed', async () => {
  const { screen, frame, player, received } = await renderNativeWidget();
  await vi.waitFor(() => expect(received('init')).toHaveLength(1));
  player().surfacePort!.postMessage({ type: 'started' });
  player().surfacePort!.postMessage({
    type: 'widget-refreshable',
    supported: true,
  });
  await expect
    .element(screen.getByRole('button', { name: 'Refresh widget' }))
    .toBeEnabled();
  const first = frame();

  await screen.getByRole('button', { name: 'Rename App' }).click();
  await vi.waitFor(() =>
    expect(frame().getAttribute('src')).toBe(
      '/app/native-garden-north/embed/?surface=widget%3Abeds',
    ),
  );
  // A new player page starts from scratch, in a frame of its own.
  expect(frame()).not.toBe(first);
  await expect.element(screen.getByText('Loading…')).toBeInTheDocument();
  expect(screen.container.querySelector('[aria-label="Refresh widget"]')).toBe(
    null,
  );
  await vi.waitFor(() => expect(received('init')).toHaveLength(1));
  player().surfacePort!.postMessage({ type: 'started' });
  await expect.element(screen.getByText('Loading…')).not.toBeInTheDocument();
});

test("draws the card and its frame in the App's own theme", async () => {
  const dark = resolvePreset('desk-dark');
  fixtures.appThemes = [
    { app: { id: item.appId }, accent: null, resolved: dark },
  ];
  let release!: () => void;
  fixtures.appThemesWait = new Promise((resolve) => (release = resolve));
  const { screen, received } = await renderNativeWidget();
  // Held back while only the themes are missing, not drawn in the Desk's.
  await vi.waitFor(() => expect(fixtures.appThemesReads).toBe(1));
  expect(screen.container.querySelector('article')).toBeNull();
  release();
  await vi.waitFor(() => expect(received('init')).toHaveLength(1));
  const ownKey = received('init')[0].themeKey;
  const card = screen.container.querySelector('article')!;
  const [red, green, blue] = [1, 3, 5].map((at) =>
    Number.parseInt(dark.colors.background.slice(at, at + 2), 16),
  );
  // Over the App theme's own ground, not the light Desk behind the card.
  expect(getComputedStyle(card).backgroundColor).toBe(
    `rgb(${red}, ${green}, ${blue})`,
  );
  // The transparent player page keeps a frame without an opaque backdrop.
  const frame = card.querySelector('iframe')!;
  expect(getComputedStyle(frame).colorScheme).toBe('light');

  await screen.unmount();
  fixtures.appThemes = [];
  const platform = await renderNativeWidget();
  await vi.waitFor(() => expect(platform.received('init')).toHaveLength(1));
  expect(platform.received('init')[0].themeKey).not.toBe(ownKey);
});
