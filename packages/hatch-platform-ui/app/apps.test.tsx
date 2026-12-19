/**
 * The Apps section of the built-in bundle (`main.tsx`) on a host that plays
 * `hatch.host.apps.*` and an instance stubbed here: an App opens in the
 * host's view and closes, follows the host ending it, says why the host
 * could not open it, and opens in the browser where the host runs no Apps.
 * Also: the instance origin and the links a chat may open, as NSH's own
 * `URL` writes them (the runtime the UI ships on, not Node's).
 */
import { expect, open, test } from 'nsh/test';
import type { App, OpenOptions, StubRequest, StubResponse } from 'nsh/test';
import { openableLink } from './core/links';
import { instanceOrigin } from './host/contract';

const ORIGIN = 'https://hatch.example.test';
const USER = { id: 'u1', name: 'Avery Example', email: null };

/** A 1×1 PNG. */
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  ),
  (char) => char.charCodeAt(0),
);

/** As `ListApps` lists them: no frontend runtime, which `GetApp` has. */
const APPS = [
  {
    id: 'a1',
    slug: 'seed-swap',
    name: 'Seed swap',
    status: 'deployed',
    updatedAt: '2026-12-07T09:00:00.000Z',
    iconPath: '/api/app/a1/icon?v=k1',
    view: { currentVersion: 4 },
  },
  {
    id: 'a2',
    slug: 'harvest-log',
    name: 'Harvest log',
    status: 'deployed',
    updatedAt: '2026-12-07T08:00:00.000Z',
    view: { currentVersion: 2 },
  },
  {
    id: 'a3',
    slug: 'compost',
    name: 'Compost timer',
    status: 'building',
    updatedAt: '2026-12-07T07:00:00.000Z',
    view: { currentVersion: null },
  },
  {
    id: 'a4',
    slug: 'old-plot',
    name: 'Old plot',
    status: 'archived',
    updatedAt: '2026-12-01T07:00:00.000Z',
    view: { currentVersion: 1 },
  },
];

const RUNTIMES: Record<string, string> = { a1: 'native', a2: 'web' };

/** The stand-in instance; `getAppDelay` says how long `GetApp` takes,
 * `listed` what `ListApps` lists (`null`: it fails) and `listDelay` how
 * long that takes. */
function network(
  getAppDelay: () => number = () => 0,
  listed: () => readonly unknown[] | null = () => APPS,
  listDelay: () => number = () => 0,
): OpenOptions['network'] {
  return {
    [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => {
      if (request.url.endsWith('/hatch.platform.v1.AppService/ListApps')) {
        const resources = listed();
        return resources
          ? { delay: listDelay(), body: { resources } }
          : { status: 503, body: { code: 'unavailable' } };
      }
      if (request.url.endsWith('/hatch.platform.v1.AppService/GetApp')) {
        const { id } = JSON.parse(request.body ?? '{}') as { id: string };
        // As the instance resolves it: an exact id, then a slug.
        const app =
          APPS.find((entry) => entry.id === id) ??
          APPS.find((entry) => entry.slug === id);
        return app
          ? {
              delay: getAppDelay(),
              body: {
                resource: {
                  ...app,
                  view: {
                    ...app.view,
                    frontend: { runtime: RUNTIMES[app.id] },
                  },
                },
              },
            }
          : { status: 404, body: { code: 'not_found' } };
      }
      if (request.url.endsWith('/hatch.platform.v1.AgentService/ListSessions'))
        return { body: { sessions: [] } };
      if (
        request.url.endsWith('/hatch.platform.v1.AgentService/GetModelCatalog')
      )
        return { body: { providers: [] } };
      return { status: 501, body: { code: 'unimplemented' } };
    },
    [`GET ${ORIGIN}/*`]: (request: StubRequest): StubResponse =>
      request.url.startsWith(`${ORIGIN}/api/app/a1/icon?v=k1&size=`)
        ? { headers: { 'content-type': 'image/png' }, body: PNG }
        : { status: 404, body: 'Not found' },
  };
}

function host(
  capabilities: string[],
  handlers: Record<string, unknown> = {},
): OpenOptions['host'] {
  return {
    handlers: {
      'hatch.host.hello': {
        contract: { min: 1, max: 1 },
        host: { name: 'Test host', version: '1.1.0', platform: 'macos' },
        capabilities,
      },
      'hatch.host.session.get': { origin: ORIGIN, token: 't0k3n', user: USER },
      'hatch.host.session.expired': null,
      ...handlers,
    },
  };
}

const calls = (app: App, name: string) =>
  app.host.calls().filter((call) => call.name === `hatch.host.${name}`);

async function openApps(options: OpenOptions): Promise<App> {
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: network(),
    ...options,
  });
  await app.waitFor('label:Apps');
  await app.press('label:Apps');
  await app.waitFor('text:Seed swap');
  return app;
}

