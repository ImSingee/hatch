/**
 * The Dashboards page of the built-in bundle (`main.tsx`), and the Desk
 * under it, on an instance stubbed here that keeps the dashboards: a change
 * shows at once on both, a read from before it does not bring the old list
 * back, and a refused change is taken back.
 */
import { expect, open, test } from 'nsh/test';
import type { App, OpenOptions, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';
const USER = { id: 'u1', name: 'Avery Example', email: null };

type Board = {
  id: string;
  name: string;
  description?: string;
  pinned: boolean;
  autoRefreshSeconds: number;
};

const board = (
  id: string,
  name: string,
  extra: Partial<Board> = {},
): Board => ({
  id,
  name,
  pinned: false,
  autoRefreshSeconds: 0,
  ...extra,
});

function instance(boards: Board[]) {
  const state = {
    boards,
    /** How late a method answers, with what it was when asked. */
    late: {} as Record<string, number>,
    /** These methods are refused. */
    refuse: new Set<string>(),
  };
  const find = (id: unknown) => state.boards.find((entry) => entry.id === id);
  const rpc = (method: string, body: Record<string, unknown>): unknown => {
    switch (method) {
      case 'ListDashboards':
        return { dashboards: state.boards.map((entry) => ({ ...entry })) };
      case 'GetDashboard':
        return find(body.id)
          ? {
              detail: {
                dashboard: { ...find(body.id) },
                widgets: [],
                layouts: {},
                revision: 0,
              },
            }
          : null;
      case 'CreateDashboard': {
        const made = board('made', String(body.name), { pinned: true });
        state.boards = [...state.boards, made];
        return { dashboard: made };
      }
      case 'UpdateDashboard': {
        const { id, ...changes } = body;
        state.boards = state.boards.map((entry) =>
          entry.id === id ? { ...entry, ...changes } : entry,
        );
        return { dashboard: find(id) };
      }
      case 'DeleteDashboard':
        state.boards = state.boards.filter((entry) => entry.id !== body.id);
        return { id: body.id };
      case 'SetDashboardPinned':
        state.boards = state.boards.map((entry) =>
          entry.id === body.dashboardId
            ? { ...entry, pinned: body.pinned === true }
            : entry,
        );
        return { id: body.dashboardId, pinned: body.pinned };
      case 'MoveDashboard': {
        const moved = find(body.dashboardId);
        const other = find(body.beforeId ?? body.afterId);
        if (!moved || !other) return null;
        const rest = state.boards.filter((entry) => entry !== moved);
        rest.splice(rest.indexOf(other) + (body.afterId ? 1 : 0), 0, moved);
        state.boards = rest;
        return { dashboardIds: rest.map((entry) => entry.id) };
      }
      case 'ListPins':
        return { appPins: [] };
      case 'ListApps':
        return { resources: [] };
      case 'ListSessions':
        return { sessions: [] };
      case 'GetModelCatalog':
        return { providers: [] };
      default:
        return null;
    }
  };
  const network: OpenOptions['network'] = {
    [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => {
      const method = /\/(\w+)$/.exec(request.url)?.[1] ?? '';
      const delay = state.late[method] ?? 0;
      if (state.refuse.has(method))
        return { status: 503, body: { code: 'unavailable' }, delay };
      const answer = rpc(method, JSON.parse(request.body ?? '{}'));
      return answer
        ? { body: answer, delay }
        : { status: 404, body: { code: 'not_found' }, delay };
    },
    [`GET ${ORIGIN}/*`]: (): StubResponse => ({ status: 404, body: '' }),
  };
  return { state, network };
}

function openDesk(
  network: OpenOptions['network'],
  screen: Partial<OpenOptions> = {},
): Promise<App> {
  return open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 900,
    ...screen,
    network,
    host: {
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Test host', version: '1.2.0', platform: 'macos' },
          capabilities: ['links'],
        },
        'hatch.host.session.get': {
          origin: ORIGIN,
          token: 't0k3n',
          user: USER,
        },
        'hatch.host.session.expired': null,
      },
    },
  });
}

