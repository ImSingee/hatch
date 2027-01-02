/**
 * The Desk section of the built-in bundle (`main.tsx`) on a host that plays
 * the contract (`apps.*` with `widget:<id>` surfaces, `widgets.*`) and an
 * instance stubbed here: native widgets run as host sessions at the grid
 * units of the width on show, refresh through the host and stop a moment
 * after the Desk leaves the screen; web widgets sign in with a handoff that
 * a refresh does not repeat and a new web view always does; pinned Apps
 * open in the Apps section. What the Desk shows settles: it does not keep
 * reading the instance.
 */
import { expect, open, test } from 'nsh/test';
import type { App, OpenOptions, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';
const USER = { id: 'u1', name: 'Avery Example', email: null };

const widget = (
  id: string,
  widgetId: string,
  name: string,
  runtime: 'native' | 'web',
) => ({
  id,
  appId: 'a1',
  appSlug: 'garden-desk',
  appName: 'Garden desk',
  widgetId,
  name,
  defaultSize: { w: 4, h: 2 },
  supportedSizes: [],
  runtime,
});

/** Each breakpoint gives the counter other units. */
const DASHBOARDS: Record<string, unknown> = {
  d1: {
    dashboard: {
      id: 'd1',
      name: 'Garden',
      pinned: true,
      autoRefreshSeconds: 0,
    },
    revision: 2,
    widgets: [
      {
        ...widget('p1', 'counter', 'Counter', 'native'),
        reservedShortcuts: ['mod+k'],
      },
      widget('p2', 'harvest', 'Harvest', 'web'),
    ],
    layouts: {
      desktop: [
        { id: 'p1', x: 0, y: 0, w: 6, h: 3 },
        { id: 'p2', x: 6, y: 0, w: 4, h: 2 },
      ],
      tablet: [
        { id: 'p1', x: 0, y: 0, w: 5, h: 3 },
        { id: 'p2', x: 0, y: 3, w: 4, h: 2 },
      ],
      mobile: [
        { id: 'p1', x: 0, y: 0, w: 4, h: 2 },
        { id: 'p2', x: 0, y: 2, w: 4, h: 2 },
      ],
    },
  },
  d2: {
    dashboard: {
      id: 'd2',
      name: 'Greenhouse',
      pinned: true,
      autoRefreshSeconds: 0,
    },
    revision: 1,
    widgets: [widget('p3', 'harvest', 'Harvest', 'web')],
    layouts: { desktop: [{ id: 'p3', x: 0, y: 0, w: 4, h: 2 }] },
  },
};

/** The second dashboard with two widgets of its own. */
const SECOND = {
  ...(DASHBOARDS.d2 as object),
  widgets: [
    widget('p4', 'sprouts', 'Sprouts', 'web'),
    widget('p5', 'seeds', 'Seeds', 'web'),
  ],
  layouts: {
    mobile: [
      { id: 'p4', x: 0, y: 2, w: 4, h: 2 },
      { id: 'p5', x: 0, y: 0, w: 4, h: 2 },
    ],
  },
};

const APPS = [
  {
    id: 'a1',
    slug: 'garden-desk',
    name: 'Garden desk',
    status: 'deployed',
    updatedAt: '2026-12-07T09:00:00.000Z',
    view: { currentVersion: 1, capabilities: ['frontend'] },
  },
  {
    id: 'a2',
    slug: 'seed-swap',
    name: 'Seed swap',
    status: 'deployed',
    updatedAt: '2026-12-07T08:00:00.000Z',
    view: { currentVersion: 4, capabilities: ['frontend'] },
  },
];

type Instance = {
  /** `null`: `CreateHandoff` fails. */
  handoff: boolean;
  /** Seconds between automatic refreshes of the first dashboard. */
  every: number;
  /** Only the first dashboard. */
  one: boolean;
  /** Harvest (`p2`) is a native widget: its App was deployed again. */
  harvestNative: boolean;
  /** What `GetDashboard` says of how Harvest (`p2`) runs, when set: a kind
   * this UI does not know, or nothing (`null`), as an older instance. */
  harvestRuntime?: string | null;
  /** The second dashboard's name. */
  secondName: string;
  /** The second dashboard has two widgets of its own. */
  secondWidgets: boolean;
  /** The counter widget's name, and its App's. */
  counterName: string;
  appName: string;
  /** Reading the first dashboard fails. */
  firstFails: boolean;
  /** Reading the first dashboard takes this long, in milliseconds. */
  firstDelay: number;
  /** Reading the second dashboard fails. */
  secondFails: boolean;
  /** Reading the second dashboard takes this long, in milliseconds. */
  secondDelay: number;
  /** Listing the Apps takes this long, and fails while `appsFail`. */
  appsDelay: number;
  appsFail: boolean;
  /** Listing the pins fails, and takes this long, in milliseconds. */
  pinsFail: boolean;
  pinsDelay: number;
  pins: Pin[];
  /** What the event stream sends next. */
  events: string;
};

type Pin = {
  id: string;
  appId: string;
  appSlug: string;
  label: string;
  entryHash?: string;
  appStatus: string;
};

const BEDS: Pin = {
  id: 'n1',
  appId: 'a1',
  appSlug: 'garden-desk',
  label: 'Garden beds',
  entryHash: '/beds',
  appStatus: 'deployed',
};

function instance(settings: Partial<Instance> = {}) {
  const state: Instance = {
    handoff: true,
    every: 0,
    one: false,
    harvestNative: false,
    secondName: 'Greenhouse',
    secondWidgets: false,
    counterName: 'Counter',
    appName: 'Garden desk',
    firstFails: false,
    firstDelay: 0,
    secondFails: false,
    secondDelay: 0,
    appsDelay: 0,
    appsFail: false,
    pinsFail: false,
    pinsDelay: 0,
    pins: [BEDS],
    events: '',
    ...settings,
  };
  const summary = (id: string) => ({
    ...(DASHBOARDS[id] as { dashboard: Record<string, unknown> }).dashboard,
    ...(id === 'd1' ? { autoRefreshSeconds: state.every } : {}),
    ...(id === 'd2' ? { name: state.secondName } : {}),
  });
  const rpc = (method: string, body: Record<string, unknown>) => {
    switch (method) {
      case 'ListDashboards':
        return {
          dashboards: (state.one ? ['d1'] : ['d1', 'd2']).map(summary),
        };
      case 'GetDashboard': {
        const id = String(body.id);
        if (
          (id === 'd1' && state.firstFails) ||
          (id === 'd2' && state.secondFails)
        )
          return { status: 503, body: { code: 'unavailable' } };
        const detail = (
          id === 'd2' && state.secondWidgets ? SECOND : DASHBOARDS[id]
        ) as { widgets: { id: string; runtime: string }[] } | undefined;
        return detail
          ? {
              detail: {
                ...detail,
                widgets: detail.widgets.map((entry) => ({
                  ...entry,
                  appName: state.appName,
                  ...(entry.id === 'p2' && state.harvestNative
                    ? { runtime: 'native' }
                    : {}),
                  ...(entry.id === 'p2' && state.harvestRuntime !== undefined
                    ? { runtime: state.harvestRuntime ?? undefined }
                    : {}),
                  ...(entry.id === 'p1' ? { name: state.counterName } : {}),
                })),
                dashboard: summary(id),
              },
            }
          : { status: 404, body: { code: 'not_found' } };
      }
      case 'UpdateDashboard':
        state.every = Number(body.autoRefreshSeconds);
        return { dashboard: summary('d1') };
      case 'ListPins':
        if (state.pinsFail)
          return { status: 503, body: { code: 'unavailable' } };
        return { appPins: state.pins };
      case 'PinApp': {
        const app = APPS.find((entry) => entry.id === body.app);
        const pin: Pin = {
          id: `n${state.pins.length + 1}`,
          appId: app?.id ?? '',
          appSlug: app?.slug ?? '',
          label: app?.name ?? '',
          appStatus: 'deployed',
        };
        state.pins = [...state.pins, pin];
        return { pin, created: true };
      }
      case 'UpdateAppPin': {
        state.pins = state.pins.map((pin) =>
          pin.id === body.id ? { ...pin, ...(body as Partial<Pin>) } : pin,
        );
        return { pin: state.pins.find((pin) => pin.id === body.id) };
      }
      case 'ReorderAppPins':
        state.pins = (body.pinIds as string[]).flatMap((id) =>
          state.pins.filter((pin) => pin.id === id),
        );
        return { appPins: state.pins };
      case 'UnpinApp':
        state.pins = state.pins.filter((pin) => pin.id !== body.pinId);
        return {};
      case 'ListApps':
        return { resources: APPS };
      case 'GetApp': {
        const app = APPS.find((entry) => entry.id === body.id);
        return app
          ? {
              resource: {
                ...app,
                view: { ...app.view, frontend: { runtime: 'native' } },
              },
            }
          : { status: 404, body: { code: 'not_found' } };
      }
      case 'CreateHandoff':
        return state.handoff
          ? {
              url: `${ORIGIN}/api/auth/handoffs/consume`,
              ticket: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ',
              expiresAt: '2026-12-08T00:01:00.000Z',
              completionUrl: `${ORIGIN}/api/auth/handoffs/complete`,
            }
          : { status: 503, body: { code: 'unavailable' } };
      case 'ListSessions':
        return { sessions: [] };
      case 'GetModelCatalog':
        return { providers: [] };
      default:
        return { status: 501, body: { code: 'unimplemented' } };
    }
  };
  const network: OpenOptions['network'] = {
    [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => {
      const method = /\/hatch\.platform\.v1\.\w+\/(\w+)$/.exec(
        request.url,
      )?.[1];
      if (!method) return { status: 404, body: { code: 'not_found' } };
      const body = JSON.parse(request.body ?? '{}');
      if (method === 'ListApps')
        return {
          delay: state.appsDelay,
          ...(state.appsFail
            ? { status: 503, body: { code: 'unavailable' } }
            : { body: rpc(method, body) }),
        };
      const answer = rpc(method, body);
      const delay =
        method === 'ListPins'
          ? state.pinsDelay
          : method !== 'GetDashboard'
            ? 0
            : body.id === 'd1'
              ? state.firstDelay
              : body.id === 'd2'
                ? state.secondDelay
                : 0;
      return 'status' in answer
        ? { ...(answer as StubResponse), delay }
        : { body: answer, delay };
    },
    [`GET ${ORIGIN}/api/events`]: (): StubResponse => {
      const body = state.events;
      state.events = '';
      return { headers: { 'content-type': 'text/event-stream' }, body };
    },
    [`GET ${ORIGIN}/*`]: (): StubResponse => ({
      status: 404,
      body: 'Not found',
    }),
  };
  return { state, network };
}

const ALL = ['apps.open', 'apps.attach', 'apps.close', 'widgets'];

function host(
  capabilities: string[] = ALL,
  handlers: Record<string, unknown> = {},
): OpenOptions['host'] {
  let sessions = 0;
  return {
    handlers: {
      'hatch.host.hello': {
        contract: { min: 1, max: 1 },
        host: { name: 'Test host', version: '1.2.0', platform: 'macos' },
        capabilities,
      },
      'hatch.host.session.get': { origin: ORIGIN, token: 't0k3n', user: USER },
      'hatch.host.session.expired': null,
      'hatch.host.apps.open': (data: unknown) => {
        const surface = (data as { surface: string }).surface;
        return {
          sessionId: `${surface === 'app' ? 's' : 'w'}${++sessions}`,
          presentation: 'embedded',
        };
      },
      'hatch.host.apps.attach': { attached: true },
      'hatch.host.apps.close': null,
      'hatch.host.widgets.units': null,
      'hatch.host.widgets.refresh': null,
      ...handlers,
    },
  };
}

const calls = (app: App, name: string) =>
  app.host.calls().filter((call) => call.name === `hatch.host.${name}`);
const posts = (app: App, name: string) =>
  app.host.posts().filter((post) => post.name === `hatch.host.${name}`);
const rpcs = (app: App, method: string) =>
  app.requests().filter((request) => request.url.endsWith(`/${method}`));
const widgetOpens = (app: App) =>
  calls(app, 'apps.open')
    .map((call) => call.data as Record<string, unknown>)
    .filter((data) => String(data.surface).startsWith('widget:'));

/** The Desk's tile of a pin: the sidebar, which comes first, has it too. */
const tile = (name: string) => `label:${name} >> nth=1`;

async function openDesk(options: OpenOptions): Promise<App> {
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1400,
    height: 900,
    ...options,
  });
  await app.waitFor('text:Counter');
  return app;
}