test('opens an App in the host view, shows it running, and closes it', async () => {
  let sessions = 0;
  const app = await openApps({
    host: host(['apps.open', 'apps.attach', 'apps.close'], {
      'hatch.host.apps.open': () => ({
        sessionId: `s${++sessions}`,
        presentation: 'embedded',
      }),
      'hatch.host.apps.attach': { attached: true },
      'hatch.host.apps.close': null,
    }),
  });
  // Live Apps by name, an undeployed one marked, archived ones left out.
  expect(app.shows('text:Harvest log')).toBe(true);
  expect(app.shows('text:Building')).toBe(true);
  expect(app.shows('text:Old plot')).toBe(false);
  // The icon is read with the token, at twice the avatar's size.
  await app.waitUntil(() =>
    app
      .requests()
      .some((request) => request.url.endsWith('/api/app/a1/icon?v=k1&size=64')),
  );
  await app.press('text:Seed swap');
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  expect(calls(app, 'apps.open').map((call) => call.data)).toEqual([
    {
      appId: 'a1',
      slug: 'seed-swap',
      name: 'Seed swap',
      runtime: 'native',
      surface: 'app',
      route: '',
    },
  ]);
  const attach = calls(app, 'apps.attach')[0].data as Record<string, string>;
  expect(attach.sessionId).toBe('s1');
  expect(attach.viewId).toMatch(/^hatch-app-[0-9a-f]{32}$/);
  expect(app.shows('label:Seed swap, Running')).toBe(true);
  // Another App opens beside it; the first keeps running.
  await app.press('text:Harvest log');
  await app.waitUntil(() => calls(app, 'apps.attach').length === 2);
  expect(
    (calls(app, 'apps.open')[1].data as Record<string, string>).runtime,
  ).toBe('web');
  expect(calls(app, 'apps.close')).toEqual([]);
  // Back to the first: no second session, its view attached again.
  await app.press('text:Seed swap');
  await app.waitUntil(() => calls(app, 'apps.attach').length === 3);
  expect(calls(app, 'apps.open').length).toBe(2);
  expect(calls(app, 'apps.attach')[2].data).toMatchObject({ sessionId: 's1' });
  await app.press('text:Close');
  await app.waitFor('text:Seed swap is closed');
  expect(calls(app, 'apps.close').map((call) => call.data)).toEqual([
    { sessionId: 's1' },
  ]);
  // An App that is not deployed has nothing to open.
  await app.press('text:Compost timer');
  await app.waitFor('text:Compost timer is being built');
  expect(calls(app, 'apps.open').length).toBe(2);
});

test('follows the host ending a session, and opens it again', async () => {
  let sessions = 0;
  const app = await openApps({
    host: host(['apps.open', 'apps.attach', 'apps.close'], {
      'hatch.host.apps.open': (data: unknown) =>
        (data as { appId: string }).appId === 'a2'
          ? { sessionId: 'gone' }
          : { sessionId: `s${++sessions}` },
      // The host lost `gone` before the view came to it.
      'hatch.host.apps.attach': (data: unknown) => ({
        attached: (data as { sessionId: string }).sessionId !== 'gone',
      }),
      'hatch.host.apps.close': null,
    }),
  });
  await app.press('text:Seed swap');
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  await app.host.send('hatch.host.apps.closed', {
    sessionId: 's1',
    reason: 'crashed',
  });
  await app.waitFor('text:Seed swap stopped unexpectedly');
  expect(app.shows('label:Seed swap, Running')).toBe(false);
  await app.press('text:Open');
  await app.waitUntil(() => calls(app, 'apps.attach').length === 2);
  expect(calls(app, 'apps.attach')[1].data).toMatchObject({ sessionId: 's2' });
  // A session the host no longer has shows as closed.
  await app.press('text:Harvest log');
  await app.waitFor('text:Harvest log is closed');
  expect(calls(app, 'apps.attach')[2].data).toMatchObject({
    sessionId: 'gone',
  });
  expect(app.shows('label:Harvest log, Running')).toBe(false);
});