const sent = (app: App, method: string) =>
  app
    .requests()
    .filter((request) => request.url.endsWith(`/${method}`))
    .map((request) => JSON.parse(request.body ?? '{}'));

/** Opens the Dashboards page from the Desk's switcher, which names `shown`. */
async function manage(app: App, shown: string) {
  await app.waitFor(`label:${shown}`);
  // The page dots name the dashboards too.
  await app.press(`label:${shown} >> nth=0`);
  await app.press('text:Manage dashboards');
  await app.waitFor(`label:Options for ${shown}`);
}

/** The dashboards in the order the page lists them. */
const listed = (app: App, names: string[]) =>
  names
    .map((name) => ({ name, y: app.layout(`label:Options for ${name}`)?.y }))
    .filter((entry) => entry.y !== undefined)
    .sort((a, b) => (a.y ?? 0) - (b.y ?? 0))
    .map((entry) => entry.name);

const choose = async (app: App, name: string, entry: string) => {
  await app.press(`label:Options for ${name}`);
  await app.press(`text:${entry}`);
};

test('makes a dashboard from the Desk, and shows it', async () => {
  const { network } = instance([board('d1', 'Garden', { pinned: true })]);
  const app = await openDesk(network);
  await app.waitFor('label:Garden');
  await app.press('label:Garden');
  await app.press('text:New dashboard');
  await app.type('label:Name', '  Kitchen ');
  await app.press('text:Create');
  await app.waitFor('label:Kitchen');
  expect(sent(app, 'CreateDashboard')).toEqual([{ name: 'Kitchen' }]);
  await app.waitUntil(() => sent(app, 'GetDashboard').at(-1)?.id === 'made');
});

test('orders dashboards at once, and keeps the order when an older list answers late', async () => {
  const { state, network } = instance([
    board('d1', 'Garden', { pinned: true }),
    board('d2', 'Kitchen', { pinned: true }),
    board('d3', 'Attic'),
  ]);
  const app = await openDesk(network);
  await manage(app, 'Garden');
  const names = ['Garden', 'Kitchen', 'Attic'];
  expect(listed(app, names)).toEqual(names);
  // The read after the first move answers once the second is on show.
  state.late.ListDashboards = 300;
  const reads = sent(app, 'ListDashboards').length;
  await choose(app, 'Garden', 'Move down');
  expect(listed(app, names)).toEqual(['Kitchen', 'Garden', 'Attic']);
  await choose(app, 'Garden', 'Move down');
  expect(listed(app, names)).toEqual(['Kitchen', 'Attic', 'Garden']);
  await app.waitUntil(() => sent(app, 'ListDashboards').length > reads);
  for (let waited = 0; waited < 700; waited += 50) {
    await app.wait(50);
    expect(listed(app, names)).toEqual(['Kitchen', 'Attic', 'Garden']);
  }
  expect(listed(app, names)).toEqual(['Kitchen', 'Attic', 'Garden']);
  expect(sent(app, 'MoveDashboard')).toEqual([
    { dashboardId: 'd1', afterId: 'd2' },
    { dashboardId: 'd1', afterId: 'd3' },
  ]);
});

test('orders dashboards by dragging a row', async () => {
  const { network } = instance([
    board('d1', 'Garden', { pinned: true }),
    board('d2', 'Kitchen', { pinned: true }),
    board('d3', 'Attic'),
  ]);
  const app = await openDesk(network);
  await manage(app, 'Garden');
  const names = ['Garden', 'Kitchen', 'Attic'];
  // The rows as the page names them; the Desk under it has its own.
  const row = (name: string) => `label:Dashboards >> text:${name}`;
  const from = app.layout('label:Options for Garden');
  const to = app.layout('label:Options for Attic');
  const down = (to?.y ?? 0) - (from?.y ?? 0);
  await app.drag(row('Garden'), { y: down + 8 });
  expect(listed(app, names)).toEqual(['Kitchen', 'Attic', 'Garden']);
  await app.dragAndHold(row('Garden'), { y: -down - 8 });
  await app.keyboard.press('escape');
  await app.drop();
  expect(listed(app, names)).toEqual(['Kitchen', 'Attic', 'Garden']);
  // Just before the one after it: where it is already.
  await app.drag(row('Kitchen'), { y: down / 2 - 8 });
  expect(listed(app, names)).toEqual(['Kitchen', 'Attic', 'Garden']);
  await app.drag(row('Garden'), { y: -down - 8 });
  expect(listed(app, names)).toEqual(names);
  await app.waitUntil(() => sent(app, 'MoveDashboard').length === 2);
  expect(sent(app, 'MoveDashboard')).toEqual([
    { dashboardId: 'd1', afterId: 'd3' },
    { dashboardId: 'd1', beforeId: 'd2' },
  ]);
});