test('runs native widgets as host sessions at their units, refreshes them, and settles', async () => {
  const { network } = instance();
  const app = await openDesk({ network, host: host() });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  expect(widgetOpens(app)).toEqual([
    {
      appId: 'a1',
      slug: 'garden-desk',
      name: 'Garden desk',
      runtime: 'native',
      surface: 'widget:counter',
      route: '',
      reserved: ['mod+k'],
      widget: { instanceId: 'p1', units: { w: 6, h: 3 } },
    },
  ]);
  expect(calls(app, 'apps.attach')[0].data).toMatchObject({ sessionId: 'w1' });
  expect(app.shows('text:Starting')).toBe(true);
  await app.host.send('hatch.host.widgets.started', { sessionId: 'w1' });
  await app.waitUntil(() => !app.shows('text:Starting'));
  // It offers a refresh once it says it refreshes.
  expect(app.shows('label:Refresh Counter')).toBe(false);
  await app.host.send('hatch.host.widgets.refreshable', {
    sessionId: 'w1',
    supported: true,
  });
  await app.waitFor('label:Refresh Counter');
  await app.press('label:Refresh Counter');
  await app.waitUntil(() => posts(app, 'widgets.refresh').length === 1);
  expect(posts(app, 'widgets.refresh')[0].data).toMatchObject({
    sessionId: 'w1',
  });
  // Nothing more is read once the Desk shows. The shell's notification
  // events (`/api/events`) reconnect on their own and are not the Desk's.
  const reads = () =>
    app.requests().filter((request) => !request.url.endsWith('/api/events'))
      .length;
  const read = reads();
  await app.wait(1500);
  expect(reads()).toBe(read);
  // On another dashboard the counter is not wanted: its session ends.
  await app.press('label:Greenhouse');
  await app.waitUntil(() => calls(app, 'apps.close').length === 1);
  expect(calls(app, 'apps.close')[0].data).toEqual({ sessionId: 'w1' });
  expect(app.shows('text:Counter')).toBe(false);
});