test('says why the host could not open an App, and tries again', async () => {
  let refuse = true;
  const app = await openApps({
    host: host(['apps.open', 'apps.close', 'url.open'], {
      'hatch.host.apps.open': () =>
        refuse
          ? { error: { code: 'too_many', message: 'At most 12 Apps.' } }
          : { sessionId: 's1', presentation: 'external' },
      'hatch.host.apps.close': null,
      'hatch.host.url.open': { opened: true },
    }),
  });
  await app.press('text:Seed swap');
  await app.waitFor('text:Too many Apps are open. Close one, then try again.');
  expect(app.shows('label:Seed swap, Could not open')).toBe(true);
  refuse = false;
  await app.press('text:Try again');
  // Without `apps.attach` the host shows the App itself.
  await app.waitFor('text:Seed swap is open in its own window');
  await app.press('text:Show again');
  await app.waitUntil(() => calls(app, 'apps.open').length === 3);
  expect(calls(app, 'apps.close')).toEqual([]);
});

test('asks nothing more of an App closed while Show again reads it', async () => {
  let slow = false;
  const app = await openApps({
    clock: {},
    network: network(() => (slow ? 5_000 : 0)),
    host: host(['apps.open', 'apps.close'], {
      'hatch.host.apps.open': { sessionId: 's1', presentation: 'external' },
      'hatch.host.apps.close': null,
    }),
  });
  await app.press('text:Seed swap');
  await app.waitFor('text:Seed swap is open in its own window');
  slow = true;
  await app.press('text:Show again');
  await app.press('text:Close');
  await app.waitFor('text:Seed swap is closed');
  await app.clock?.runFor(5_000);
  expect(calls(app, 'apps.open').length).toBe(1);
  expect(calls(app, 'apps.close').map((call) => call.data)).toEqual([
    { sessionId: 's1' },
  ]);
});

test('keeps an App whose view the host could not attach, and attaches it again', async () => {
  let refuse = true;
  const app = await openApps({
    host: host(['apps.open', 'apps.attach', 'apps.close'], {
      'hatch.host.apps.open': { sessionId: 's1', presentation: 'embedded' },
      'hatch.host.apps.attach': () => {
        if (refuse) throw new Error('The host timed out.');
        return { attached: true };
      },
      'hatch.host.apps.close': null,
    }),
  });
  await app.press('text:Seed swap');
  // A failed call says nothing of the session: it still runs, and is kept.
  await app.waitFor('text:Could not show Seed swap here');
  expect(app.shows('label:Seed swap, Running')).toBe(true);
  refuse = false;
  await app.press('text:Try again');
  await app.waitUntil(() => calls(app, 'apps.attach').length === 2);
  expect(calls(app, 'apps.attach')[1].data).toMatchObject({ sessionId: 's1' });
  expect(app.shows('text:Could not show Seed swap here')).toBe(false);
  expect(calls(app, 'apps.open').length).toBe(1);
  expect(calls(app, 'apps.close')).toEqual([]);
});

test('keeps an App running when the host could not close it', async () => {
  let fail = true;
  const app = await openApps({
    host: host(['apps.open', 'apps.close'], {
      'hatch.host.apps.open': { sessionId: 's1', presentation: 'external' },
      'hatch.host.apps.close': () => {
        if (fail) throw new Error('The host is busy.');
        return null;
      },
    }),
  });
  await app.press('text:Seed swap');
  await app.waitFor('text:Seed swap is open in its own window');
  await app.press('text:Close');
  await app.waitFor('text:Could not close the App');
  // Close still reaches it, and the cleanup would too.
  expect(app.shows('text:Seed swap is open in its own window')).toBe(true);
  expect(app.shows('label:Seed swap, Running')).toBe(true);
  fail = false;
  await app.press('text:Close');
  await app.waitFor('text:Seed swap is closed');
  expect(calls(app, 'apps.close').length).toBe(2);
});