test('takes a refused order and pin back, and says so', async () => {
  const { state, network } = instance([
    board('d1', 'Garden', { pinned: true }),
    board('d2', 'Kitchen'),
  ]);
  const app = await openDesk(network);
  await manage(app, 'Garden');
  // The instance cannot be read either: nothing else puts it right.
  for (const method of [
    'MoveDashboard',
    'SetDashboardPinned',
    'ListDashboards',
  ])
    state.refuse.add(method);
  await choose(app, 'Garden', 'Move down');
  await app.waitFor('text:Could not move the dashboard');
  expect(listed(app, ['Garden', 'Kitchen'])).toEqual(['Garden', 'Kitchen']);
  await choose(app, 'Garden', 'Pin');
  await app.waitFor('text:Could not change the pin');
  expect(app.shows('text:Pinned')).toBe(true);
});

test('takes back every one of several refused changes', async () => {
  const { state, network } = instance([
    board('d1', 'Garden'),
    board('d2', 'Kitchen'),
    board('d3', 'Attic'),
  ]);
  const app = await openDesk(network);
  await manage(app, 'Garden');
  const names = ['Garden', 'Kitchen', 'Attic'];
  // As when the network goes: the list cannot be read either.
  for (const method of [
    'MoveDashboard',
    'SetDashboardPinned',
    'ListDashboards',
  ]) {
    state.refuse.add(method);
    state.late[method] = 1200;
  }
  await choose(app, 'Garden', 'Pin');
  await choose(app, 'Garden', 'Move down');
  await choose(app, 'Garden', 'Move down');
  // All three are under way, and show.
  expect(app.shows('text:Pinned')).toBe(true);
  expect(listed(app, names)).toEqual(['Kitchen', 'Attic', 'Garden']);
  await app.waitUntil(() => sent(app, 'MoveDashboard').length === 2);
  await app.waitUntil(() => listed(app, names).join() === names.join());
  expect(app.shows('text:Pinned')).toBe(false);
});

test('moves a dashboard while another is being deleted', async () => {
  const { state, network } = instance([
    board('d1', 'Garden'),
    board('d2', 'Kitchen'),
    board('d3', 'Attic'),
  ]);
  const app = await openDesk(network);
  await manage(app, 'Garden');
  state.late.DeleteDashboard = 800;
  await choose(app, 'Kitchen', 'Delete');
  await app.waitFor('text:Delete “Kitchen”?');
  await app.waitUntil(() => !app.shows('text:Move up'));
  await app.press('text:Delete');
  await app.waitUntil(() => sent(app, 'DeleteDashboard').length === 1);
  // Past the one that goes, then past the other.
  await choose(app, 'Attic', 'Move up');
  await choose(app, 'Attic', 'Move up');
  await app.waitUntil(() => !app.shows('label:Options for Kitchen'));
  await app.waitUntil(() => sent(app, 'MoveDashboard').length > 0);
  await app.wait(200);
  expect(sent(app, 'MoveDashboard')).toEqual([
    { dashboardId: 'd3', beforeId: 'd1' },
  ]);
  expect(app.shows('text:Could not move the dashboard')).toBe(false);
  expect(listed(app, ['Garden', 'Attic'])).toEqual(['Attic', 'Garden']);
});

