/**
 * An App's management page (`/app/<slug>/manage`) on an instance stubbed
 * here: its address, icon, home-screen page, backend and database, and
 * pinning, archiving and deleting it.
 */
import { expect, open, test } from 'nsh/test';
import type { App, OpenOptions, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';
const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const pixel = () => Uint8Array.from(atob(PIXEL), (one) => one.charCodeAt(0));
const failure = (status: number, code: string): StubResponse => ({
  status,
  body: { code, message: 'No.' },
});
/** A proxy's answer in place of the instance's, which it waited for. */
const timedOut: StubResponse = { status: 504, body: 'Gateway timeout' };

type Json = Record<string, unknown>;

function instance() {
  const calls: { method: string; body: Json }[] = [];
  const state = {
    fails: new Map<string, StubResponse>(),
    /** Methods that do their work, and whose answer is lost. */
    lost: new Set<string>(),
    /** Methods whose work shows, and that then fail. */
    half: new Set<string>(),
    /** How long the answer of a method takes, in milliseconds. */
    slow: new Map<string, number>(),
    /** Events for the next connection to `/api/events`. */
    events: '',
    gone: false,
    pins: ['a1'],
    backendState: 'running',
    app: {
      id: 'a1',
      slug: 'garden',
      name: 'Garden',
      status: 'deployed',
      updatedAt: '2026-12-07T09:00:00.000Z',
      createdAt: '2026-11-03T09:00:00.000Z',
    } as Json,
    view: {
      currentVersion: 3,
      currentSourceCommit: 'c0ffee',
      capabilities: ['frontend', 'backend', 'database'],
      backendMode: 'serverless',
      dbName: 'app_garden',
      compatibility: {
        version: 5,
        latestVersion: 5,
        minimumSupportedVersion: 3,
        isSupported: true,
        isLatest: true,
      },
      ops: {
        backend: {
          network: {
            mode: 'restricted',
            destinations: ['api.weather.example:443'],
            legacy: false,
          },
          extraPermissions: { flags: [], hostAccess: false },
        },
      },
    } as Json,
    shortcut: {
      enabled: true,
      url: `${ORIGIN}/s/first`,
      iconSource: 'app',
      iconPath: '/s/first/icon.png?v=1',
    } as Json,
  };
  const resource = () => ({ ...state.app, view: state.view });
  const backend = () => ({
    id: 'a1',
    slug: 'garden',
    name: 'Garden',
    mode: 'serverless',
    runtimeSupported: true,
    runtime: { state: state.backendState, restartCount: 0 },
  });
  const answer = (method: string, body: Json): Json | StubResponse => {
    switch (method) {
      case 'ListApps':
        return { resources: state.gone ? [] : [resource()] };
      case 'GetApp':
        if (body.id === 'shed')
          return {
            resource: { ...state.app, id: 'a2', slug: 'shed', name: 'Shed' },
          };
        return state.gone
          ? failure(404, 'not_found')
          : { resource: resource() };
      case 'ListPins':
        return {
          appPins: state.pins.map((appId) => ({
            id: `p-${appId}`,
            appId,
            appStatus: state.app.status,
          })),
        };
      case 'PinApp':
        state.pins = ['a1'];
        return {};
      case 'UnpinApp':
        state.pins = [];
        return {};
      case 'RenameApp':
        state.app.slug = body.slug;
        return {};
      case 'SetAppIcon':
        state.app.iconPath = '/api/app/a1/icon?v=k1';
        return {};
      case 'ClearAppIcon':
        delete state.app.iconPath;
        return {};
      case 'ArchiveApp':
        state.app.status = 'archived';
        return {};
      case 'UnarchiveApp':
        state.app.status = 'deployed';
        return {};
      case 'DeleteApp':
        state.gone = true;
        return {};
      case 'DeleteAppSqlDatabase':
        state.view.dbName = null;
        return {};
      case 'DisableAppShortcut':
        state.shortcut = { enabled: false };
        return { shortcut: state.shortcut };
      case 'EnableAppShortcut':
      case 'RotateAppShortcut':
        state.shortcut = {
          enabled: true,
          url: `${ORIGIN}/s/second`,
          iconSource: 'app',
          iconPath: '/s/second/icon.png?v=1',
        };
        return { shortcut: state.shortcut };
      case 'SetAppShortcutIcon':
        state.shortcut = { ...state.shortcut, iconSource: 'shortcut' };
        return { shortcut: state.shortcut };
      case 'GetAppShortcut':
        return { shortcut: state.shortcut };
      case 'GetAppBackend':
        return { backend: backend() };
      case 'StopAppBackend':
        state.backendState = 'stopped';
        return { backend: backend() };
      default:
        return {};
    }
  };
  const network: OpenOptions['network'] = {
    [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => {
      const method = /\.v1\.\w+\/(\w+)$/.exec(request.url)?.[1] ?? '';
      const body = JSON.parse(request.body ?? '{}') as Json;
      calls.push({ method, body });
      const failed = state.fails.get(method);
      if (failed) return failed;
      const said = answer(method, body);
      const delay = state.slow.get(method);
      if (state.lost.has(method)) return { ...timedOut, delay };
      if (state.half.has(method)) return failure(500, 'internal');
      return typeof (said as StubResponse).status === 'number' && 'body' in said
        ? { ...(said as StubResponse), delay }
        : { body: said as StubResponse['body'], delay };
    },
    [`GET ${ORIGIN}/api/events`]: () => {
      const body = state.events;
      state.events = '';
      return { headers: { 'content-type': 'text/event-stream' }, body };
    },
    [`GET ${ORIGIN}/*`]: (request: StubRequest) => {
      const path = request.url.slice(ORIGIN.length);
      calls.push({ method: 'GET', body: { path } });
      return {
        headers: { 'content-type': 'image/png' },
        body: pixel(),
        delay: state.slow.get(path),
      };
    },
  };
  const asked = (method: string) =>
    calls.filter((call) => call.method === method).map((call) => call.body);
  return { state, network, asked };
}

async function openManage(
  server: ReturnType<typeof instance>,
  platform: 'android' | 'macos' = 'android',
): Promise<App> {
  const app = await open('./main.tsx', {
    platform,
    width: platform === 'android' ? 412 : 1100,
    height: 2600,
    network: server.network,
    host: {
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Hatch', version: '2.4.0', platform: 'android' },
          capabilities: ['url.open', 'links'],
        },
        'hatch.host.session.get': {
          origin: ORIGIN,
          token: 't0k3n',
          user: { id: 'u1', name: 'Avery', email: null },
        },
        'hatch.host.url.open': { opened: true },
      },
    },
  });
  await app.waitFor('label:Apps');
  await app.host.send('hatch.host.link.open', { path: '/app/garden/manage' });
  await app.waitFor('text:/^At a glance$/i');
  return app;
}