test('says whether the app or the instance is too old for a widget', async () => {
  const newer = await openDesk({
    network: instance({ harvestRuntime: 'hologram' }).network,
    host: host(),
  });
  await newer.waitFor('text:Update the app to see this widget.');
  const older = await openDesk({
    network: instance({ harvestRuntime: null }).network,
    host: host(),
  });
  await older.waitFor('text:Update the instance to see this widget.');
  expect(older.shows('text:Update the app to see this widget.')).toBe(false);
});

test('stops native widgets a moment after the Desk leaves the screen', async () => {
  const { network } = instance();
  const app = await openDesk({ network, host: host(), clock: {} });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  // A quick look elsewhere keeps it running.
  await app.press('label:Apps');
  await app.clock?.runFor(1000);
  await app.press('label:Desk');
  await app.clock?.runFor(3000);
  expect(calls(app, 'apps.close')).toEqual([]);
  expect(widgetOpens(app)).toHaveLength(1);
  // Away for longer, it stops; the Apps section does not list it.
  await app.press('label:Apps');
  await app.waitFor('text:Seed swap');
  await app.clock?.runFor(1600);
  expect(calls(app, 'apps.close').map((call) => call.data)).toEqual([
    { sessionId: 'w1' },
  ]);
  expect(app.shows('label:Garden desk, Running')).toBe(false);
  // Back on the Desk, it runs again.
  await app.press('label:Desk');
  await app.waitUntil(() => widgetOpens(app).length === 2);
});

test("leads to all widgets from a phone's dashboard with one, and puts the pins beside them on an iPad held sideways", async () => {
  const { network } = instance({ one: true });
  const phone = await openDesk({
    network,
    host: host(),
    platform: 'ios',
    width: 390,
    height: 844,
  });
  await phone.press('text:All widgets');
  await phone.press('text:One at a time');
  await phone.waitFor('text:All widgets');
  for (const [width, height, beside] of [
    [1194, 834, true],
    [834, 1194, false],
  ] as const) {
    const pad = await openDesk({
      network: instance().network,
      host: host(),
      platform: 'ios',
      width,
      height,
    });
    await pad.waitFor('text:All widgets');
    const pin = pad.layout('text:Garden beds >> nth=1')!;
    expect(pin.y < pad.layout('text:All widgets')!.y).toBe(beside);
  }
});

test('keeps native widgets running on a phone under an App opened from Home', async () => {
  const { network } = instance();
  const app = await openDesk({
    network,
    host: host(),
    clock: {},
    platform: 'ios',
    width: 390,
    height: 844,
  });
  await app.waitUntil(() => widgetOpens(app).length === 1);
  await app.press('text:Garden beds');
  await app.waitUntil(() => calls(app, 'apps.open').length === 2);
  await app.clock?.runFor(5000);
  // A widget the App covers leads nowhere.
  await app.host.send('hatch.host.apps.navigate', {
    sessionId: 'w1',
    slug: 'seed-swap',
    route: '',
  });
  await app.clock?.runFor(1000);
  expect(calls(app, 'apps.open')).toHaveLength(2);
  // Back uncovers them as they were.
  await app.press('label:Back >> nth=0');
  await app.clock?.runFor(3000);
  expect(widgetOpens(app)).toHaveLength(1);
  // In the view they were in, also once the dashboard was read again.
  expect(
    calls(app, 'apps.attach').filter(
      (call) => (call.data as { sessionId: string }).sessionId === 'w1',
    ),
  ).toHaveLength(1);
  expect(calls(app, 'apps.close')).toEqual([]);
  // In another section they stop as ever.
  await app.press('label:Agent');
  await app.clock?.runFor(1600);
  expect(calls(app, 'apps.close').map((call) => call.data)).toEqual([
    { sessionId: 'w1' },
  ]);
});