/** Saves the dialog with `field`, and waits for it to close: the page takes
 * no press before. */
async function save(app: App, field: string) {
  await app.press('text:Save');
  await app.waitUntil(() => !app.shows(`label:${field}`));
}

test('renames, describes, pins and deletes, and the Desk follows at once', async () => {
  const { state, network } = instance([
    board('d1', 'Garden', { pinned: true }),
    board('d2', 'Kitchen', { description: 'Meals' }),
  ]);
  const app = await openDesk(network);
  await manage(app, 'Garden');
  // What the page changes shows on the Desk without another read.
  state.late.ListDashboards = 60_000;
  await choose(app, 'Kitchen', 'Rename');
  await app.type('label:Name', ' stores');
  await save(app, 'Name');
  await app.waitFor('text:Kitchen stores');
  await choose(app, 'Kitchen stores', 'Edit description');
  await app.type('label:Description', ' and stock');
  await save(app, 'Description');
  await app.waitFor('text:Meals and stock');
  await choose(app, 'Kitchen stores', 'Pin');
  await app.waitUntil(() => sent(app, 'SetDashboardPinned').length === 1);
  await choose(app, 'Garden', 'Delete');
  await app.waitFor('text:Delete “Garden”?');
  // The menu has closed: the dialog's Delete is the only one.
  await app.waitUntil(() => !app.shows('text:Move up'));
  await app.press('text:Delete');
  await app.waitUntil(() => !app.shows('label:Options for Garden'));
  expect(sent(app, 'UpdateDashboard')).toEqual([
    { id: 'd2', name: 'Kitchen stores' },
    { id: 'd2', description: 'Meals and stock' },
  ]);
  expect(sent(app, 'SetDashboardPinned')).toEqual([
    { dashboardId: 'd2', pinned: true },
  ]);
  expect(sent(app, 'DeleteDashboard')).toEqual([{ id: 'd1' }]);
  // The last one stays.
  await app.press('label:Options for Kitchen stores');
  expect(app.enabled('text:Delete')).toBe(false);
  await app.keyboard.press('Escape');
  await app.waitUntil(() => !app.shows('text:Delete'));
  await app.press('label:Back');
  await app.waitFor('text:Meals and stock');
  expect(app.shows('label:Kitchen stores')).toBe(true);
  expect(app.shows('label:Garden')).toBe(false);
});

test('opens the page from its link, and a dashboard from the page', async () => {
  const { network } = instance([
    board('d1', 'Garden', { pinned: true }),
    board('d2', 'Kitchen', { description: 'Meals' }),
  ]);
  const app = await openDesk(network);
  await app.waitFor('label:Garden');
  await app.host.send('hatch.host.link.open', { path: '/dashboards' });
  await app.waitFor('label:Options for Kitchen');
  await app.press('label:Kitchen, Meals');
  await app.waitUntil(() => !app.shows('label:Options for Kitchen'));
  expect(app.shows('label:Kitchen')).toBe(true);
});

for (const platform of ['ios', 'android'] as const)
  test(`renames, orders and deletes from a row's menu on ${platform}`, async () => {
    const { network } = instance([
      board('d1', 'Garden', { pinned: true }),
      board('d2', 'Kitchen', { description: 'Meals' }),
    ]);
    const app = await openDesk(network, { platform, width: 390, height: 844 });
    await manage(app, 'Garden');
    await choose(app, 'Kitchen', 'Move up');
    await app.waitUntil(
      () => listed(app, ['Garden', 'Kitchen'])[0] === 'Kitchen',
    );
    await choose(app, 'Kitchen', 'Rename');
    await app.type('label:Name', ' stores');
    await app.press('text:Save');
    await app.waitFor('label:Options for Kitchen stores');
    await app.waitUntil(() => !app.shows('text:Save'));
    // The system's own alert asks.
    app.onDialog(() => 'Delete');
    await choose(app, 'Garden', 'Delete');
    await app.waitUntil(() => sent(app, 'DeleteDashboard').length === 1);
    await app.waitUntil(() => !app.shows('label:Options for Garden'));
  });