/** Opens the page's menu. The one before is a moment on screen after its
 * entry was chosen, over the button. */
async function openMenu(app: App) {
  await app.waitUntil(() => !app.shows('label:Delete App'));
  await app.press('label:More actions');
}

test('changes the address, and says when another App has it', async () => {
  const server = instance();
  const app = await openManage(server);
  await app.press('label:Change the address');
  await app.waitFor('label:Address');
  await app.clear('label:Address');
  await app.type('label:Address', 'Not One');
  await app.waitFor('text:/start with a letter or a digit/');
  expect(app.enabled('label:Change')).toBe(false);
  server.state.fails.set('RenameApp', failure(409, 'already_exists'));
  await app.clear('label:Address');
  await app.type('label:Address', 'orchard');
  await app.press('label:Change');
  await app.waitFor('text:Another App has this address.');
  server.state.fails.clear();
  await app.press('label:Change');
  await app.waitFor('text:/^.app.orchard$/');
  expect(server.asked('RenameApp').at(-1)).toEqual({
    id: 'a1',
    slug: 'orchard',
  });
  // Read by its id: the address it was opened at may be another App's soon.
  expect(server.asked('GetApp').at(-1)).toMatchObject({ id: 'a1' });
});

test('uploads an icon and removes it', async () => {
  const server = instance();
  const app = await openManage(server);
  // Not smaller than the instance takes it: a WebP would lose its
  // transparency on the way.
  app.onPick((request) => {
    expect(request.maxDimension).toBe(4096);
    return [{ name: 'i.png', type: 'image/png', data: pixel() }];
  });
  await app.press('label:Upload a picture');
  await app.waitFor('label:Replace the icon');
  expect(server.asked('SetAppIcon')).toEqual([{ id: 'a1', image: PIXEL }]);
  await app.press('label:Remove the icon');
  await app.waitUntil(() => !app.shows('label:Remove the icon'));
  expect(server.asked('ClearAppIcon')).toEqual([{ id: 'a1' }]);
});