test("puts the widgets and the pins on either side of a phone's fold, and keeps both as it folds", async () => {
  for (const right of [84, 0]) {
    const { network } = instance();
    const app = await open('./main.tsx', {
      platform: 'ios',
      width: 466,
      height: 678,
      // The insets of an iPhone Duo; none, as before they are known.
      safeArea: { right, bottom: 34 },
      network,
      host: host([...ALL, 'window']),
    });
    await app.waitUntil(() => widgetOpens(app).length === 1);
    const view = () => {
      const [attach] = calls(app, 'apps.attach');
      return app.layout(`id:${(attach.data as { viewId: string }).viewId}`)!;
    };
    const pin = () => app.layout('text:Garden beds')!;
    await app.waitUntil(
      () => calls(app, 'apps.attach').length === 1 && view() !== null,
    );
    expect(pin().y).toBeGreaterThan(view().y + view().height);
    await app.setViewport(951, 669);
    await app.host.send('hatch.host.window.changed', {
      folds: [
        {
          orientation: 'vertical',
          bounds: { x: 455.5, y: 0, width: 40, height: 669 },
          state: 'flat',
          occludes: false,
        },
      ],
    });
    await app.waitUntil(() => pin().x > 495);
    expect(pin().y).toBeLessThan(view().y);
    expect(view().x + view().width).toBeLessThanOrEqual(455.5);
    await app.host.send('hatch.host.window.changed', { folds: [] });
    await app.setViewport(466, 678);
    await app.waitUntil(() => pin().x < 466);
    // The widget ran on, in the view it was in.
    expect(widgetOpens(app)).toHaveLength(1);
    expect(calls(app, 'apps.attach')).toHaveLength(1);
  }
});

test("stops native widgets while an App's details cover the Desk, and runs them again on the way back", async () => {
  const { network } = instance();
  const app = await openDesk({ network, host: host(), clock: {} });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  await app.rightClick(tile('Garden beds'));
  await app.press('label:App details');
  await app.waitFor('text:a1');
  await app.clock?.runFor(1600);
  expect(calls(app, 'apps.close').map((call) => call.data)).toEqual([
    { sessionId: 'w1' },
  ]);
  await app.back();
  await app.waitUntil(() => widgetOpens(app).length === 2);
  await app.clock?.runFor(3000);
  expect(widgetOpens(app)).toHaveLength(2);
  expect(calls(app, 'apps.close')).toHaveLength(1);
});

test('unpins a pinned App from its tile on a phone', async () => {
  const { network } = instance();
  const app = await open('./main.tsx', {
    platform: 'ios',
    network,
    host: host(),
  });
  await app.waitFor('label:Garden beds');
  await app.longPress('label:Garden beds');
  await app.press('label:Unpin');
  await app.waitUntil(() => rpcs(app, 'UnpinApp').length === 1);
  expect(JSON.parse(rpcs(app, 'UnpinApp')[0].body ?? '{}')).toEqual({
    pinId: 'n1',
  });
});

test('stops native widgets a moment after the app goes to the background', async () => {
  const { network } = instance();
  const app = await openDesk({ network, host: host(), clock: {} });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  await app.setLifecycle('background');
  await app.clock?.runFor(1600);
  expect(calls(app, 'apps.close').map((call) => call.data)).toEqual([
    { sessionId: 'w1' },
  ]);
  await app.setLifecycle('active');
  await app.waitUntil(() => widgetOpens(app).length === 2);
  // Nor does anyone see them under an App that fills the screen.
  await app.host.send('hatch.host.covered', { covered: true });
  await app.clock?.runFor(1600);
  expect(calls(app, 'apps.close')).toHaveLength(2);
  await app.host.send('hatch.host.covered', { covered: false });
  await app.waitUntil(() => widgetOpens(app).length === 3);
});

test('names a widget card as its widget and App are named now', async () => {
  const { state, network } = instance();
  const app = await openDesk({ network, host: host() });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  state.counterName = 'Tally';
  state.appName = 'Garden board';
  await app.press('label:Refresh widgets');
  await app.waitFor('text:Tally');
  expect(app.shows('text:Counter')).toBe(false);
  expect(app.shows('label:Open Garden board')).toBe(true);
  // The same session: the card was not made again.
  expect(widgetOpens(app)).toHaveLength(1);
});

test('shows a dashboard loading after another failed to load', async () => {
  const { network } = instance({ firstFails: true, secondDelay: 5000 });
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1400,
    height: 900,
    network,
    host: host(),
    clock: {},
  });
  await app.waitFor('text:Could not load this dashboard');
  await app.press('label:Greenhouse');
  await app.clock?.runFor(100);
  expect(app.shows('text:Could not load this dashboard')).toBe(false);
  expect(app.shows('label:Loading')).toBe(true);
  await app.clock?.runFor(5000);
  await app.waitFor('text:Harvest');
});

test('keeps a dashboard failure when another dashboard answers late', async () => {
  const { network } = instance({ firstDelay: 5000, secondFails: true });
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1400,
    height: 900,
    network,
    host: host(),
    clock: {},
  });
  await app.waitFor('label:Greenhouse');
  await app.press('label:Greenhouse');
  await app.clock?.runFor(100);
  expect(app.shows('text:Could not load this dashboard')).toBe(true);
  // The first dashboard's answer comes after the second one failed.
  await app.clock?.runFor(5000);
  expect(rpcs(app, 'GetDashboard').length).toBe(3);
  expect(app.shows('text:Could not load this dashboard')).toBe(true);
});

test('shows a dashboard loading, not its last failure, as it is read again', async () => {
  const { state, network } = instance({ firstFails: true, firstDelay: 2000 });
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1400,
    height: 900,
    network,
    host: host(),
    clock: {},
  });
  await app.clock?.runFor(2100);
  expect(app.shows('text:Could not load this dashboard')).toBe(true);
  await app.press('label:Greenhouse');
  await app.clock?.runFor(100);
  expect(app.shows('text:Harvest')).toBe(true);
  // Back to the first: read again, it shows loading until it answers.
  state.firstFails = false;
  await app.press('label:Garden');
  await app.clock?.runFor(100);
  expect(app.shows('text:Could not load this dashboard')).toBe(false);
  expect(app.shows('label:Loading')).toBe(true);
  await app.clock?.runFor(2000);
  expect(app.shows('text:Counter')).toBe(true);
});

test('offers no App to pin while the pins are read', async () => {
  const { network } = instance({ pinsDelay: 2000 });
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1400,
    height: 900,
    network,
    host: host(),
    clock: {},
  });
  await app.clock?.runFor(100);
  await app.press('label:Pin an App');
  await app.clock?.runFor(100);
  const sheet = () => {
    const texts = app.texts();
    return texts.slice(texts.indexOf('Pin an App'));
  };
  expect(sheet()).not.toContain('Seed swap');
  expect(sheet()).not.toContain('Garden desk');
  expect(app.count('label:Loading') > 0).toBe(true);
  await app.clock?.runFor(2000);
  // Garden desk is pinned: only once more.
  const offered = sheet();
  const again = offered.indexOf('Pin once more');
  expect(offered.indexOf('Seed swap')).toBeLessThan(again);
  expect(offered.indexOf('Garden desk')).toBeGreaterThan(again);
});