test('keeps a running App that left the list, and says when the list could not be read', async () => {
  let listed: readonly unknown[] | null = APPS;
  const app = await openApps({
    network: network(undefined, () => listed),
    host: host(['apps.open', 'apps.close'], {
      'hatch.host.apps.open': { sessionId: 's1', presentation: 'external' },
      'hatch.host.apps.close': null,
    }),
  });
  await app.press('text:Seed swap');
  await app.waitFor('text:Seed swap is open in its own window');
  // The instance is out of reach: the list stays, and says so.
  listed = null;
  await app.press('label:Refresh');
  await app.waitFor('text:Could not refresh your Apps');
  expect(app.shows('text:Harvest log')).toBe(true);
  // Every App deleted elsewhere while Seed swap runs: it stays until the
  // user closes it.
  listed = [];
  await app.press('text:Try again');
  await app.waitUntil(() => !app.shows('text:Could not refresh your Apps'));
  expect(app.shows('text:Harvest log')).toBe(false);
  expect(app.shows('label:Seed swap, Running')).toBe(true);
  // With only that App listed, a failed refresh still says so.
  listed = null;
  await app.press('label:Refresh');
  await app.waitFor('text:Could not refresh your Apps');
  listed = [];
  await app.press('text:Try again');
  await app.waitUntil(() => !app.shows('text:Could not refresh your Apps'));
  await app.press('text:Close');
  await app.waitUntil(() => !app.shows('label:Seed swap, Running'));
  expect(app.shows('text:Seed swap')).toBe(false);
  expect(calls(app, 'apps.close').map((call) => call.data)).toEqual([
    { sessionId: 's1' },
  ]);
});

test('opens an App in the browser where the host runs no Apps', async () => {
  const app = await openApps({
    host: host(['url.open'], { 'hatch.host.url.open': { opened: true } }),
  });
  await app.press('text:Seed swap');
  await app.waitFor('text:This app cannot run Apps');
  await app.press('text:Open in browser');
  await app.waitUntil(() => calls(app, 'url.open').length === 1);
  expect(calls(app, 'url.open')[0].data).toEqual({
    url: `${ORIGIN}/app/seed-swap/`,
    mode: 'browser',
  });
});

test('shows the Apps tab beside Agent on a phone', async () => {
  for (const platform of ['ios', 'android'] as const) {
    const app = await open('./main.tsx', {
      platform,
      network: network(),
      host: host(['apps.open', 'apps.attach', 'apps.close'], {
        'hatch.host.apps.open': { sessionId: 's1' },
        'hatch.host.apps.attach': { attached: true },
        'hatch.host.apps.close': null,
      }),
    });
    await app.waitFor('label:Apps');
    await app.press('label:Apps');
    await app.waitFor('text:Seed swap');
    await app.press('text:Seed swap');
    await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  }
});