test('turns the home-screen page off only once that is confirmed, and gives it a new address', async () => {
  const server = instance();
  const app = await openManage(server);
  await app.waitFor(`text:${ORIGIN}/s/first`);
  app.onDialog(() => 'Cancel');
  await app.press('label:Page to add the icon from');
  expect(app.dialogs()[0]).toMatchObject({
    title: 'Turn off the home-screen page?',
  });
  expect(server.asked('DisableAppShortcut')).toEqual([]);
  app.onDialog(() => 'New address');
  await app.press('label:New address');
  await app.waitFor(`text:${ORIGIN}/s/second`);
  app.onDialog(() => 'Turn off');
  await app.waitUntil(() => app.enabled('label:Page to add the icon from'));
  await app.press('label:Page to add the icon from');
  await app.waitUntil(() => !app.shows(`text:${ORIGIN}/s/second`));
  expect(server.asked('DisableAppShortcut')).toEqual([{ id: 'a1' }]);
});

test('keeps the home-screen page of an App without a page while it is on', async () => {
  const server = instance();
  server.state.view.capabilities = ['backend'];
  const app = await openManage(server);
  await app.waitFor('text:/^Home screen$/i');
  app.onDialog(() => 'Turn off');
  await app.press('label:Page to add the icon from');
  await app.waitUntil(() => !app.shows('text:/^Home screen$/i'));
});

test('shows the state of the backend and stops it', async () => {
  const server = instance();
  const app = await openManage(server);
  await app.waitFor('text:Running');
  await app.press('label:Stop');
  await app.waitFor('text:Stopped');
  expect(server.asked('StopAppBackend')).toEqual([{ id: 'a1', force: false }]);
});

test('neither opens an archived App nor asks for its backend', async () => {
  const server = instance();
  server.state.app.status = 'archived';
  const app = await openManage(server);
  await app.waitFor('text:An archived App does not run.');
  expect(server.asked('GetAppBackend')).toEqual([]);
  expect(app.enabled('label:Open')).toBe(false);
});

test('says what the backend may reach, and that a permission reaches the whole computer', async () => {
  const server = instance();
  server.state.view.ops = {
    backend: {
      network: { mode: 'unrestricted', destinations: [], legacy: true },
      extraPermissions: { flags: ['--allow-run'], hostAccess: true },
    },
  };
  const app = await openManage(server);
  await app.waitFor('text:Any address (it declares none)');
  expect(app.shows('text:--allow-run')).toBe(true);
  expect(app.shows('text:Access to the whole computer')).toBe(true);
});

test('deletes a database kept from before only after its name is typed', async () => {
  const server = instance();
  server.state.view.capabilities = ['frontend'];
  const app = await openManage(server);
  await app.press('label:Delete the database');
  await app.waitFor('text:Delete the database?');
  await app.clear('label:/^Type /');
  await app.type('label:/^Type /', 'Gard');
  // The dialog's, over the page's own.
  expect(app.enabled('label:Delete the database >> nth=0')).toBe(false);
  await app.clear('label:/^Type /');
  await app.type('label:/^Type /', 'Garden');
  await app.press('label:Delete the database >> nth=0');
  await app.waitFor('text:Database deleted');
  expect(server.asked('DeleteAppSqlDatabase')).toEqual([{ id: 'a1' }]);
  await app.waitUntil(() => !app.shows('text:Database'));
});