test('lists the Apps to pin once they are read, or why they are not', async () => {
  const { state, network } = instance({ appsFail: true, appsDelay: 5000 });
  const app = await openDesk({ network, host: host(), clock: {} });
  await app.press('label:Pin an App');
  await app.waitFor('text:Pinned Apps show here and in your other Hatch apps.');
  expect(app.shows('text:Every App is pinned.')).toBe(false);
  expect(app.shows('label:Loading')).toBe(true);
  await app.clock?.runFor(5000);
  await app.waitFor('text:Could not load the Apps to pin');
  expect(app.shows('text:Every App is pinned.')).toBe(false);
  state.appsFail = false;
  await app.press('text:Try again');
  await app.waitFor('text:Seed swap');
});

// Without the pins, the sheet cannot tell which Apps are pinned already.
test('offers no App to pin until the pins are read', async () => {
  const { state, network } = instance({ pinsFail: true });
  const app = await openDesk({ network, host: host() });
  await app.waitFor('text:Could not load your pinned Apps');
  await app.press('label:Pin an App');
  await app.waitFor('text:Could not load the Apps to pin');
  expect(app.shows('text:Seed swap')).toBe(false);
  state.pinsFail = false;
  await app.press('text:Try again >> nth=0');
  await app.waitFor('text:Seed swap');
  // Garden desk is pinned: only once more.
  const texts = app.texts();
  expect(texts.lastIndexOf('Garden desk')).toBeGreaterThan(
    texts.indexOf('Pin once more'),
  );
});

test('shows why a widget stopped, and starts it again', async () => {
  const { network } = instance();
  const app = await openDesk({ network, host: host() });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  // An App's session ending is not the widget's.
  await app.host.send('hatch.host.apps.closed', {
    sessionId: 's9',
    reason: 'crashed',
  });
  await app.host.send('hatch.host.apps.closed', {
    sessionId: 'w1',
    reason: 'crashed',
  });
  await app.waitFor('text:This widget stopped unexpectedly.');
  await app.press('text:Try again');
  await app.waitUntil(() => calls(app, 'apps.attach').length === 2);
  expect(widgetOpens(app)).toHaveLength(2);
  expect(calls(app, 'apps.attach')[1].data).toMatchObject({ sessionId: 'w2' });
});

test('says that too many widgets run when the host refuses one more', async () => {
  const { network } = instance();
  const app = await openDesk({
    network,
    host: host(ALL, {
      'hatch.host.apps.open': {
        error: { code: 'too_many', message: 'At most 12 widgets.' },
      },
    }),
  });
  await app.waitFor(
    'text:Too many widgets for this device. Remove one to see this.',
  );
  expect(app.shows('text:Try again')).toBe(true);
});

test('runs no native widget on a host without widgets', async () => {
  const { network } = instance();
  const app = await openDesk({
    network,
    host: host(['apps.open', 'apps.attach', 'apps.close']),
  });
  await app.waitFor('text:Not shown on this device');
  expect(widgetOpens(app)).toEqual([]);
});

test('gives native widgets the units of the width on show', async () => {
  for (const [platform, width, units] of [
    ['ios', 390, { w: 4, h: 2 }],
    // A tablet's, in a column of their own beside the pinned Apps.
    ['ios', 1024, { w: 4, h: 2 }],
    ['macos', 1400, { w: 6, h: 3 }],
    // The column beside the widgets comes once they keep their desktop
    // layout with it: not here yet, and there from the next width on.
    ['macos', 1600, { w: 6, h: 3 }],
    ['macos', 1680, { w: 6, h: 3 }],
  ] as const) {
    const { network } = instance();
    const app = await openDesk({
      platform,
      width,
      height: 900,
      network,
      host: host(),
    });
    await app.waitUntil(() => widgetOpens(app).length === 1);
    await app.wait(300);
    // The units it opened with, or the last the host was given since.
    const last = () =>
      (posts(app, 'widgets.units').at(-1)?.data as { units?: unknown })
        ?.units ?? (widgetOpens(app)[0].widget as { units: unknown }).units;
    expect({ width, units: last() }).toEqual({ width, units });
  }
});

test('signs web widgets in once, again only after a failure', async () => {
  const { state, network } = instance({ handoff: false, one: true });
  const app = await openDesk({ network, host: host() });
  await app.waitFor('text:Could not load this widget.');
  state.handoff = true;
  await app.press('text:Try again');
  await app.waitUntil(() => rpcs(app, 'CreateHandoff').length === 2);
  await app.waitUntil(() => !app.shows('text:Could not load this widget.'));
  // A refresh reads the dashboard again, and keeps its web views.
  const reads = rpcs(app, 'GetDashboard').length;
  await app.press('label:Refresh widgets');
  await app.waitUntil(() => rpcs(app, 'GetDashboard').length > reads);
  await app.wait(500);
  expect(rpcs(app, 'CreateHandoff')).toHaveLength(2);
});

// A new web view keeps no website data (`incognito`), so the cookie of an
// earlier sign-in is gone: a web widget made again signs in again.
test('signs a web widget in again when its web view is made again', async () => {
  const { network } = instance();
  const app = await openDesk({ network, host: host() });
  await app.waitUntil(() => rpcs(app, 'CreateHandoff').length === 1);
  await app.press('label:Greenhouse');
  await app.waitUntil(() => rpcs(app, 'CreateHandoff').length === 2);
  await app.press('label:Garden');
  await app.waitUntil(() => rpcs(app, 'CreateHandoff').length === 3);
  await app.wait(500);
  expect(rpcs(app, 'CreateHandoff')).toHaveLength(3);
});

// A placement keeps its id when its App is deployed again with the
// widget drawn another way: its card follows.
test('shows a widget its new way when its App draws it another way', async () => {
  const { state, network } = instance();
  const app = await openDesk({ network, host: host() });
  await app.waitUntil(() => rpcs(app, 'CreateHandoff').length === 1);
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  state.harvestNative = true;
  await app.press('label:Refresh widgets');
  await app.waitUntil(() => widgetOpens(app).length === 2);
  const harvest = calls(app, 'apps.open').findIndex(
    (call) =>
      (call.data as { widget?: { instanceId?: string } }).widget?.instanceId ===
      'p2',
  );
  expect(harvest).toBeGreaterThan(-1);
  // Its card shows the new session: the host attaches it there.
  await app.waitUntil(() => calls(app, 'apps.attach').length === 2);
  expect(calls(app, 'apps.attach')[1].data).toMatchObject({
    sessionId: `w${harvest + 1}`,
  });
});

