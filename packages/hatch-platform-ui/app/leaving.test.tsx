/**
 * Leaving the page of the instance (closing its tab, reloading, a link in the
 * same tab): the browser asks first while something typed or changed would be
 * lost, and only then (`dev/page-around.ts` says whether it asks).
 */
import { expect, open, test } from 'nsh/test';
import type { App, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';

const DASHBOARD = {
  id: 'd1',
  name: 'Garden',
  pinned: true,
  autoRefreshSeconds: 0,
};
const PLACES = [{ id: 'p1', x: 0, y: 0, w: 4, h: 3 }];
const CHAT = {
  id: 'c1',
  title: 'Seed swap',
  status: 'idle',
  createdAt: '2026-12-07T08:00:00.000Z',
  updatedAt: '2026-12-07T09:00:00.000Z',
};
const OTHER = { ...DASHBOARD, id: 'd2', name: 'Greenhouse', pinned: false };
const detailOf = (dashboard: typeof DASHBOARD) => ({
  dashboard,
  revision: 1,
  layouts: { desktop: PLACES, tablet: PLACES, mobile: PLACES },
  widgets: [
    {
      id: 'p1',
      appId: 'a1',
      appSlug: 'beds',
      appName: 'Beds',
      widgetId: 'today',
      name: 'Today',
      runtime: 'native',
      defaultSize: { w: 4, h: 3 },
      supportedSizes: [],
    },
  ],
});

/** What the instance has; a test changes it as another client would. */
type State = {
  chats: (typeof CHAT)[];
  /** The list goes on past `chats`. */
  more: boolean;
  dashboards: (typeof DASHBOARD)[];
};

async function page(address: string, width = 1500) {
  const state: State = {
    chats: [CHAT],
    more: false,
    dashboards: [DASHBOARD, OTHER],
  };
  const rpc = (method: string, body: { id?: string }): unknown => {
    switch (method) {
      case 'ListSessions':
        return {
          sessions: state.chats,
          ...(state.more ? { nextCursor: 'on' } : {}),
        };
      case 'GetSession': {
        const session = state.chats.find((chat) => chat.id === body.id);
        return session && { session: { ...session, messages: [] } };
      }
      case 'CreateSession':
        state.chats = [{ ...CHAT, id: 'c2', title: 'New' }, ...state.chats];
        return { id: 'c2' };
      case 'ListDashboards':
        return { dashboards: state.dashboards };
      case 'GetDashboard': {
        const found = state.dashboards.find((entry) => entry.id === body.id);
        return found && { detail: detailOf(found) };
      }
      case 'SaveDashboardLayout':
        return { detail: { ...detailOf(DASHBOARD), revision: 2 } };
      case 'DeleteDashboard':
        state.dashboards = state.dashboards.filter(
          (entry) => entry.id !== body.id,
        );
        return {};
      case 'ListApps':
        return { resources: [] };
      case 'ListPins':
        return { appPins: [] };
      case 'ListAvailableWidgets':
        return { widgets: [] };
      case 'GetModelCatalog':
        return {
          providers: [{ id: 'p1', models: [{ modelId: 'm1' }] }],
          defaultModel: { providerId: 'p1', modelId: 'm1' },
        };
      default:
        return undefined;
    }
  };
  const app = await open('./dev/web-page.tsx', {
    platform: 'web',
    width,
    height: 900,
    // What the UI reads now and then, it reads as the test says.
    clock: {},
    network: {
      [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => {
        if (request.url.endsWith('/api/agent/runs'))
          return {
            body: { runId: 'r1', startedAt: CHAT.updatedAt, userTurn: 1 },
          };
        const body = rpc(
          request.url.split('/').pop() ?? '',
          JSON.parse(request.body ?? '{}'),
        );
        return body
          ? { body }
          : { status: 404, body: { code: 'not_found', message: 'None.' } };
      },
      [`PUT ${ORIGIN}/*`]: {
        body: { attachment: { id: 'at_1', name: 'beds.txt' } },
      },
      [`GET ${ORIGIN}/*`]: { status: 404, body: '' },
    },
    host: {
      params: { address: ORIGIN + address },
      handlers: {
        'hatch.host.url.open': { opened: true },
        'hatch.host.session.expired': null,
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Hatch', version: '1.0.0', platform: 'web' },
          capabilities: ['url.open'],
        },
        'hatch.host.session.get': {
          origin: ORIGIN,
          token: null,
          user: { id: 'u1', name: 'Avery Example', email: null },
        },
      },
    },
  });
  return { app, state };
}

/** Whether the browser asks before the page goes. */
const asks = (app: App) =>
  (app.host.posts() as { name: string; data: { asks?: boolean } }[])
    .map((post) => post.data?.asks)
    .filter((asked) => asked !== undefined)
    .at(-1) ?? false;

/** The Agent reads its list again. */
const listAgain = (app: App) => app.clock?.runFor(10_000);

/** Opens the chat of the list and types in it. */
async function typeInChat(app: App) {
  await app.press('text:Seed swap');
  await app.waitFor('label:Message');
  await app.type('label:Message', 'Water the beds');
  expect(asks(app)).toBe(true);
}

/** Removes a widget in the editor of the dashboard on show. */
async function changeDashboard(app: App) {
  await app.waitFor('text:Today');
  if (app.shows('label:Garden, switch dashboard')) {
    await app.press('text:Edit widgets');
    await app.press('label:Remove widget');
  } else {
    await app.press('label:Garden >> nth=0');
    await app.press('text:Edit widgets');
    await app.press('label:Options for Today');
    await app.press('text:Remove');
  }
  expect(asks(app)).toBe(true);
}

test('asks before the page goes with a message not sent yet', async () => {
  const { app } = await page('/agent');
  expect(asks(app)).toBe(false);
  await typeInChat(app);
  // Kept while the user is elsewhere, so still to be lost.
  await app.press('text:Desk');
  await app.waitFor('text:Today');
  expect(asks(app)).toBe(true);
  await app.press('text:Agent');
  await app.clear('label:Message');
  expect(asks(app)).toBe(false);
  await app.type('label:Message', 'Water the beds');
  expect(asks(app)).toBe(true);
  await app.submit('label:Message');
  await app.waitUntil(() => !asks(app));
});

test('asks for the message of a new chat, and for a file alone', async () => {
  const { app } = await page('/agent');
  await app.waitFor('text:Seed swap');
  await app.press('label:New chat');
  await app.waitFor('label:Message');
  await app.type('label:Message', 'A log of my harvest');
  expect(asks(app)).toBe(true);
  await app.submit('label:Message');
  await app.waitUntil(() => !asks(app));

  app.onPick(() => [
    { name: 'beds.txt', type: 'text/plain', data: new Uint8Array([104]) },
  ]);
  await app.press('label:New chat');
  await app.press('label:Attach');
  await app.press('text:Files');
  await app.waitFor('text:beds.txt');
  expect(asks(app)).toBe(true);
  await app.press('label:Remove beds.txt');
  expect(asks(app)).toBe(false);
});

test('no longer asks for the message of a chat that was deleted elsewhere', async () => {
  const { app, state } = await page('/agent');
  await typeInChat(app);
  await app.press('label:New chat');
  // Further down the list, for all one knows.
  state.chats = [{ ...CHAT, id: 'c0', updatedAt: '2026-12-08T09:00:00.000Z' }];
  state.more = true;
  await listAgain(app);
  expect(asks(app)).toBe(true);
  state.more = false;
  await listAgain(app);
  await app.waitUntil(() => !asks(app));
});

test('no longer asks for the message of a chat the instance does not know', async () => {
  const { app, state } = await page('/agent');
  await typeInChat(app);
  await app.press('label:New chat');
  const [gone] = state.chats;
  state.chats = [];
  await app.press('text:Seed swap');
  await app.waitUntil(() => !asks(app));
  // A chat that is there after all has its message.
  state.chats = [gone];
  await listAgain(app);
  await app.waitUntil(() => asks(app));
});

test('asks before the page goes with changes of a dashboard', async () => {
  for (const end of ['text:Cancel', 'text:Done >> nth=0']) {
    const { app } = await page('/dashboard');
    await changeDashboard(app);
    await app.press(end);
    await app.waitUntil(() => !asks(app));
  }
});

test('no longer asks for changes of a dashboard that was deleted', async () => {
  // Elsewhere, while its editor is open: they are there to see until it closes.
  const { app, state } = await page('/dashboard');
  await changeDashboard(app);
  state.dashboards = [OTHER];
  await app.press('text:Agent');
  await app.clock?.runFor(2_000);
  expect(asks(app)).toBe(true);
  // Which shows the Desk itself, with its dashboards read again.
  await app.press('text:Desk');
  await app.waitUntil(() => !asks(app));

  // Here.
  const { app: here } = await page('/dashboard', 500);
  await changeDashboard(here);
  await here.press('label:Back');
  await here.waitFor('text:Unsaved changes to this dashboard');
  expect(asks(here)).toBe(true);
  await here.press('label:Garden >> nth=0');
  await here.press('text:Manage dashboards');
  await here.press('label:Options for Garden');
  await here.press('text:Delete');
  await here.waitFor('text:Delete dashboard');
  await here.waitUntil(() => !here.shows('text:Move up'));
  await here.press('text:Delete');
  await here.waitUntil(() => !asks(here));
});

test('asks before the page goes with a setting not saved yet', async () => {
  const { app } = await page('/settings/account');
  await app.waitFor('label:Nickname');
  expect(asks(app)).toBe(false);
  await app.clear('label:Nickname');
  await app.type('label:Nickname', 'Robin');
  expect(asks(app)).toBe(true);
  // As it is saved: nothing to lose.
  await app.clear('label:Nickname');
  await app.type('label:Nickname', 'Avery Example');
  await app.waitUntil(() => !asks(app));
});

test('asks nothing once the user is signed out', async () => {
  const { app } = await page('/agent');
  await typeInChat(app);
  await app.host.send('hatch.host.session.changed', null);
  await app.waitUntil(() => !asks(app));
});