test('offers no deletion of a database the App uses', async () => {
  const app = await openManage(instance());
  expect(app.shows('text:app_garden')).toBe(true);
  expect(app.shows('label:Delete the database')).toBe(false);
});

test('unpins an archived App, whose pin no list shows', async () => {
  const server = instance();
  server.state.app.status = 'archived';
  const app = await openManage(server);
  await app.waitFor('text:Pinned');
  await openMenu(app);
  await app.press('label:Unpin');
  await app.waitUntil(() => !app.shows('text:Pinned'));
});

test('unpins, archives and restores the App', async () => {
  const server = instance();
  const app = await openManage(server);
  await app.waitFor('text:Pinned');
  await openMenu(app);
  await app.press('label:Unpin');
  await app.waitUntil(() => !app.shows('text:Pinned'));
  expect(server.asked('UnpinApp')).toEqual([{ app: 'a1' }]);
  await openMenu(app);
  await app.press('label:Archive');
  await app.waitFor('text:App archived');
  await openMenu(app);
  await app.press('label:Restore from the archive');
  await app.waitFor('text:App restored');
  expect(server.asked('UnarchiveApp')).toEqual([{ id: 'a1' }]);
});

test('deletes the App once that is confirmed, and leaves its page', async () => {
  const server = instance();
  const app = await openManage(server);
  app.onDialog(() => 'Cancel');
  await openMenu(app);
  await app.press('label:Delete App');
  await app.waitUntil(() => app.dialogs().length === 1);
  expect(server.asked('DeleteApp')).toEqual([]);
  app.onDialog(() => 'Delete app');
  await openMenu(app);
  await app.press('label:Delete App');
  await app.waitFor('text:Deleted Garden');
  expect(server.asked('DeleteApp')).toEqual([{ id: 'a1' }]);
  // The list behind it lets go of it too.
  await app.waitUntil(() => !app.shows('text:/^At a glance$/i'));
  await app.waitUntil(() => !app.shows('text:Garden'));
});

test('takes an App for deleted that is gone although the answer was lost', async () => {
  const server = instance();
  server.state.lost.add('DeleteApp');
  const app = await openManage(server);
  app.onDialog(() => 'Delete app');
  await openMenu(app);
  await app.press('label:Delete App');
  await app.waitFor('text:Deleted Garden');
  await app.waitUntil(() => !app.shows('text:/^At a glance$/i'));
});

test('says that a deletion without an answer may still be under way', async () => {
  const server = instance();
  server.state.fails.set('DeleteApp', timedOut);
  const app = await openManage(server);
  app.onDialog(() => 'Delete app');
  await openMenu(app);
  await app.press('label:Delete App');
  await app.waitFor('text:/may still be under way/');
  expect(app.shows('text:Could not delete the App')).toBe(false);
  expect(app.shows('text:/^At a glance$/i')).toBe(true);
});

test('says what may be left when the instance fails after it archived, restored or deleted', async () => {
  const server = instance();
  for (const method of ['ArchiveApp', 'UnarchiveApp', 'DeleteApp'])
    server.state.half.add(method);
  const app = await openManage(server);
  await openMenu(app);
  await app.press('label:Archive');
  await app.waitFor('text:/Restore it and archive it again/');
  await app.waitFor('text:An archived App does not run.');
  await openMenu(app);
  await app.press('label:Restore from the archive');
  await app.waitFor('text:/Archive it and restore it again/');
  app.onDialog(() => 'Delete app');
  await openMenu(app);
  await app.press('label:Delete App');
  await app.waitFor('text:/may not have removed all of its files/');
  await app.waitUntil(() => !app.shows('text:/^At a glance$/i'));
});