test('opens an App the Desk asks for when the Apps list is filtered', async () => {
  const { network } = instance();
  const app = await openDesk({ network, host: host() });
  await app.press('label:Apps');
  await app.type('label:Search Apps', 'seed');
  await app.waitUntil(() => !app.shows('text:Garden desk'));
  await app.press('label:Desk');
  await app.press(tile('Garden beds'));
  await app.waitUntil(() =>
    calls(app, 'apps.attach').some((call) =>
      (call.data as { sessionId: string }).sessionId.startsWith('s'),
    ),
  );
  expect(app.value('label:Search Apps')).toBe('');
});

test('ends widget sessions at sign-out, and starts them after sign-in', async () => {
  const { network } = instance();
  const app = await openDesk({ network, host: host() });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  await app.host.send('hatch.host.session.changed', null);
  await app.waitUntil(() => calls(app, 'apps.close').length === 1);
  expect(calls(app, 'apps.close')[0].data).toEqual({ sessionId: 'w1' });
  await app.waitFor(
    'text:Sign in to your Hatch instance in the app to see your chats.',
  );
  await app.host.send('hatch.host.session.changed', {
    origin: ORIGIN,
    token: 'n3w',
    user: USER,
  });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 2);
  expect(widgetOpens(app)).toHaveLength(2);
});

// The runtime's `Intl` writes units in English whatever the language.
test("names refresh intervals in the user's language", async () => {
  const { network } = instance();
  const app = await openDesk({ network, host: host(), locale: 'zh-CN' });
  await app.press('label:自动刷新');
  for (const text of ['每 5 秒', '每 1 分钟', '每 1 小时'])
    expect({ text, shown: app.shows(`text:${text}`) }).toEqual({
      text,
      shown: true,
    });
});

// A long dashboard name stays on the screen, cut short, with the other
// actions beside it.
test("keeps a phone's Desk scrolled to its top as the dashboard changes", async () => {
  const { network } = instance();
  const app = await open('./main.tsx', {
    platform: 'ios',
    width: 390,
    height: 560,
    network,
    host: host(),
  });
  await app.waitFor('text:Counter');
  // The dots sit below the fold; the page around them stays at its top,
  // its first widget under the greeting.
  const top = (name: string) => app.layout(`text:${name}`)?.y;
  const before = top('Counter');
  if (before === undefined) throw new Error('no widget');
  expect(before > 0).toBe(true);
  await app.press('label:Garden >> nth=0');
  await app.press('text:Greenhouse');
  await app.waitFor('text:Harvest');
  await app.wait(500);
  expect(top('Harvest')).toBe(before);
});

test('keeps a long dashboard name in the bar on a phone', async () => {
  const long = 'Long-running greenhouse irrigation overview';
  const { state, network } = instance();
  state.secondName = long;
  const app = await openDesk({
    network,
    host: host(),
    platform: 'ios',
    width: 390,
    height: 844,
  });
  await app.press('label:Garden >> nth=0');
  await app.press(`text:${long}`);
  await app.waitFor(`label:${long} >> nth=0`);
  const menu = app.layout(`label:${long} >> nth=0`);
  const refresh = app.layout('label:Refresh widgets');
  expect({
    menuEnd: (menu?.x ?? 0) + (menu?.width ?? 0) <= 390,
    refreshStart: (refresh?.x ?? -1) >= 0,
  }).toEqual({ menuEnd: true, refreshStart: true });
});

test('sets how often the dashboard refreshes, and refreshes its widgets then', async () => {
  const { network } = instance();
  const app = await openDesk({ network, host: host(), clock: {} });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  await app.host.send('hatch.host.widgets.started', { sessionId: 'w1' });
  await app.host.send('hatch.host.widgets.refreshable', {
    sessionId: 'w1',
    supported: true,
  });
  await app.press('label:Refresh automatically');
  await app.press('text:Every 5 sec');
  await app.waitUntil(() => rpcs(app, 'UpdateDashboard').length === 1);
  expect(JSON.parse(rpcs(app, 'UpdateDashboard')[0].body ?? '{}')).toEqual({
    id: 'd1',
    autoRefreshSeconds: 5,
  });
  await app.waitFor('label:Every 5 sec');
  await app.clock?.runFor(5000);
  await app.waitUntil(() => posts(app, 'widgets.refresh').length === 1);
});

test('brings a pinned App that runs in a window of its own to the front', async () => {
  const { network } = instance();
  let sessions = 0;
  const app = await openDesk({
    network,
    host: host(ALL, {
      'hatch.host.apps.open': (data: unknown) =>
        (data as { surface: string }).surface === 'app'
          ? { sessionId: 's1', presentation: 'external' }
          : { sessionId: `w${++sessions}`, presentation: 'embedded' },
    }),
  });
  const appOpens = () =>
    calls(app, 'apps.open').filter(
      (call) => (call.data as { surface: string }).surface === 'app',
    );
  await app.waitFor('text:Garden beds');
  await app.press(tile('Garden beds'));
  await app.waitUntil(() => appOpens().length === 1);
  await app.waitFor('text:Show again');
  await app.press('label:Desk');
  await app.press(tile('Garden beds'));
  await app.waitUntil(() => appOpens().length === 2);
});