test('writes an instance origin, and blocks the handoff, as the URL standard does', () => {
  for (const [spelling, origin] of [
    ['https://127.1', 'https://127.0.0.1'],
    ['https://0x7f.0.0.1', 'https://127.0.0.1'],
    ['https://2130706433:8443', 'https://127.0.0.1:8443'],
    ['https://[0:0:0:0:0:0:0:1]', 'https://[::1]'],
    ['https://HATCH.Example.TEST:443/', 'https://hatch.example.test'],
    ['http://127.1:3000', 'http://127.0.0.1:3000'],
  ])
    expect({ spelling, origin: instanceOrigin(spelling) }).toEqual({
      spelling,
      origin,
    });
  expect(instanceOrigin('http://10.1')).toBe(null);
  for (const instance of ['https://127.1', 'https://127.0.0.1'])
    for (const link of [
      'https://127.1/api/auth/handoffs/h1',
      'https://0x7f.0.0.1/api/auth/handoffs/h1',
      'https://127.0.0.1/api/auth/handoffs/h1',
      'https://127.0.0.1./api/auth/handoffs/h1',
      'https://127.0.0.1%2e/api/auth/handoffs/h1',
      'http://127.0.0.1/api/auth/handoffs/h1',
      'https://[::ffff:127.0.0.1]/api/auth/handoffs/h1',
      'https://[0:0:0:0:0:ffff:7f00:1]:8443/api/auth/handoffs/h1',
      '/api/auth/handoffs/h1',
    ])
      expect({ instance, link, url: openableLink(link, instance) }).toEqual({
        instance,
        link,
        url: null,
      });
  for (const link of [
    'https://hatch.example.test./api/auth/handoffs/h1',
    'https://hatch.example.test%2e/api/auth/handoffs/h1',
    'http://hatch.example.test:8080/api/auth/handoffs/h1',
    '/API/Auth/Handoffs/h1',
    'https://hatch.example.test//api//auth/handoffs/h1',
  ])
    expect({ link, url: openableLink(link, ORIGIN) }).toEqual({
      link,
      url: null,
    });
  expect(openableLink('/apps/seeds', 'https://127.1')).toBe(
    'https://127.0.0.1/apps/seeds',
  );
});

test('shows the details a link names by slug, and opens other pages outside', async () => {
  const app = await openApps({
    host: host(['url.open', 'links'], {
      'hatch.host.url.open': { opened: true },
    }),
  });
  await app.host.send('hatch.host.link.open', {
    path: '/app/harvest-log/manage',
  });
  await app.waitFor('text:Manage on the web');
  expect(app.shows('text:Harvest log')).toBe(true);
  expect(app.shows('text:Deployed')).toBe(true);
  // A page this UI has no screen for opens on the instance, outside.
  await app.host.send('hatch.host.link.open', {
    path: '/app/harvest-log/data?table=rows',
  });
  await app.waitUntil(() => calls(app, 'url.open').length === 1);
  expect(calls(app, 'url.open')[0].data).toEqual({
    url: `${ORIGIN}/app/harvest-log/data?table=rows`,
    mode: 'browser',
  });
  // A reserved page never opens.
  await app.host.send('hatch.host.link.open', {
    path: '/api/auth/handoffs/h1',
  });
  await app.wait(500);
  expect(calls(app, 'url.open')).toHaveLength(1);
  expect(app.shows('text:Manage on the web')).toBe(true);
  // The section's own page: the list, with the details gone from over it.
  await app.host.send('hatch.host.link.open', { path: '/apps' });
  await app.waitUntil(() => !app.shows('text:Manage on the web'));
  expect(app.shows('text:Seed swap')).toBe(true);
  // And with no App shown beside it.
  await app.press('text:Seed swap');
  await app.waitFor('text:This app cannot run Apps');
  await app.host.send('hatch.host.link.open', { path: '/apps' });
  await app.waitUntil(() => !app.shows('text:This app cannot run Apps'));
});

test('opens no App a link asked for once a newer link shows the list', async () => {
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: network(undefined, undefined, () => 3_000),
    host: host(['apps.open', 'apps.attach', 'apps.close', 'links'], {
      'hatch.host.apps.open': { sessionId: 's1', presentation: 'embedded' },
      'hatch.host.apps.attach': { attached: true },
      'hatch.host.apps.close': null,
    }),
  });
  await app.waitFor('label:Apps');
  // While the list is still read: an App, then the section itself.
  await app.host.send('hatch.host.link.open', { path: '/app/seed-swap' });
  await app.host.send('hatch.host.link.open', { path: '/apps' });
  await app.waitFor('text:Seed swap');
  await app.wait(500);
  expect(calls(app, 'apps.open')).toEqual([]);
  // The App opens once it is asked for again.
  await app.host.send('hatch.host.link.open', { path: '/app/seed-swap' });
  await app.waitUntil(() => calls(app, 'apps.open').length === 1);
  // And an App asked for after the list was asked for opens too.
  await app.host.send('hatch.host.link.open', { path: '/apps' });
  await app.host.send('hatch.host.link.open', { path: '/app/harvest-log' });
  await app.waitUntil(() => calls(app, 'apps.open').length === 2);
});