test('says that the instance could not delete an App that is still there', async () => {
  const server = instance();
  server.state.fails.set('DeleteApp', failure(500, 'internal'));
  const app = await openManage(server);
  app.onDialog(() => 'Delete app');
  await openMenu(app);
  await app.press('label:Delete App');
  await app.waitFor('text:Could not delete the App');
  expect(app.shows('text:/may still be under way/')).toBe(false);
});

test('leaves the page the user went to when a deletion ends', async () => {
  const server = instance();
  server.state.slow.set('DeleteApp', 600);
  const app = await openManage(server);
  app.onDialog(() => 'Delete app');
  await openMenu(app);
  await app.press('label:Delete App');
  await app.waitUntil(() => server.asked('DeleteApp').length === 1);
  await app.host.send('hatch.host.link.open', { path: '/app/shed/manage' });
  await app.waitFor('text:/^.app.shed$/');
  await app.waitFor('text:Deleted Garden');
  await app.wait(300);
  expect(app.shows('text:/^.app.shed$/')).toBe(true);
});

test('follows an App that is archived and deleted elsewhere', async () => {
  const server = instance();
  const app = await openManage(server);
  await app.waitFor('text:Running');
  const event = `event: platform\ndata: ${JSON.stringify({ type: 'apps.updated' })}\n\n`;
  server.state.app.status = 'archived';
  server.state.events = event;
  await app.waitFor('text:An archived App does not run.');
  server.state.gone = true;
  server.state.events = event;
  await app.waitFor('text:Could not load this App');
  expect(app.shows('text:/^At a glance$/i')).toBe(false);
});

test('says how many pins it removes', async () => {
  const server = instance();
  server.state.pins = ['a1', 'a1', 'a1'];
  const app = await openManage(server);
  await app.waitFor('text:Pinned');
  await openMenu(app);
  await app.press('label:Remove its 3 pins');
  await app.waitUntil(() => !app.shows('text:Pinned'));
});

test('stays in the address dialog until the change is answered', async () => {
  const server = instance();
  server.state.slow.set('RenameApp', 500);
  server.state.lost.add('RenameApp');
  const app = await openManage(server);
  await app.press('label:Change the address');
  await app.waitFor('label:Address');
  await app.clear('label:Address');
  await app.type('label:Address', 'orchard');
  await app.press('label:Change');
  await app.keyboard.press('Escape');
  expect(app.shows('label:Address')).toBe(true);
  // Its answer was lost, though the App has the address.
  await app.waitFor('text:Address changed');
  await app.waitFor('text:/^.app.orchard$/');
});

test('keeps the page when the App could not be deleted', async () => {
  const server = instance();
  server.state.fails.set('DeleteApp', failure(409, 'failed_precondition'));
  const app = await openManage(server);
  app.onDialog(() => 'Delete app');
  await openMenu(app);
  await app.press('label:Delete App');
  await app.waitFor('text:Could not delete the App');
  expect(app.shows('text:/^At a glance$/i')).toBe(true);
});

test('says why an App built for an older platform does not run', async () => {
  const server = instance();
  server.state.view.compatibility = {
    version: 1,
    latestVersion: 5,
    minimumSupportedVersion: 3,
    isSupported: false,
    isLatest: false,
  };
  const app = await openManage(server);
  await app.waitFor('text:Update this App');
  await app.press('label:Open the Agent');
  await app.waitUntil(() => !app.shows('text:/^At a glance$/i'));
});

test('says what a test App tests and when it is deleted', async () => {
  const server = instance();
  server.state.view.test = {
    source: { id: 'a9', slug: 'orchard', name: 'Orchard' },
    expiresAt: '2026-12-08T09:00:00.000Z',
  };
  const app = await openManage(server);
  await app.waitFor('text:Test App');
  await app.waitFor(
    'text:/for testing Orchard.*deleted with its data on Dec 8, 2026/',
  );
});