test('opens a pinned App, an App a widget asked for, and pins another', async () => {
  const { network } = instance();
  const app = await openDesk({ network, host: host() });
  await app.waitFor('text:Garden beds');
  await app.press(tile('Garden beds'));
  await app.waitUntil(() =>
    calls(app, 'apps.open').some(
      (call) => (call.data as { surface: string }).surface === 'app',
    ),
  );
  expect(
    calls(app, 'apps.open')
      .map((call) => call.data as Record<string, unknown>)
      .find((data) => data.surface === 'app'),
  ).toMatchObject({ appId: 'a1', slug: 'garden-desk', route: '/beds' });
  await app.waitUntil(() =>
    calls(app, 'apps.attach').some((call) =>
      (call.data as { sessionId: string }).sessionId.startsWith('s'),
    ),
  );
  // An App asks for another App at a route.
  await app.host.send('hatch.host.apps.navigate', {
    sessionId: 's2',
    slug: 'seed-swap',
    route: '/swap',
  });
  await app.waitUntil(() =>
    calls(app, 'apps.open').some(
      (call) => (call.data as { slug: string }).slug === 'seed-swap',
    ),
  );
  expect(
    calls(app, 'apps.open')
      .map((call) => call.data as Record<string, unknown>)
      .find((data) => data.slug === 'seed-swap'),
  ).toMatchObject({ appId: 'a2', surface: 'app', route: '/swap' });
  // Pin Seed swap from the Desk.
  await app.press('label:Desk');
  await app.press('label:Pin an App');
  await app.press('text:Seed swap');
  await app.waitUntil(() => rpcs(app, 'PinApp').length === 1);
  expect(JSON.parse(rpcs(app, 'PinApp')[0].body ?? '{}')).toEqual({
    app: 'a2',
    ifAbsent: true,
  });
});

const bodies = (app: App, method: string) =>
  rpcs(app, method).map((request) => JSON.parse(request.body ?? '{}'));

/** The pins' names in the order they show: in the sidebar as on the Desk. */
const pinNames = (app: App, names: string[]) => {
  const shown = app.texts().filter((text) => names.includes(text));
  const tiles = shown.slice(names.length);
  expect(shown.slice(0, names.length)).toEqual(tiles);
  return tiles;
};

test('orders the pins from their menus and by dragging a tile', async () => {
  const names = ['Garden beds', 'Swaps', 'Tools'];
  const { network } = instance({
    pins: names.map((label, at) => ({
      ...BEDS,
      id: `n${at + 1}`,
      appId: `x${at + 1}`,
      label,
    })),
  });
  const app = await openDesk({ network, host: host() });
  await app.waitFor('text:Tools');
  await app.rightClick(tile('Tools'));
  expect(app.layout('label:Move forward')).toBeTruthy();
  await app.press('label:Move back');
  expect(pinNames(app, names)).toEqual(['Garden beds', 'Tools', 'Swaps']);
  const from = app.layout(tile('Garden beds'));
  const to = app.layout(tile('Swaps'));
  const across = (to?.x ?? 0) - (from?.x ?? 0);
  await app.drag(tile('Garden beds'), { x: across + 8 });
  expect(pinNames(app, names)).toEqual(['Tools', 'Swaps', 'Garden beds']);
  // On the near half of a tile: before it.
  await app.drag(tile('Garden beds'), { x: -across - 8 });
  expect(pinNames(app, names)).toEqual(['Garden beds', 'Tools', 'Swaps']);
  // Between two tiles, and past the last one of the row.
  await app.drag(tile('Garden beds'), { x: 0.75 * across });
  expect(pinNames(app, names)).toEqual(['Tools', 'Garden beds', 'Swaps']);
  await app.drag(tile('Tools'), { x: 1.75 * across });
  expect(pinNames(app, names)).toEqual(['Garden beds', 'Swaps', 'Tools']);
  // Beside itself it stays.
  await app.drag(tile('Swaps'), { x: across / 4 });
  expect(pinNames(app, names)).toEqual(['Garden beds', 'Swaps', 'Tools']);
  await app.waitUntil(() => rpcs(app, 'ReorderAppPins').length === 5);
  expect(bodies(app, 'ReorderAppPins')).toEqual([
    { pinIds: ['n1', 'n3', 'n2'] },
    { pinIds: ['n3', 'n2', 'n1'] },
    { pinIds: ['n1', 'n3', 'n2'] },
    { pinIds: ['n3', 'n1', 'n2'] },
    { pinIds: ['n1', 'n2', 'n3'] },
  ]);
});

test('pins an App once more, with a name and a page of its own', async () => {
  const { network } = instance();
  const app = await openDesk({ network, host: host() });
  await app.press('label:Pin an App');
  await app.waitFor('text:Pin once more');
  await app.press('label:Garden desk');
  await app.waitFor('text:Edit pin');
  expect(bodies(app, 'PinApp')).toEqual([{ app: 'a1' }]);
  await app.type('label:Name', ' tools');
  await app.type('label:Entry point', ' #/tools ');
  await app.press('text:Save');
  await app.waitUntil(() => !app.shows('text:Edit pin'));
  // Its page again, and nothing else.
  await app.rightClick(tile('Garden desk tools'));
  await app.press('label:Edit pin');
  await app.waitFor('text:Save');
  await app.clear('label:Entry point');
  await app.press('text:Save');
  await app.waitUntil(() => rpcs(app, 'UpdateAppPin').length === 2);
  expect(bodies(app, 'UpdateAppPin')).toEqual([
    { id: 'n2', label: 'Garden desk tools', entryHash: '/tools' },
    { id: 'n2', entryHash: '' },
  ]);
});

test('takes an App that runs to the page of one of its pins, and leaves it where it is for its only one', async () => {
  const home: Pin = { ...BEDS, id: 'n2', label: 'Garden home' };
  delete home.entryHash;
  const { state, network } = instance({ pins: [BEDS] });
  const app = await openDesk({
    network,
    clock: {},
    host: host([...ALL, 'apps.route'], { 'hatch.host.apps.navigate': null }),
  });
  const opened = () =>
    calls(app, 'apps.open')
      .map((call) => call.data as { surface: string; route: string })
      .filter((data) => data.surface === 'app')
      .map((data) => data.route);
  await app.press(tile('Garden beds'));
  await app.waitUntil(() => opened().length === 1);
  await app.waitUntil(() =>
    calls(app, 'apps.attach').some((call) =>
      (call.data as { sessionId: string }).sessionId.startsWith('s'),
    ),
  );
  // The App went on to another page by itself.
  const session = calls(app, 'apps.attach').at(-1)?.data as
    | { sessionId: string }
    | undefined;
  await app.host.send('hatch.host.apps.route', {
    sessionId: session?.sessionId,
    route: '/tools',
  });
  await app.press('label:Desk');
  await app.press(tile('Garden beds'));
  await app.waitUntil(() => !app.shows('text:Counter'));
  expect(opened()).toEqual(['/beds']);
  // With a second pin, each is a page of the App.
  state.pins = [BEDS, home];
  state.events = `event: platform\ndata: ${JSON.stringify({ type: 'pins.updated' })}\n\n`;
  await app.press('label:Desk');
  await app.waitFor('label:Garden home');
  await app.press(tile('Garden beds'));
  await app.waitUntil(() => opened().length === 2);
  await app.press('label:Desk');
  await app.press(tile('Garden home'));
  await app.waitUntil(() => opened().length === 3);
  expect(opened()).toEqual(['/beds', '/beds', '']);
});

