/**
 * What the lists of Apps and the Desk offer beyond opening an App: the order
 * and the archived Apps, an App without a page, pins and the Agent from an
 * App's menu, the first steps on a Desk with nothing to show, and the warning
 * while no Agent Runner is connected.
 */
import { expect, open, test } from 'nsh/test';
import type { App, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';
const NOW = Date.parse('2026-12-20T12:00:00.000Z');

const appOf = (
  id: string,
  name: string,
  updatedAt: string,
  more: { status?: string; description?: string; can?: string[] } = {},
) => ({
  id,
  slug: name.toLowerCase().replaceAll(' ', '-'),
  name,
  status: more.status ?? 'deployed',
  description: more.description,
  updatedAt,
  view: { currentVersion: 1, capabilities: more.can ?? ['frontend'] },
});
const APPS = [
  appOf('a1', 'Beds', '2026-12-18T09:00:00.000Z'),
  appOf('a2', 'Compost', '2026-12-20T09:00:00.000Z', {
    description: 'When to turn the heap',
  }),
  appOf('a3', 'Allotment', '2026-10-01T09:00:00.000Z'),
  appOf('a4', 'Old plot', '2026-12-19T09:00:00.000Z', { status: 'archived' }),
];
const JOBS = appOf('a5', 'Night jobs', '2026-12-20T09:00:00.000Z', {
  can: ['backend', 'tasks'],
});
const WIDGET = {
  appId: 'a1',
  appSlug: 'beds',
  appName: 'Beds',
  widgetId: 'today',
  name: 'Today',
  runtime: 'web',
  defaultSize: { w: 4, h: 3 },
  supportedSizes: [],
};

type State = {
  /** `null`: the read fails. */
  apps: unknown[] | null;
  pins: { id: string; appId: string }[];
  dashboards: unknown[];
  widgets: unknown[];
  /** `null`: the read fails. */
  runner: string | null;
};

async function start(
  change: Partial<State> = {},
  platform: 'macos' | 'android' = 'macos',
) {
  const dashboard = { id: 'd1', name: 'Garden', pinned: true };
  const state: State = {
    apps: APPS,
    pins: [],
    dashboards: [dashboard],
    widgets: [WIDGET],
    runner: 'connected',
    ...change,
  };
  const rpc = (method: string, body: { app?: string }): unknown => {
    switch (method) {
      case 'ListApps':
        return state.apps ? { resources: state.apps } : undefined;
      case 'ListPins':
        return {
          appPins: state.pins.map((pin) => ({
            ...pin,
            appSlug: 'beds',
            label: 'Beds',
            appStatus: 'deployed',
          })),
        };
      case 'PinApp': {
        const pin = { id: 'p9', appId: body.app ?? '' };
        state.pins = [...state.pins, pin];
        return { pin: { ...pin, appSlug: 'beds', label: 'Beds' } };
      }
      case 'UnpinApp':
        state.pins = state.pins.filter((pin) => pin.appId !== body.app);
        return {};
      case 'ListDashboards':
        return { dashboards: state.dashboards };
      case 'GetDashboard':
        return {
          detail: {
            dashboard,
            revision: 1,
            layouts: { desktop: [], tablet: [], mobile: [] },
            widgets: [],
          },
        };
      case 'ListAvailableWidgets':
        return { widgets: state.widgets };
      case 'GetAgentRunnerStatus':
        return state.runner ? { state: state.runner } : undefined;
      case 'ListSessions':
        return { sessions: [] };
      case 'GetModelCatalog':
        return {
          providers: [{ id: 'p1', models: [{ modelId: 'm1' }] }],
          defaultModel: { providerId: 'p1', modelId: 'm1' },
        };
      default:
        return undefined;
    }
  };
  const app = await open('./main.tsx', {
    platform,
    ...(platform === 'macos'
      ? { width: 1300, height: 900 }
      : { width: 400, height: 860 }),
    clock: { time: NOW },
    network: {
      [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => {
        const body = rpc(
          request.url.split('/').pop() ?? '',
          JSON.parse(request.body ?? '{}'),
        );
        return body
          ? { body }
          : { status: 404, body: { code: 'not_found', message: 'None.' } };
      },
      [`GET ${ORIGIN}/*`]: { status: 404, body: '' },
    },
    host: {
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Test host', version: '1.2.0', platform },
          capabilities: ['apps.open', 'apps.attach', 'apps.close', 'url.open'],
        },
        'hatch.host.session.get': {
          origin: ORIGIN,
          token: 't0k3n',
          user: { id: 'u1', name: 'Avery Example', email: null },
        },
        'hatch.host.session.expired': null,
        'hatch.host.apps.open': { sessionId: 's1', presentation: 'embedded' },
        'hatch.host.apps.attach': { attached: true },
        'hatch.host.apps.close': null,
        'hatch.host.url.open': { opened: true },
      },
    },
  });
  return { app, state };
}

async function apps(list: { name: string }[] = APPS) {
  const started = await start({ apps: list });
  await started.app.waitFor('label:Apps');
  await started.app.press('label:Apps');
  await started.app.waitFor(`text:${list[0].name}`);
  return started;
}

/** What the list reads, of these. */
const listed = (app: App, words: string[]) =>
  app.texts().filter((text) => words.includes(text));
const NAMES = APPS.map((entry) => entry.name);
const calls = (app: App, name: string) =>
  app.host.calls().filter((call) => call.name === `hatch.host.${name}`);
const reads = (app: App) =>
  app.requests().filter((request) => request.url.endsWith('/ListPins')).length;
const typed = (app: App) => app.value('label:Message') ?? '';