test('follows pins that change elsewhere, also the one being edited', async () => {
  const { state, network } = instance();
  const app = await openDesk({ network, clock: {}, host: host() });
  const changed = () => {
    state.events = `event: platform\ndata: ${JSON.stringify({ type: 'pins.updated' })}\n\n`;
  };
  await app.waitFor('text:Garden beds');
  state.pins = [{ ...BEDS, label: 'Beds' }];
  changed();
  await app.waitUntil(() => !app.shows('text:Garden beds'));
  await app.rightClick(tile('Beds'));
  await app.press('label:Edit pin');
  await app.waitFor('text:Save');
  state.pins = [];
  changed();
  await app.waitFor(
    'text:This pin was removed from the dock elsewhere, so there is nothing left to edit.',
  );
  expect(app.shows('label:Entry point')).toBe(false);
});

test("takes the Desk back to its home for a link to it, from an App's details", async () => {
  const { network } = instance();
  const app = await openDesk({ network, host: host([...ALL, 'links']) });
  await app.rightClick(tile('Garden beds'));
  await app.press('label:App details');
  await app.waitFor('text:a1');
  await app.host.send('hatch.host.link.open', { path: '/' });
  await app.waitUntil(() => !app.shows('text:a1'));
  expect(app.shows('text:Counter')).toBe(true);
});

test('shows the dashboard a link names', async () => {
  const { network } = instance();
  const app = await openDesk({ network, host: host([...ALL, 'links']) });
  await app.host.send('hatch.host.link.open', { path: '/dashboard/d2' });
  // Greenhouse holds Harvest only; the first dashboard's Counter goes.
  await app.waitUntil(() => !app.shows('text:Counter'));
  await app.waitFor('text:Harvest');
  expect(
    rpcs(app, 'GetDashboard').some((request) =>
      (request.body ?? '').includes('"d2"'),
    ),
  ).toBe(true);
});

test("draws a native widget's card in its App's own theme, not a web one's", async () => {
  const { network } = instance();
  const usual = network as Record<
    string,
    (request: StubRequest) => StubResponse
  >;
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 900,
    host: host([...ALL, 'theme', 'appThemes'], {
      'hatch.host.theme.shown': null,
    }),
    network: {
      [`GET ${ORIGIN}/api/theme/native*`]: {
        body: { theme: { cssVars: { light: { foreground: '#F0E0D0' } } } },
      },
      ...usual,
      [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse =>
        request.url.endsWith('/ListAppThemes')
          ? { body: { themes: [{ appId: 'a1' }] } }
          : usual[`POST ${ORIGIN}/*`](request),
    },
  });
  const ink = (text: string) =>
    app.spanStyle(text).color.slice(0, 7).toUpperCase();
  await app.waitFor('text:Counter');
  await app.waitUntil(() => ink('text:Counter') === '#F0E0D0');
  expect(ink('text:Harvest')).not.toBe('#F0E0D0');
});

test('names the tab after the dashboard that shows', async () => {
  let title = '';
  const app = await openDesk({
    network: instance({ secondWidgets: true }).network,
    platform: 'web',
    host: host(ALL, {
      'hatch.nav.setTitle': (data: unknown) => {
        title = (data as { title: string }).title;
        return {};
      },
    }),
  });
  await app.waitUntil(() => title === 'Garden');
  await app.press('label:Garden, switch dashboard');
  await app.press('text:Greenhouse');
  await app.waitUntil(() => title === 'Greenhouse');
});

test('shows a widget a page on a phone in a browser, and all when asked', async () => {
  const { network } = instance({ secondWidgets: true });
  const phone = { network, platform: 'web', width: 390, height: 844 } as const;
  const app = await openDesk({ ...phone, host: host() });
  const left = (name: string) => app.layout(`text:${name}`)!.x;
  const onShow = (name: string) => left(name) >= 0 && left(name) < 390;
  const page = (index: number, name: string) =>
    `label:Widget ${index} of 2: ${name} from Garden desk`;
  await app.waitFor(`${page(2, 'Harvest')} >> nth=0`);
  expect([onShow('Counter'), onShow('Harvest')]).toEqual([true, false]);
  // One row of dots: the title's menu has the dashboards.
  expect(app.shows('label:Greenhouse')).toBe(false);
  await app.press(`${page(2, 'Harvest')} >> nth=1`);
  await app.waitUntil(() => onShow('Harvest') && !onShow('Counter'));
  // The keyboard goes on into the next widget: its page is the one on show.
  const current = (index: number, name: string) =>
    app.accessibility(`${page(index, name)} >> nth=1`)?.selected;
  await app.press(`${page(1, 'Counter')} >> nth=1`);
  await app.waitUntil(() => onShow('Counter') && !onShow('Harvest'));
  for (let step = 0; step < 20 && !current(2, 'Harvest'); step += 1)
    await app.keyboard.press('tab');
  expect(current(2, 'Harvest')).toBe(true);
  await app.waitUntil(() => onShow('Harvest') && !onShow('Counter'));
  // Widgets are not made again as the pages go by.
  expect(widgetOpens(app)).toHaveLength(1);

  // Another dashboard starts at its first widget, the one at the top.
  await app.press('label:Garden >> nth=0');
  await app.press('text:Greenhouse');
  await app.waitFor('text:Seeds');
  await app.waitFor(`${page(1, 'Seeds')} >> nth=0`);
  await app.waitUntil(() => onShow('Seeds'));
  expect(onShow('Sprouts')).toBe(false);

  await app.press('label:All widgets');
  await app.waitUntil(() => onShow('Sprouts') && onShow('Seeds'));
  // This device keeps it.
  const again = await openDesk({
    ...phone,
    host: host(),
    storage: app.storage(),
  });
  await again.waitFor('label:One at a time');
  // Its widgets started once, in the column.
  expect(widgetOpens(again)).toHaveLength(1);
  await again.press('label:One at a time');
  await again.waitFor('label:All widgets');

  // The phone apps show them so too.
  const native = await openDesk({ ...phone, platform: 'ios', host: host() });
  await native.waitFor('label:All widgets');
});