test('orders the Apps by name or by their last change, archived ones last', async () => {
  const { app } = await apps();
  expect(listed(app, [...NAMES, 'Archived'])).toEqual([
    'Allotment',
    'Beds',
    'Compost',
    'Archived',
    'Old plot',
  ]);
  await app.press('label:Order');
  await app.waitFor('text:Last changed');
  await app.press('text:Last changed');
  await app.waitFor('text:Earlier');
  expect(
    listed(app, [...NAMES, 'Archived', 'Today', 'This week', 'Earlier']),
  ).toEqual([
    'Today',
    'Compost',
    'This week',
    'Beds',
    'Earlier',
    'Allotment',
    'Archived',
    'Old plot',
  ]);
  await app.type('label:Search Apps', 'heap');
  await app.waitUntil(() => !app.shows('text:Beds'));
  expect(listed(app, NAMES)).toEqual(['Compost']);
});

test('says why an archived App or one without a page does not open', async () => {
  const { app } = await apps([...APPS, JOBS]);
  await app.press('text:Old plot');
  await app.waitFor('text:Old plot is archived');
  await app.press('text:Night jobs');
  await app.waitFor('text:Night jobs has no screen');
  await app.press('label:Open tasks');
  // What it lists is in `tasks.test.tsx`.
  await app.waitFor('text:Tasks');
  expect(calls(app, 'url.open')).toEqual([]);
  expect(calls(app, 'apps.open')).toEqual([]);
});

test('says that an App with only widgets shows on a dashboard', async () => {
  const { app } = await apps([
    appOf('a6', 'Weather', '2026-12-20T09:00:00.000Z', {
      can: ['widgets', 'backend'],
    }),
  ]);
  await app.press('text:Weather');
  await app.waitFor('text:It shows as widgets, on a dashboard.');
});

test('says why an App whose open failed cannot be opened any more', async () => {
  for (const [change, said] of [
    [{ status: 'archived' }, 'is archived'],
    [
      { view: { currentVersion: 2, capabilities: ['backend'] } },
      'has no screen',
    ],
  ] as const) {
    const { app, state } = await apps([APPS[0]]);
    const { name } = APPS[0];
    await app.press(`text:${name}`);
    await app.waitFor(`text:Could not open ${name}`);
    state.apps = [{ ...APPS[0], ...change }];
    await app.clock?.runFor(60_000);
    await app.waitFor(`text:${name} ${said}`);
    expect(app.shows('label:Try again')).toBe(false);
  }
});

test("pins an App from its menu, and takes the Agent's chat to it", async () => {
  const { app, state } = await apps();
  await app.longPress('text:Beds');
  await app.waitFor('text:Pin to the Desk');
  await app.press('text:Pin to the Desk');
  await app.waitFor('text:Pinned to the Desk');
  expect(state.pins.map((pin) => pin.appId)).toEqual(['a1']);

  // One more, made on another device while the user was elsewhere.
  state.pins = [...state.pins, { id: 'p2', appId: 'a1' }];
  const before = reads(app);
  await app.press('label:Agent');
  await app.press('label:Apps');
  await app.waitUntil(() => reads(app) > before);
  await app.longPress('text:Beds');
  await app.waitFor('text:Remove its 2 pins');
  await app.press('text:Remove its 2 pins');
  await app.waitFor('text:Unpinned');
  expect(state.pins).toEqual([]);

  await app.longPress('text:Beds');
  await app.waitFor('text:Continue with the Agent');
  await app.press('text:Continue with the Agent');
  await app.waitFor('text:What do you want to build?');
  await app.waitUntil(() => typed(app).includes('Beds'));
});

test('starts a user without Apps with the Agent, from the Desk', async () => {
  const { app } = await start({ apps: [APPS[3]], widgets: [] });
  await app.waitFor('text:Welcome to Hatch');
  expect(app.shows('text:Pinned Apps')).toBe(false);
  expect(app.shows('text:No widgets on this dashboard')).toBe(false);
  await app.press('text:A daily habit tracker');
  await app.waitFor('text:What do you want to build?');
  await app.waitUntil(() => typed(app) === 'A daily habit tracker');
});

test('asks the Agent for a widget where no App has one', async () => {
  const { app, state } = await start({ widgets: [] });
  await app.waitFor('text:No widgets to add yet');
  await app.press('label:Ask the Agent');
  await app.waitUntil(() => typed(app).startsWith('Add a dashboard widget'));
  state.widgets = [WIDGET];
  await app.press('label:Desk');
  await app.press('label:Refresh widgets');
  await app.waitFor('text:No widgets on this dashboard');
});

test('offers to add a widget when the Apps could not be read', async () => {
  const { app } = await start({ apps: null });
  await app.waitFor('text:No widgets on this dashboard');
  await app.waitFor('label:Add widgets');
});

test('says that no Runner is connected, until one is', async () => {
  const { app, state } = await start({ runner: 'offline' });
  await app.waitFor('label:Runner offline');
  await app.press('label:Runner offline');
  await app.waitFor(
    'text:Whether the Agent Runner service is online, which runners are connected, and the agent runs they are carrying. Refreshes every 5 seconds while open.',
  );
  // A read that fails says nothing about the Runner.
  state.runner = null;
  await app.clock?.runFor(30_000);
  expect(app.shows('label:Runner offline')).toBe(true);
  state.runner = 'attention';
  await app.clock?.runFor(30_000);
  await app.waitUntil(() => !app.shows('label:Runner offline'));
});

test('says so above the chats on a phone', async () => {
  const { app } = await start({ runner: 'offline' }, 'android');
  await app.waitFor('label:Agent');
  await app.press('label:Agent');
  await app.waitFor('text:The Agent Runner is offline');
  await app.press('label:Open status');
  await app.waitFor(
    'text:Whether the Agent Runner service is online, which runners are connected, and the agent runs they are carrying. Refreshes every 5 seconds while open.',
  );
});
