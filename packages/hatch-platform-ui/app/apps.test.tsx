/**
 * The Apps section of the built-in bundle (`main.tsx`) on a host that plays
 * `hatch.host.apps.*` and an instance stubbed here: an App opens in the
 * host's view and closes, follows the host ending it, says why the host
 * could not open it, and opens in the browser where the host runs no Apps.
 * Also: the instance origin and the links a chat may open, as NSH's own
 * `URL` writes them (the runtime the UI ships on, not Node's).
 */
import type { ReservedRegion } from 'nsh';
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
    view: { currentVersion: 2, currentSourceCommit: 'c0ffee' },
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

/** `ListApps` and `GetApp` of an instance older than the Apps' frontend
 * runtimes: an App with a page (as its capabilities say) names none. */
function oldInstance(): OpenOptions['network'] {
  const apps = [
    { ...APPS[0], view: { currentVersion: 4, capabilities: ['frontend'] } },
    { ...APPS[1], view: { currentVersion: 2, capabilities: ['backend'] } },
  ];
  return {
    [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => {
      if (request.url.endsWith('/hatch.platform.v1.AppService/ListApps'))
        return { body: { resources: apps } };
      if (request.url.endsWith('/hatch.platform.v1.AppService/GetApp')) {
        const { id } = JSON.parse(request.body ?? '{}') as { id: string };
        return { body: { resource: apps.find((app) => app.id === id) } };
      }
      return { status: 404, body: { code: 'not_found' } };
    },
    [`GET ${ORIGIN}/*`]: { status: 404, body: 'Not found' },
  };
}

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

/** Where the Apps section's control is: Home has a heading of that name. */
const appsTab = (app: App) => {
  const heading = app.accessibility('label:Apps >> nth=0')?.role === 'header';
  return app.layout(`label:Apps >> nth=${heading ? 1 : 0}`)!;
};

test('reads the Apps again when the instance says they changed', async () => {
  let listed: readonly unknown[] = APPS;
  let changed = false;
  let resync = false;
  const app = await openApps({
    host: host(['apps.open']),
    network: {
      [`GET ${ORIGIN}/api/events`]: (): StubResponse => {
        const event = changed ? { type: 'apps.updated' } : { type: 'other' };
        const body = resync
          ? 'event: resync\ndata: {}\n\n'
          : `event: platform\ndata: ${JSON.stringify(event)}\n\n`;
        changed = resync = false;
        return { headers: { 'content-type': 'text/event-stream' }, body };
      },
      ...(network(undefined, () => listed) as object),
    },
  });
  expect(app.shows('text:Harvest log')).toBe(true);
  // Deleted elsewhere: gone well before the list's own next read.
  listed = [APPS[0]];
  changed = true;
  await app.waitUntil(() => !app.shows('text:Harvest log'));
  expect(app.shows('text:Seed swap')).toBe(true);
  // One that changed while the stream was down: it only says that it is
  // connected again.
  listed = APPS;
  resync = true;
  await app.waitFor('text:Harvest log');
});

test('offers a new version of an App that runs, and loads one whose data changed again', async () => {
  let view: Record<string, unknown> = {
    currentVersion: 4,
    dataSchemaHash: 'a',
    frontend: { runtime: 'native' },
  };
  const release = (next: Record<string, unknown>) => {
    view = { ...view, ...next };
  };
  let sessions = 0;
  const app = await openApps({
    clock: {},
    host: host(['apps.open', 'apps.attach', 'apps.close'], {
      'hatch.host.apps.open': () => ({
        sessionId: `s${++sessions}`,
        presentation: 'embedded',
      }),
      'hatch.host.apps.attach': { attached: true },
      'hatch.host.apps.close': null,
    }),
    network: network(undefined, () => [{ ...APPS[0], view }, APPS[1]]),
  });
  // The list is read every 30 seconds.
  const readAgain = () => app.clock?.runFor(30_000);
  await app.press('text:Seed swap');
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);

  // The page that runs works as before: the user loads the new one.
  release({ currentVersion: 5 });
  await readAgain();
  await app.waitFor('text:A new version of Seed swap is available');
  await app.clock?.runFor(60_000);
  expect(app.shows('text:A new version of Seed swap is available')).toBe(false);
  expect(calls(app, 'apps.close')).toHaveLength(0);

  // Its data is another now: it says so, and loads again by itself.
  release({ currentVersion: 6, dataSchemaHash: 'b' });
  await readAgain();
  await app.waitFor('text:Seed swap was updated');
  expect(calls(app, 'apps.close')).toHaveLength(0);
  await app.clock?.runFor(8_000);
  await app.waitUntil(() => calls(app, 'apps.attach').length === 2);
  expect(calls(app, 'apps.close')).toHaveLength(1);
  await app.clock?.runFor(60_000);
  expect(app.shows('text:Seed swap was updated')).toBe(false);
  expect(calls(app, 'apps.open')).toHaveLength(2);

  // Out of sight it says nothing, and is ready when the user comes back.
  await app.press('label:Agent');
  release({ currentVersion: 7, dataSchemaHash: 'c' });
  await readAgain();
  await app.waitUntil(() => calls(app, 'apps.open').length === 3);
  expect(app.shows('text:Seed swap was updated')).toBe(false);
});

test('loads an App that Hatch started for its server again only once it shows', async () => {
  let view: Record<string, unknown> = {
    currentVersion: 4,
    dataSchemaHash: 'a',
    frontend: { runtime: 'native' },
  };
  let lists = 0;
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    clock: {},
    host: host(['apps.open', 'apps.attach', 'apps.close', 'servers'], {
      'hatch.host.apps.open': { sessionId: 's2', presentation: 'embedded' },
      'hatch.host.apps.attach': { attached: true },
      'hatch.host.apps.close': null,
    }),
    network: network(undefined, () => {
      lists++;
      return [{ ...APPS[0], view }, APPS[1]];
    }),
  });
  await app.waitFor('label:Apps');
  // Hatch started it at login; the user has not been to Apps yet.
  await app.host.send('hatch.host.servers.changed', {
    servers: [{ sessionId: 's1', appId: 'a1', reachable: true }],
  });
  await app.waitUntil(() => lists > 0);

  // Its server would end with it, and could not start off screen.
  view = { ...view, currentVersion: 5, dataSchemaHash: 'b' };
  const before = lists;
  await app.clock?.runFor(30_000);
  await app.waitUntil(() => lists > before);
  await app.clock?.runFor(30_000);
  expect(calls(app, 'apps.close')).toEqual([]);

  await app.press('label:Apps');
  await app.press('text:Seed swap');
  await app.waitFor('text:Seed swap was updated');
  await app.clock?.runFor(8_000);
  await app.waitUntil(() => attached(app, 's2').length === 1);
  expect(calls(app, 'apps.close')[0].data).toMatchObject({ sessionId: 's1' });
});

test('hears on a phone of the theme and of the Apps over one connection', async () => {
  let listed: readonly unknown[] = APPS;
  let sent = '';
  const app = await openApps({
    platform: 'ios',
    width: 390,
    height: 844,
    host: host(['apps.open', 'theme'], { 'hatch.host.theme.changed': null }),
    network: {
      [`GET ${ORIGIN}/api/events`]: (): StubResponse => {
        const body = sent;
        sent = '';
        return { headers: { 'content-type': 'text/event-stream' }, body };
      },
      ...(network(undefined, () => listed) as object),
    },
  });
  const told = () =>
    app.host.posts().filter((post) => post.name === 'hatch.host.theme.changed')
      .length;
  expect(app.shows('text:Harvest log')).toBe(true);
  const before = told();
  // Both at once, then a stream that was down for both.
  listed = [APPS[0]];
  sent = ['theme.updated', 'apps.updated']
    .map((type) => `event: platform\ndata: ${JSON.stringify({ type })}\n\n`)
    .join('');
  await app.waitUntil(() => !app.shows('text:Harvest log'));
  expect(told()).toBe(before + 1);
  listed = APPS;
  sent = 'event: resync\ndata: {}\n\n';
  await app.waitFor('text:Harvest log');
  expect(told()).toBe(before + 2);
});

test('opens the App a link names by a slug it had before a rename', async () => {
  const usual = network() as Record<
    string,
    (request: StubRequest) => StubResponse
  >;
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    host: host(['apps.open', 'apps.attach', 'apps.close', 'links'], {
      'hatch.host.apps.open': { sessionId: 's1', presentation: 'embedded' },
      'hatch.host.apps.attach': { attached: true },
    }),
    network: {
      ...(network() as object),
      [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => {
        const body = JSON.parse(request.body ?? '{}') as {
          id?: string;
          byAddress?: boolean;
        };
        // As the instance: an old slug counts only where it is asked for.
        return usual[`POST ${ORIGIN}/*`](
          body.id === 'seed-exchange' && body.byAddress
            ? { ...request, body: JSON.stringify({ id: 'a1' }) }
            : request,
        );
      },
    },
  });
  await app.waitFor('label:Apps');
  // A cold start: the Apps were never listed under the old slug.
  await app.host.send('hatch.host.link.open', {
    path: '/app/seed-exchange#plots/3',
  });
  await app.waitUntil(() => calls(app, 'apps.open').length === 1);
  expect(calls(app, 'apps.open')[0].data).toMatchObject({
    appId: 'a1',
    route: 'plots/3',
  });
  // One no App ever had still says so.
  await app.host.send('hatch.host.link.open', { path: '/app/never-was' });
  await app.waitFor('text:Could not open never-was');
});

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
  // Live Apps by name, an undeployed one marked, archived ones last.
  expect(app.shows('text:Harvest log')).toBe(true);
  expect(app.shows('text:Building')).toBe(true);
  const names = ['Archived', 'Compost timer', 'Old plot', 'Seed swap'];
  expect(app.texts().filter((text) => names.includes(text))).toEqual([
    'Compost timer',
    'Seed swap',
    'Archived',
    'Old plot',
  ]);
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
    { sessionId: 's1', byUser: true },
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

test('names WebView2 only where the Windows host shows no web at all', async () => {
  for (const [platform, shown, text] of [
    ['windows', [], /needs Microsoft Edge WebView2/],
    // An App with a frontend this host does not know.
    ['windows', ['apps.attach', 'pages'], /cannot show this kind of App/],
    ['macos', [], /cannot show this kind of App/],
  ] as const) {
    const app = await openApps({
      platform,
      host: host(['apps.open', 'apps.close', 'url.open', ...shown], {
        'hatch.host.apps.open': {
          error: { code: 'unsupported_runtime', message: 'No.' },
        },
      }),
    });
    await app.press('text:Seed swap');
    await app.waitFor('text:Could not open Seed swap');
    expect(app.texts().filter((line) => text.test(line)).length).toBe(1);
  }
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

test('points to the browser when another site answered in place of an App', async () => {
  const app = await openApps({
    host: host(['apps.open', 'apps.close', 'url.open'], {
      'hatch.host.apps.open': {
        error: { code: 'page_refused', message: 'Led to another site.' },
      },
      'hatch.host.url.open': { opened: true },
    }),
  });
  await app.press('text:Seed swap');
  await app.waitFor(
    'text:Another site answered in place of the App, such as a sign-in page in front of the instance. Open it in your browser instead.',
  );
});

test('tells an App an old instance cannot show here from one without a page', async () => {
  const app = await openApps({
    network: oldInstance(),
    host: host(['apps.open', 'apps.attach', 'apps.close', 'url.open']),
  });
  await app.press('text:Seed swap');
  await app.waitFor(
    'text:This instance is too old to show its Apps here. Open the App in your browser, or update the instance.',
  );
  expect(app.shows('label:Open in browser')).toBe(true);
  await app.press('text:Harvest log');
  await app.waitFor('text:Harvest log has no screen');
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
    { sessionId: 's1', byUser: true },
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
    { sessionId: 's1', byUser: true },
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
  await app.waitFor('text:Versions and deployments');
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
  expect(app.shows('text:Versions and deployments')).toBe(true);
  // The section's own page: the list, with the details gone from over it.
  await app.host.send('hatch.host.link.open', { path: '/apps' });
  await app.waitUntil(() => !app.shows('text:Versions and deployments'));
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

test('leaves the App the user picked while a link looks for one that is new', async () => {
  let listed: readonly unknown[] = [APPS[0]];
  let listDelay = 0;
  const app = await openApps({
    network: network(
      undefined,
      () => listed,
      () => listDelay,
    ),
    host: host(['apps.open', 'apps.attach', 'apps.close', 'links'], {
      'hatch.host.apps.open': { sessionId: 's1', presentation: 'embedded' },
      'hatch.host.apps.attach': { attached: true },
      'hatch.host.apps.close': null,
    }),
  });
  listed = APPS;
  listDelay = 2_000;
  await app.host.send('hatch.host.link.open', { path: '/app/harvest-log' });
  await app.press('text:Seed swap');
  await app.waitFor('text:Harvest log');
  await app.wait(500);
  expect(calls(app, 'apps.open').map((call) => call.data)).toMatchObject([
    { appId: 'a1' },
  ]);
});

/** A fold across a display `width` points wide at `x`. */
function fold(
  x: number,
  width: number,
  orientation: 'vertical' | 'horizontal' = 'vertical',
) {
  return {
    folds: [
      {
        bounds:
          orientation === 'vertical'
            ? { x, y: 0, width, height: 900 }
            : { x: 0, y: x, width: 800, height: width },
        orientation,
        state: 'flat',
        occludes: false,
      },
    ],
  };
}

/** The views the host was asked to show its sessions in, by session. */
const attached = (app: App, sessionId: string) =>
  calls(app, 'apps.attach')
    .map((call) => call.data as { sessionId: string; viewId: string })
    .filter((call) => call.sessionId === sessionId)
    .map((call) => call.viewId);

test('lays out around a fold the host reported before the UI listened', async () => {
  // The host reports the folds after `hello`; NSH keeps the event until
  // the UI listens. Here the first `hello` fails, so the fold comes while
  // nothing listens, and the UI hears it once it connects.
  const options = host(['window']);
  const handlers = options!.handlers!;
  const answer = handlers['hatch.host.hello'];
  let hellos = 0;
  const app = await open('./main.tsx', {
    platform: 'ios',
    width: 800,
    height: 900,
    network: network(),
    host: {
      handlers: {
        ...handlers,
        'hatch.host.hello': () => {
          hellos += 1;
          if (hellos === 1) throw new Error('not yet');
          return answer;
        },
      },
    },
  });
  await app.waitFor('text:Try again');
  await app.host.send('hatch.host.window.changed', fold(430, 20));
  await app.press('text:Try again');
  await app.waitFor('label:Apps');
  // 800 points would have a sidebar; over the fold, the tab bar.
  await app.waitUntil(() => appsTab(app).y > 700);
});

test('gives an App the whole width over the fold the host reports', async () => {
  const handlers = {
    'hatch.host.apps.open': { sessionId: 's1', presentation: 'embedded' },
    'hatch.host.apps.attach': { attached: true },
    'hatch.host.apps.close': null,
  };
  const app = await open('./main.tsx', {
    platform: 'ios',
    width: 800,
    height: 900,
    network: network(),
    host: host(['apps.open', 'apps.attach', 'apps.close', 'window'], handlers),
  });
  await app.waitFor('label:Apps');
  // 800 points with no fold: a sidebar, and one column at a time.
  expect(appsTab(app).y).toBeLessThan(400);
  await app.host.send('hatch.host.window.changed', fold(430, 20));
  // Over the fold the sections take the whole width, under a tab bar.
  await app.waitUntil(() => appsTab(app).y > 700);
  await app.press('label:Apps');
  await app.waitFor('text:Seed swap');
  await app.press('text:Seed swap');
  await app.waitUntil(() => attached(app, 's1').length === 1);
  // The App covers the list, on both sides of the fold.
  expect(app.shows('text:Harvest log')).toBe(false);
  const view = app.layout(`id:${attached(app, 's1')[0]}`)!;
  expect(view.x).toBe(0);
  expect(view.width).toBe(800);
  // It shows in the same view once the fold runs across the display (held
  // the other way).
  await app.host.send('hatch.host.window.changed', fold(440, 20, 'horizontal'));
  expect(app.shows('text:Harvest log')).toBe(false);
  expect(attached(app, 's1').length).toBe(1);
  // A fold too near the edge to leave the list room, on a window wide
  // enough for two columns: one column still, not two across the fold.
  await app.host.send('hatch.host.window.changed', fold(100, 20));
  await app.setViewport(1100, 900);
  await app.waitUntil(() => !app.shows('label:Me'));
  expect(app.shows('text:Harvest log')).toBe(false);
  expect(attached(app, 's1').length).toBe(1);
  await app.setViewport(800, 900);
  // No fold again: a sidebar.
  await app.host.send('hatch.host.window.changed', { folds: [] });
  await app.waitUntil(() => appsTab(app).y < 400);

  // A host without `window` is not listened to.
  const plain = await open('./main.tsx', {
    platform: 'ios',
    width: 800,
    height: 900,
    network: network(),
    host: host(['apps.open', 'apps.attach', 'apps.close'], handlers),
  });
  await plain.waitFor('label:Apps');
  await plain.host.send('hatch.host.window.changed', fold(430, 20));
  await plain.press('label:Apps');
  await plain.waitFor('text:Seed swap');
  await plain.press('text:Seed swap');
  await plain.waitUntil(() => attached(plain, 's1').length === 1);
  expect(plain.shows('text:Harvest log')).toBe(false);
});

test('runs an App beside the sections with another App, and keeps it while there is no room', async () => {
  let sessions = 0;
  const app = await open('./main.tsx', {
    platform: 'ios',
    width: 1180,
    height: 820,
    network: network(),
    host: host(['apps.open', 'apps.attach', 'apps.close'], {
      'hatch.host.apps.open': () => ({
        sessionId: `s${++sessions}`,
        presentation: 'embedded',
      }),
      'hatch.host.apps.attach': { attached: true },
      'hatch.host.apps.close': null,
    }),
  });
  await app.waitFor('label:Apps');
  await app.press('label:Apps');
  await app.waitFor('text:Harvest log');
  await app.longPress('text:Harvest log');
  await app.press('label:Open beside');
  await app.waitUntil(() => attached(app, 's1').length === 1);
  expect(
    (calls(app, 'apps.open')[0].data as Record<string, string>).appId,
  ).toBe('a2');
  // Another App in Apps, both shown and running: one each side.
  await app.press('text:Seed swap');
  await app.waitUntil(() => attached(app, 's2').length === 1);
  // The one beside does not name the window.
  expect(
    calls(app, 'apps.attach').map(
      ({ data }) => (data as { beside?: boolean }).beside,
    ),
  ).toEqual([true, undefined]);
  const beside = app.layout(`id:${attached(app, 's1')[0]}`)!;
  const front = app.layout(`id:${attached(app, 's2')[0]}`)!;
  expect(beside.x).toBeGreaterThan(front.x + front.width);
  expect(beside.hidden || front.hidden).toBe(false);
  // Another section, once the App that covers them is left: the App beside
  // stays.
  await app.press('label:Back');
  await app.press('label:Agent');
  await app.waitFor('text:No chats yet');
  expect(app.layout(`id:${attached(app, 's1')[0]}`)!.hidden).toBe(false);
  expect(calls(app, 'apps.close')).toEqual([]);
  // No room for two (a narrower window, a foldable closed): it keeps
  // running, and comes back in a new view when there is room again.
  await app.setViewport(600, 820);
  await app.waitUntil(() => !app.shows('label:Hide Harvest log'));
  await app.setViewport(1180, 820);
  await app.waitUntil(() => attached(app, 's1').length === 2);
  expect(calls(app, 'apps.close')).toEqual([]);
  // Hide: no longer beside, still running.
  await app.press('label:Hide Harvest log');
  await app.waitUntil(() => !app.shows('label:Hide Harvest log'));
  await app.press('label:Apps');
  expect(app.shows('label:Harvest log, Running')).toBe(true);
  // Beside again: the same session, in a new view.
  await app.longPress('text:Harvest log');
  await app.press('label:Open beside');
  await app.waitUntil(() => attached(app, 's1').length === 3);
  expect(calls(app, 'apps.open').length).toBe(2);
  // Close ends it, and only it.
  await app.press('label:Close Harvest log');
  await app.waitUntil(() => calls(app, 'apps.close').length === 1);
  expect(calls(app, 'apps.close')[0].data).toEqual({
    sessionId: 's1',
    byUser: true,
  });
  expect(app.shows('label:Seed swap, Running')).toBe(true);
  // Shown in Apps, an App beside leaves the side for Apps.
  let views = attached(app, 's2').length;
  await app.longPress('text:Seed swap');
  await app.press('label:Open beside');
  await app.waitUntil(() => app.shows('label:Hide Seed swap'));
  await app.waitUntil(() => attached(app, 's2').length > views);
  views = attached(app, 's2').length;
  await app.press('text:Seed swap');
  await app.waitUntil(() => !app.shows('label:Hide Seed swap'));
  await app.waitUntil(() => attached(app, 's2').length > views);
  expect(calls(app, 'apps.open').length).toBe(2);
});

test('opens an App beside on either side of a fold, and keeps it until the user closes it', async () => {
  let sessions = 0;
  const app = await open('./main.tsx', {
    platform: 'ios',
    width: 785,
    height: 900,
    network: network(),
    host: host(['apps.open', 'apps.attach', 'apps.close', 'window'], {
      'hatch.host.apps.open': () => ({
        sessionId: `s${++sessions}`,
        presentation: 'embedded',
      }),
      'hatch.host.apps.attach': { attached: true },
      'hatch.host.apps.close': null,
    }),
  });
  await app.waitFor('label:Apps');
  // An inner display folded at 425 points of 785, as an iPhone Duo's.
  await app.host.send('hatch.host.window.changed', fold(415, 20));
  await app.waitUntil(() => appsTab(app).y > 700);
  await app.press('label:Apps');
  await app.waitFor('text:Harvest log');
  await app.longPress('text:Harvest log');
  await app.press('label:Open beside');
  await app.waitUntil(() => attached(app, 's1').length === 1);
  // The sections left of the fold, under their tab bar; the App right of it.
  const view = app.layout(`id:${attached(app, 's1')[0]}`)!;
  expect(view.x).toBeGreaterThanOrEqual(435);
  expect(view.x + view.width).toBeLessThanOrEqual(785);
  const tab = app.layout('label:Me')!;
  expect(tab.y).toBeGreaterThan(700);
  expect(tab.x + tab.width).toBeLessThanOrEqual(415);
  // The host ended it: it stays beside, saying why, and opens again there.
  await app.host.send('hatch.host.apps.closed', {
    sessionId: 's1',
    reason: 'crashed',
  });
  await app.waitFor('text:Harvest log stopped unexpectedly');
  expect(app.shows('label:Hide Harvest log')).toBe(true);
  // The row's menu has an Open of its own, until it is gone.
  await app.waitUntil(() => !app.shows('label:Open in browser'));
  await app.press('text:Open');
  await app.waitUntil(() => attached(app, 's2').length === 1);
  // Closed from its row in Apps: no longer beside.
  await app.longPress('text:Harvest log');
  await app.press('label:Close');
  await app.waitUntil(() => calls(app, 'apps.close').length === 1);
  expect(calls(app, 'apps.close')[0].data).toEqual({
    sessionId: 's2',
    byUser: true,
  });
  await app.waitUntil(() => !app.shows('label:Hide Harvest log'));
  // A phone's width holds no App beside the sections: no Open beside.
  await app.host.send('hatch.host.window.changed', { folds: [] });
  await app.setViewport(400, 900);
  await app.longPress('text:Seed swap');
  await app.waitFor('label:Open in browser');
  expect(app.shows('label:Open beside')).toBe(false);
});

test("keeps the sections and an App beside clear of the window's side insets", async () => {
  const handlers = {
    'hatch.host.apps.open': { sessionId: 's1', presentation: 'embedded' },
    'hatch.host.apps.attach': { attached: true },
    'hatch.host.apps.close': null,
  };
  const capabilities = ['apps.open', 'apps.attach', 'apps.close', 'window'];
  /** Whether a view stays inside the window less its side insets. */
  const inside = (
    view: { x: number; width: number },
    width: number,
    left: number,
    right: number,
  ) => view.x >= left && view.x + view.width <= width - right;

  // A phone held sideways, no fold: a sidebar, and an App beside in two
  // equal halves. An iPhone, its camera on one side and the same inset on
  // the other; an Android phone, its cutout on one side and its three-button
  // navigation bar on the other.
  for (const [platform, width, height, left, right, bottom] of [
    ['ios', 932, 430, 59, 59, 21],
    ['android', 915, 412, 32, 48, 0],
  ] as const) {
    const phone = await open('./main.tsx', {
      platform,
      width,
      height,
      safeArea: { left, right, bottom },
      network: network(),
      host: host(capabilities, handlers),
    });
    await phone.waitFor('label:Apps');
    expect(inside(appsTab(phone), width, left, right)).toBe(true);
    expect(appsTab(phone).y).toBeLessThan(200);
    await phone.press('label:Apps');
    await phone.waitFor('text:Harvest log');
    await phone.longPress('text:Harvest log');
    // The row's menu, a sheet across the screen, keeps its items clear too.
    await phone.waitFor('label:Open beside');
    expect(inside(phone.layout('label:Open beside')!, width, left, right)).toBe(
      true,
    );
    await phone.press('label:Open beside');
    await phone.waitUntil(() => attached(phone, 's1').length === 1);
    const half = phone.layout(`id:${attached(phone, 's1')[0]}`)!;
    expect(inside(half, width, left, right)).toBe(true);
    expect(half.x).toBeGreaterThan(width / 2);
    expect(inside(phone.layout('label:Me')!, width, left, right)).toBe(true);
  }
});

test('puts the tabs and Back of an iPhone Duo in the strip under its status bar', async () => {
  const handlers = {
    'hatch.host.apps.open': { sessionId: 's1', presentation: 'embedded' },
    'hatch.host.apps.attach': { attached: true },
    'hatch.host.apps.close': null,
  };
  // The open display, held either way, and the closed one.
  for (const [width, height, left, right] of [
    [951, 669, 0, 84],
    [951, 669, 84, 0],
    [466, 678, 0, 84],
  ] as const) {
    const open_ = width > height;
    const duo = await open('./main.tsx', {
      platform: 'ios',
      width,
      height,
      safeArea: { left, right, bottom: 34 },
      network: network(),
      host: host(
        ['apps.open', 'apps.attach', 'apps.close', 'window'],
        handlers,
      ),
    });
    const inStrip = ({ x, width: wide }: { x: number; width: number }) =>
      left > 0 ? x + wide <= left : x >= width - right;
    await duo.waitFor('label:Apps');
    if (open_)
      await duo.host.send('hatch.host.window.changed', fold(455.5, 40));
    // One under the other, each large enough for a finger.
    expect(inStrip(appsTab(duo))).toBe(true);
    const tab = appsTab(duo);
    expect(duo.layout('label:Me')!.y - tab.y).toBeGreaterThanOrEqual(88);
    expect(tab.width).toBeGreaterThanOrEqual(44);
    await duo.press('label:Apps');
    await duo.waitFor('text:Seed swap');
    await duo.press('text:Seed swap');
    await duo.waitUntil(() => attached(duo, 's1').length === 1);
    // The App has the whole width beside the strip, over the fold too; Back
    // and its own controls take the tabs' place.
    const view = duo.layout(`id:${attached(duo, 's1')[0]}`)!;
    expect(view.x).toBe(left);
    expect(view.width).toBe(width - left - right);
    // And the whole height, without a bar.
    expect(view.y).toBe(0);
    expect(view.height).toBe(height);
    expect(inStrip(duo.layout('label:Back')!)).toBe(true);
    expect(inStrip(duo.layout('label:Reload')!)).toBe(true);
    expect(duo.shows('label:Me')).toBe(false);
    // Folding and unfolding leaves it running as it is.
    await duo.host.send(
      'hatch.host.window.changed',
      open_ ? { folds: [] } : fold(200, 40),
    );
    await duo.press('label:Back');
    await duo.waitFor('label:Me');
    expect(attached(duo, 's1').length).toBe(1);
    expect(duo.shows('label:Back')).toBe(false);
  }
});

test('gives the controls of an iPad window the corner, not a column', async () => {
  // A window that is not full screen: the system's controls float over its
  // top left corner, and its left inset is what clears them there. The
  // status bar's region stays where the display has it.
  const controls = {
    kind: 'occlusion',
    bounds: { origin: { x: 21, y: 21 }, size: { width: 41, height: 22 } },
  } as const;
  const statusBar = {
    kind: 'occlusion',
    bounds: { origin: { x: 0, y: 0 }, size: { width: 834, height: 32 } },
  } as const;
  // On an iPad held sideways NSH reports that bar as if held upright.
  const statusBarSideways = {
    kind: 'occlusion',
    bounds: { origin: { x: 0, y: 0 }, size: { width: 32, height: 834 } },
  } as const;
  const windowed = (width: number, bar = statusBar as ReservedRegion) =>
    open('./main.tsx', {
      platform: 'ios',
      width,
      height: 950,
      safeArea: { top: 10, bottom: 10, left: 66 },
      reservedRegions: [bar, controls],
      network: network(),
      host: host([]),
    });
  // Wide: the sidebar's name makes room, the sections below do not.
  const wide = await windowed(900);
  await wide.waitFor('label:Apps');
  expect(wide.layout('text:Hatch')!.x).toBeGreaterThanOrEqual(66);
  expect(appsTab(wide).x).toBeLessThan(21);
  await wide.press('label:Apps');
  await wide.waitFor('text:Harvest log');
  // The page beside the sidebar is nowhere near the controls.
  expect(wide.layout('text:/^apps$/i >> nth=1')!.x).toBeLessThan(240 + 66);

  const sideways = await windowed(900, statusBarSideways);
  await sideways.waitFor('label:Apps');
  expect(appsTab(sideways).x).toBeLessThan(21);

  // Narrow: the page's bar makes room and its title goes below, at the
  // page's own margin; the tab bar has the whole width.
  const narrow = await windowed(600);
  await narrow.waitFor('label:Apps');
  await narrow.press('label:Apps');
  await narrow.waitFor('text:Harvest log');
  const title = narrow.layout('text:Apps >> nth=0')!;
  expect(title.x).toBeLessThan(66);
  expect(title.y).toBeGreaterThanOrEqual(43);
  expect(narrow.layout('label:Home')!.x).toBeLessThan(66);
  // A page above it: its back button clears the controls.
  await narrow.press('text:Harvest log');
  await narrow.waitFor('label:Back');
  expect(narrow.layout('label:Back')!.x).toBeGreaterThanOrEqual(66);
  // Its title is after the button.
  const back = narrow.layout('label:Back')!;
  expect(narrow.layout('text:Harvest log >> nth=0')!.x).toBeGreaterThanOrEqual(
    back.x + back.width,
  );
});

test('keeps the whole side clear where the inset is not the window controls', async () => {
  const region = (x: number, y: number, width: number, height: number) =>
    ({
      kind: 'occlusion',
      bounds: { origin: { x, y }, size: { width, height } },
    }) as const;
  for (const [width, height, left, reserved] of [
    // An iPhone held sideways, its camera halfway down the side.
    [932, 430, 59, [region(11, 152, 37, 126)]],
    // An iPhone Duo's open display, its status bar down the left side.
    [951, 669, 84, [region(0, 0, 84, 669)]],
    // One down the side that reaches as far as a corner's, listed after it.
    [951, 669, 66, [region(21, 21, 41, 22), region(0, 0, 62, 669)]],
  ] as const) {
    const app = await open('./main.tsx', {
      platform: 'ios',
      width,
      height,
      safeArea: { left, bottom: 21 },
      reservedRegions: [...reserved],
      network: network(),
      host: host([]),
    });
    await app.waitFor('label:Apps');
    if (app.shows('text:Hatch')) {
      expect(appsTab(app).x).toBeGreaterThanOrEqual(left);
      expect(app.layout('text:Hatch')!.x).toBe(left + 16);
    } else {
      // Wide enough for the tabs: they stand in it, beside the page.
      expect(left).toBeGreaterThan(60);
      expect(app.layout('text:APPS')!.x).toBeGreaterThanOrEqual(left);
    }
  }
});

test('keeps an App beside only while it shows there', async () => {
  let sessions = 0;
  let failClose = true;
  let listed: readonly unknown[] | null = APPS;
  const app = await open('./main.tsx', {
    platform: 'ios',
    width: 1180,
    height: 820,
    network: network(undefined, () => listed),
    host: host(['apps.open', 'apps.attach', 'apps.close'], {
      'hatch.host.apps.open': (data: { appId: string }) => ({
        sessionId: `s${++sessions}`,
        // The host shows Seed swap in a window of its own.
        presentation: data.appId === 'a1' ? 'external' : 'embedded',
      }),
      'hatch.host.apps.attach': { attached: true },
      'hatch.host.apps.close': () => {
        if (failClose) throw new Error('The host timed out.');
        return null;
      },
    }),
  });
  await app.waitFor('label:Apps');
  await app.press('label:Apps');
  await app.waitFor('text:Harvest log');
  await app.longPress('text:Harvest log');
  await app.press('label:Open beside');
  await app.waitUntil(() => attached(app, 's1').length === 1);
  // The host could not close it: it runs as before, beside again.
  await app.press('label:Close Harvest log');
  await app.waitFor('text:Could not close the App');
  await app.waitUntil(() => app.shows('label:Hide Harvest log'));
  expect(app.shows('label:Harvest log, Running')).toBe(true);
  // An App the host shows outside the UI does not go beside.
  await app.longPress('text:Seed swap');
  await app.press('label:Open beside');
  await app.waitUntil(() => calls(app, 'apps.open').length === 2);
  await app.waitUntil(() => !app.shows('label:Hide Seed swap'));
  await app.longPress('text:Seed swap');
  await app.waitFor('label:Open in browser');
  expect(app.shows('label:Open beside')).toBe(false);
  await app.press('label:Open in browser');
  // An App beside that left the list, once the host ended it: no longer
  // beside.
  await app.longPress('text:Harvest log');
  await app.press('label:Open beside');
  await app.waitUntil(() => app.shows('label:Hide Harvest log'));
  await app.host.send('hatch.host.apps.closed', {
    sessionId: 's1',
    reason: 'crashed',
  });
  await app.waitFor('text:Harvest log stopped unexpectedly');
  listed = APPS.filter((listedApp) => listedApp.id !== 'a2');
  await app.press('label:More');
  await app.press('text:Refresh');
  await app.waitUntil(() => !app.shows('label:Hide Harvest log'));
  failClose = false;
});

test("downloads an App's source and repository where the host saves files", async () => {
  const app = await openApps({
    width: 1100,
    height: 1100,
    host: host(['url.open', 'links', 'downloads'], {
      'hatch.host.url.open': { opened: true },
    }),
  });
  await app.host.send('hatch.host.link.open', {
    path: '/app/harvest-log/manage',
  });
  await app.press('text:Source code');
  await app.press('text:Git repository');
  await app.waitUntil(() => calls(app, 'url.open').length === 2);
  expect(calls(app, 'url.open').map((call) => call.data)).toEqual([
    { url: `${ORIGIN}/api/app/a2/download?mode=source`, mode: 'download' },
    { url: `${ORIGIN}/api/app/a2/download?mode=repo`, mode: 'download' },
  ]);
});

test("puts an App's action on the home screen where the launcher takes it", async () => {
  let offered: unknown = {
    actions: [
      { name: 'log-water', title: 'Log water' },
      { name: 'next', title: 'When next?' },
    ],
  };
  let asked = true;
  const app = await openApps({
    width: 390,
    height: 1400,
    host: host(['links', 'actions'], {
      'hatch.host.actions.list': () => offered,
      'hatch.host.actions.pin': () => ({ asked }),
    }),
  });
  await app.host.send('hatch.host.link.open', {
    path: '/app/harvest-log/manage',
  });
  await app.waitFor('text:Log water');
  await app.press('text:Log water');
  await app.waitUntil(() => calls(app, 'actions.pin').length === 1);
  expect(calls(app, 'actions.pin')[0].data).toEqual({
    appId: 'a2',
    name: 'log-water',
  });
  expect(app.shows('text:Your home screen did not take the action')).toBe(
    false,
  );
  asked = false;
  await app.press('text:When next?');
  await app.waitFor('text:Your home screen did not take the action');
  // It offers none now.
  offered = { actions: [] };
  await app.press('label:Refresh');
  await app.waitUntil(() => !app.shows('text:Log water'));
});

test("says why an App's action is not on the home screen", async () => {
  const water = { name: 'log-water', title: 'Log water' };
  const next = { name: 'next', title: 'When next?' };
  let list: () => unknown = () => {
    throw new Error('The App\u2019s actions cannot be read.');
  };
  let pin: () => unknown = () => ({ asked: false });
  const app = await openApps({
    width: 390,
    height: 1400,
    host: host(['links', 'actions'], {
      'hatch.host.actions.list': () => list(),
      'hatch.host.actions.pin': () => pin(),
    }),
  });
  await app.host.send('hatch.host.link.open', {
    path: '/app/harvest-log/manage',
  });
  // Not the same as an App without actions.
  await app.waitFor('text:The actions could not be read');
  list = () => ({ actions: [water, next] });
  await app.press('label:Try again');
  await app.waitFor('text:Log water');
  expect(app.shows('text:The actions could not be read')).toBe(false);
  // Not the home screen's doing.
  pin = () => {
    throw new Error('The home screen is busy.');
  };
  await app.press('text:Log water');
  await app.waitFor('text:Could not add the action');
  // A deployment since took it away.
  pin = () => ({ asked: false });
  list = () => ({ actions: [next] });
  await app.press('text:Log water');
  await app.waitFor('text:Harvest log no longer offers \u201cLog water\u201d');
  await app.waitUntil(() => !app.shows('text:Log water'));
  // The answer of an earlier read comes last.
  let late: (answer: unknown) => void = () => undefined;
  const before = calls(app, 'actions.list').length;
  list = () => new Promise((resolve) => (late = resolve));
  await app.press('label:Refresh');
  await app.waitUntil(() => calls(app, 'actions.list').length === before + 1);
  list = () => ({ actions: [water] });
  await app.press('label:Refresh');
  await app.waitFor('text:Log water');
  late({ actions: [next] });
  // By the time another read is out, that answer was taken.
  list = () => new Promise(() => undefined);
  await app.press('label:Refresh');
  await app.waitUntil(() => calls(app, 'actions.list').length === before + 3);
  expect(app.shows('text:When next?')).toBe(false);
  expect(app.shows('text:Log water')).toBe(true);
});

const ANNOUNCED = {
  announcements: [
    {
      id: 'security',
      severity: 'critical',
      title: { en: 'Update Hatch now' },
      body: { en: 'This version has a problem.' },
      actions: [],
    },
  ],
};
const STRIP = 'label:Update Hatch now';

/** Apps in a window of this size, on a host with announcements. */
async function announcing(width: number, height: number): Promise<App> {
  let sessions = 0;
  const app = await open('./main.tsx', {
    platform: 'ios',
    width,
    height,
    safeArea: { top: 47, bottom: 34 },
    network: network(),
    host: host(
      ['apps.open', 'apps.attach', 'apps.close', 'window', 'announcements'],
      {
        'hatch.host.apps.open': () => ({
          sessionId: `s${++sessions}`,
          presentation: 'embedded',
        }),
        'hatch.host.apps.attach': { attached: true },
        'hatch.host.apps.close': null,
      },
    ),
  });
  await app.waitFor('label:Apps');
  await app.press('label:Apps');
  await app.waitFor('text:Seed swap');
  return app;
}
const announce = (app: App, event: unknown = ANNOUNCED) =>
  app.host.send('hatch.host.announcements.changed', event);

test("runs an open App on to the end of an iPhone's display", async () => {
  const app = await announcing(390, 844);
  await app.press('label:Seed swap');
  await app.waitUntil(() => attached(app, 's1').length === 1);
  const view = app.layout(`id:${attached(app, 's1')[0]}`)!;
  expect(view.y + view.height).toBe(844);
});

test('shows no announcement over an open App, and shows it again on leaving the App', async () => {
  const app = await announcing(390, 844);
  await app.press('text:Seed swap');
  await app.waitUntil(() => attached(app, 's1').length === 1);
  const place = () => app.layout(`id:${attached(app, 's1')[0]}`);
  const before = place();
  await announce(app);
  await app.wait(300);
  expect(app.shows(STRIP)).toBe(false);
  // The App has all the room it had, in the view it had.
  expect(place()).toEqual(before);
  expect(attached(app, 's1').length).toBe(1);
  await app.press('label:Back');
  await app.waitFor(STRIP);
  expect(app.shows('text:Harvest log')).toBe(true);
});

test('keeps an announcement in the part beside an App', async () => {
  const app = await announcing(1180, 820);
  await announce(app);
  await app.waitFor(STRIP);
  // Without an App it goes across the window.
  expect(app.layout(STRIP)!.width).toBe(1180);
  await app.press('text:Seed swap');
  await app.waitUntil(() => attached(app, 's1').length === 1);
  const view = () => app.layout(`id:${attached(app, 's1')[0]}`)!;
  await app.waitUntil(() => app.layout(STRIP)!.width < 1180);
  const strip = app.layout(STRIP)!;
  expect(strip.x + strip.width).toBeLessThanOrEqual(view().x);
  // The list starts below it, the App where it does without one.
  const list = () => app.layout('text:Harvest log')!.y;
  const [withIt, app1] = [list(), view()];
  await announce(app, { announcements: [] });
  await app.waitUntil(() => !app.shows(STRIP));
  expect(view()).toEqual(app1);
  // Without it the list keeps clear of the status bar itself.
  expect(withIt - list()).toBe(strip.y + strip.height - 47);

  // The same for an App beside the sections.
  await app.press('label:Home');
  await app.press('label:Apps');
  await app.longPress('text:Harvest log');
  await app.press('label:Open beside');
  await app.waitUntil(() => attached(app, 's2').length === 1);
  await app.press('label:Back');
  await app.press('label:Agent');
  const beside = () => app.layout(`id:${attached(app, 's2')[0]}`)!;
  const place = beside();
  await announce(app);
  await app.waitFor(STRIP);
  const over = app.layout(STRIP)!;
  expect(over.x + over.width).toBeLessThanOrEqual(place.x);
  expect(beside()).toEqual(place);
});

test('keeps an announcement on one side of a fold', async () => {
  const app = await announcing(785, 900);
  await app.host.send('hatch.host.window.changed', fold(382, 20));
  await announce(app);
  await app.waitFor(STRIP);
  await app.waitUntil(() => app.layout(STRIP)!.width < 785);
  const strip = app.layout(STRIP)!;
  expect(strip.x + strip.width).toBeLessThanOrEqual(382);
});

test('starts a running App again on the page a link names, and from its menu', async () => {
  let sessions = 0;
  const app = await openApps({
    host: host(['apps.open', 'apps.attach', 'apps.close', 'links'], {
      'hatch.host.apps.open': () => ({
        sessionId: `s${++sessions}`,
        presentation: 'embedded',
      }),
      'hatch.host.apps.attach': { attached: true },
      'hatch.host.apps.close': null,
    }),
  });
  await app.press('text:Seed swap');
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  // A link to the App alone shows it where it is.
  await app.host.send('hatch.host.link.open', { path: '/app/seed-swap' });
  await app.wait(300);
  expect(calls(app, 'apps.close')).toEqual([]);
  await app.host.send('hatch.host.link.open', {
    path: '/app/seed-swap#/beds/3',
  });
  await app.waitUntil(() => calls(app, 'apps.open').length === 2);
  expect(calls(app, 'apps.close')[0].data).toEqual({ sessionId: 's1' });
  expect(calls(app, 'apps.open')[1].data).toMatchObject({
    appId: 'a1',
    route: '/beds/3',
  });
  await app.waitUntil(() => attached(app, 's2').length === 1);
  await app.rightClick('label:Seed swap, Running');
  await app.press('text:Reload');
  await app.waitUntil(() => attached(app, 's3').length === 1);
  expect(calls(app, 'apps.close')[1].data).toEqual({ sessionId: 's2' });
  expect(calls(app, 'apps.open')[2].data).toMatchObject({ route: '' });
});

test('shows which Apps have a server on this device, and stops one', async () => {
  let failing = true;
  const app = await openApps({
    host: host(['apps.open', 'apps.attach', 'apps.close', 'servers'], {
      'hatch.host.apps.open': { sessionId: 's1', presentation: 'embedded' },
      'hatch.host.apps.attach': { attached: true },
      'hatch.host.servers.stop': () => {
        if (failing) throw new Error('It cannot be stopped.');
        return null;
      },
    }),
  });
  await app.press('text:Seed swap');
  await app.waitFor('label:Seed swap, Running');

  const servers = (entries: unknown[]) =>
    app.host.send('hatch.host.servers.changed', { servers: entries });
  // Another's, by a session the UI does not have, changes nothing here.
  await servers([
    { sessionId: 's1', reachable: true },
    { sessionId: 's9', reachable: true },
  ]);
  await app.waitFor('label:Seed swap, Running, Reachable on the network');
  // In words, not only by the colour of a dot.
  expect(app.shows('text:Reachable on the network')).toBe(true);
  // A reason of a later host is not made up into one the UI knows.
  for (const [reason, words] of [
    ['network-changed', 'Server paused. Open the App to go on'],
    ['later', 'Server paused'],
    ['no-network', 'Server waits for a network'],
  ]) {
    await servers([{ sessionId: 's1', reachable: false, reason }]);
    await app.waitFor(`label:Seed swap, Running, ${words}`);
  }

  await app.rightClick('label:Seed swap, Running, Server waits for a network');
  await app.press('text:Stop server');
  await app.waitFor('text:Could not stop the server');
  failing = false;
  await app.rightClick('label:Seed swap, Running, Server waits for a network');
  await app.press('text:Stop server');
  await app.waitUntil(() => calls(app, 'servers.stop').length === 2);
  expect(calls(app, 'servers.stop')[1].data).toEqual({ sessionId: 's1' });
  // Only the host says that it ended.
  expect(app.shows('label:Seed swap, Running')).toBe(false);
  await servers([]);
  await app.waitFor('label:Seed swap, Running');
  await app.rightClick('label:Seed swap, Running');
  await app.waitFor('text:Reload');
  expect(app.shows('text:Stop server')).toBe(false);
});

test("says what an App's server waits for on a phone, whose icons have no line for it", async () => {
  const app = await openApps({
    platform: 'ios',
    width: 390,
    height: 800,
    host: host(['apps.open', 'apps.attach', 'apps.close', 'servers'], {
      'hatch.host.apps.open': { sessionId: 's1', presentation: 'embedded' },
      'hatch.host.apps.attach': { attached: true },
    }),
  });
  await app.press('label:Seed swap');
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  await app.press('label:Back');
  await app.waitFor('label:Seed swap, Running');
  await app.host.send('hatch.host.servers.changed', {
    servers: [{ sessionId: 's1', reachable: false, reason: 'network-changed' }],
  });
  const waiting = 'Server paused. Open the App to go on';
  await app.waitFor(`label:Seed swap, Running, ${waiting}`);
  await app.longPress(`label:Seed swap, Running, ${waiting}`);
  await app.waitFor(`text:${waiting}`);
});

test('shows an App that Hatch started again for its server', async () => {
  let close: (() => void) | undefined;
  const app = await openApps({
    host: host(['apps.open', 'apps.attach', 'apps.close', 'servers'], {
      'hatch.host.apps.open': { sessionId: 's2', presentation: 'embedded' },
      'hatch.host.apps.attach': { attached: true },
      'hatch.host.apps.close': () =>
        new Promise((resolve) => {
          close = () => resolve(null);
        }),
    }),
  });
  await app.waitFor('text:Seed swap');
  const server = { sessionId: 's1', appId: 'a1', reachable: true };
  const servers = (entries: unknown[]) =>
    app.host.send('hatch.host.servers.changed', { servers: entries });
  await servers([server]);
  await app.waitFor('label:Seed swap, Running, Reachable on the network');

  // It shows the session that runs, and opens no other.
  await app.press('text:Seed swap');
  await app.waitUntil(() => attached(app, 's1').length === 1);
  expect(calls(app, 'apps.open')).toEqual([]);

  // Closed, it does not come back by what the host said before it heard.
  await app.rightClick('label:Seed swap, Running, Reachable on the network');
  await app.press('text:Close >> nth=1');
  await app.waitUntil(() => close !== undefined);
  expect(calls(app, 'apps.close')[0].data).toEqual({
    sessionId: 's1',
    byUser: true,
  });
  await servers([{ ...server, reachable: false }]);
  close?.();
  await servers([]);
  await app.press('text:Seed swap');
  await app.waitUntil(() => attached(app, 's2').length === 1);
  // Nor does another session take the place of the one that runs.
  await servers([server]);
  await app.waitFor('label:Seed swap, Running');
  expect(attached(app, 's1').length).toBe(1);
});

test('shows an App that runs for its server though the user gave up opening it', async () => {
  let answer: (() => void) | undefined;
  const app = await openApps({
    host: host(['apps.open', 'apps.attach', 'apps.close', 'servers'], {
      'hatch.host.apps.open': () =>
        new Promise((resolve) => {
          answer = () => resolve({ sessionId: 's1', presentation: 'embedded' });
        }),
      'hatch.host.apps.attach': { attached: true },
      'hatch.host.apps.close': null,
    }),
  });
  await app.press('text:Seed swap');
  await app.waitUntil(() => answer !== undefined);
  // Hatch started it again meanwhile.
  await app.host.send('hatch.host.servers.changed', {
    servers: [{ sessionId: 's1', appId: 'a1', reachable: true }],
  });
  await app.rightClick('label:Seed swap, Opening');
  await app.press('text:Cancel >> nth=1');
  await app.waitFor('label:Seed swap, Running, Reachable on the network');
  // The open answers with the session that shows, which goes on.
  answer?.();
  await app.rightClick('label:Seed swap, Running, Reachable on the network');
  await app.waitFor('text:Stop server');
  expect(calls(app, 'apps.close')).toEqual([]);

  // Closed by the user, it stays so while the host still names it.
  await app.press('text:Close >> nth=1');
  await app.waitUntil(() => calls(app, 'apps.close').length === 1);
  await app.waitUntil(() => app.shows('label:Seed swap'));
});

test('shows an App that runs for its server though its open failed', async () => {
  let fail: (() => void) | undefined;
  const app = await openApps({
    host: host(['apps.open', 'apps.attach', 'apps.close', 'servers'], {
      'hatch.host.apps.open': () =>
        new Promise((resolve) => {
          fail = () => resolve({ error: { code: 'failed', message: 'No.' } });
        }),
      'hatch.host.apps.attach': { attached: true },
      'hatch.host.apps.close': null,
    }),
  });
  await app.press('text:Seed swap');
  await app.waitUntil(() => fail !== undefined);
  await app.host.send('hatch.host.servers.changed', {
    servers: [{ sessionId: 's1', appId: 'a1', reachable: true }],
  });
  fail?.();
  await app.waitFor('label:Seed swap, Running, Reachable on the network');
});

test('keeps a running App as it is when a link names the page it was opened at', async () => {
  let sessions = 0;
  let listDelay = 0;
  const app = await openApps({
    network: network(undefined, undefined, () => listDelay),
    host: host(['apps.open', 'apps.attach', 'apps.close', 'links'], {
      'hatch.host.apps.open': () => ({
        sessionId: `s${++sessions}`,
        presentation: 'embedded',
      }),
      'hatch.host.apps.attach': { attached: true },
      'hatch.host.apps.close': null,
    }),
  });
  const link = (page: string) =>
    app.host.send('hatch.host.link.open', { path: `/app/seed-swap#${page}` });
  await link('/beds/3');
  await app.waitUntil(() => attached(app, 's1').length === 1);
  await app.press('label:Agent');
  await link('/beds/3');
  await app.wait(300);
  expect(calls(app, 'apps.close')).toEqual([]);
  expect(calls(app, 'apps.open')).toHaveLength(1);
  // Another page starts it again: it says so while the list is read, and a
  // page asked for meanwhile is the one that opens.
  listDelay = 600;
  await link('/beds/4');
  await app.waitFor('text:Opening Seed swap');
  expect(app.shows('text:Seed swap is closed')).toBe(false);
  await link('/beds/5');
  await app.waitUntil(() => calls(app, 'apps.open').length === 2);
  expect(calls(app, 'apps.open')[1].data).toMatchObject({ route: '/beds/5' });
  expect(calls(app, 'apps.close')).toHaveLength(1);
  await app.wait(800);
  expect(calls(app, 'apps.open')).toHaveLength(2);
});

for (const down of ['the list', 'an App by its old name'])
  test(`opens the App a link names once ${down} can be read again`, async () => {
    let failing = true;
    const usual = (
      network(undefined, () =>
        failing && down === 'the list' ? null : APPS,
      ) as Record<string, (request: StubRequest) => StubResponse>
    )[`POST ${ORIGIN}/*`];
    const app = await open('./main.tsx', {
      platform: 'macos',
      width: 1100,
      height: 760,
      clock: {},
      host: host(['apps.open', 'apps.attach', 'apps.close', 'links'], {
        'hatch.host.apps.open': { sessionId: 's1', presentation: 'embedded' },
        'hatch.host.apps.attach': { attached: true },
      }),
      network: {
        ...(network() as object),
        [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => {
          if (!request.url.endsWith('/GetApp')) return usual(request);
          if (failing) return { status: 503, body: { code: 'unavailable' } };
          return usual(
            (request.body ?? '').includes('seed-exchange')
              ? { ...request, body: JSON.stringify({ id: 'a1' }) }
              : request,
          );
        },
      },
    });
    await app.waitFor('label:Apps');
    const slug = down === 'the list' ? 'seed-swap' : 'seed-exchange';
    await app.host.send('hatch.host.link.open', {
      path: `/app/${slug}#beds/3`,
    });
    // That it was not reached does not say that there is none.
    await app.waitFor(`text:Could not open ${slug}`);
    expect(
      app.shows('text:This App no longer exists, or you cannot open it.'),
    ).toBe(false);
    failing = false;
    await app.clock?.runFor(31_000);
    await app.waitUntil(() => calls(app, 'apps.open').length === 1);
    expect(calls(app, 'apps.open')[0].data).toMatchObject({
      appId: 'a1',
      route: 'beds/3',
    });
  });

test('opens an App that was deployed since the list was read', async () => {
  let listed: readonly unknown[] = [
    APPS[0],
    { ...APPS[1], status: 'building', view: { currentVersion: null } },
  ];
  const app = await openApps({
    network: network(undefined, () => listed),
    host: host(['apps.open', 'apps.attach', 'apps.close', 'links'], {
      'hatch.host.apps.open': { sessionId: 's1', presentation: 'embedded' },
      'hatch.host.apps.attach': { attached: true },
      'hatch.host.apps.close': null,
    }),
  });
  listed = APPS;
  await app.host.send('hatch.host.link.open', { path: '/app/harvest-log#/3' });
  await app.waitUntil(() => attached(app, 's1').length === 1);
  expect(calls(app, 'apps.open')[0].data).toMatchObject({
    appId: 'a2',
    route: '/3',
  });
});

test('shows an App reloaded from the list on a phone', async () => {
  let sessions = 0;
  const app = await open('./main.tsx', {
    platform: 'android',
    network: network(),
    host: host(['apps.open', 'apps.attach', 'apps.close'], {
      'hatch.host.apps.open': () => ({
        sessionId: `s${++sessions}`,
        presentation: 'embedded',
      }),
      'hatch.host.apps.attach': { attached: true },
      'hatch.host.apps.close': null,
    }),
  });
  await app.waitFor('label:Apps');
  await app.press('label:Apps');
  await app.waitFor('text:Seed swap');
  await app.press('text:Seed swap');
  await app.waitUntil(() => attached(app, 's1').length === 1);
  await app.press('label:Back');
  await app.waitUntil(() => app.shows('label:Seed swap, Running'));
  await app.longPress('text:Seed swap');
  await app.press('text:Reload');
  await app.waitUntil(() => attached(app, 's2').length === 1);
});

test('leads back to the details an App was opened from on a phone', async () => {
  const usual = network() as Record<
    string,
    (request: StubRequest) => StubResponse
  >;
  for (const platform of ['ios', 'android'] as const) {
    const app = await open('./main.tsx', {
      platform,
      network: {
        ...usual,
        [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => {
          const answer = usual[`POST ${ORIGIN}/*`](request);
          if (!request.url.endsWith('/GetApp')) return answer;
          const { resource } = answer.body as {
            resource: { view: object };
          };
          const view = { ...resource.view, capabilities: ['frontend'] };
          return { ...answer, body: { resource: { ...resource, view } } };
        },
      },
      host: host(['links', 'apps.open', 'apps.attach', 'apps.close'], {
        'hatch.host.apps.open': { sessionId: 's1', presentation: 'embedded' },
        'hatch.host.apps.attach': { attached: true },
        'hatch.host.apps.close': null,
      }),
    });
    await app.waitFor('label:Apps');
    await app.host.send('hatch.host.link.open', {
      path: '/app/seed-swap/manage',
    });
    await app.waitFor('text:Deployed >> nth=0');
    await app.press('label:Open');
    await app.waitUntil(() => attached(app, 's1').length === 1);
    await app.press('label:Back');
    await app.waitFor('text:Deployed >> nth=0');
    await app.press('label:Back');
    await app.waitFor('text:Harvest log');
    // Picked in the list, it leads back to the list.
    await app.press('text:Harvest log');
    await app.waitFor('label:Back');
    await app.press('label:Back');
    await app.waitFor('text:Harvest log');
  }
});

test('reads the details of an App again when they are pulled down on a phone', async () => {
  for (const platform of ['ios', 'android'] as const) {
    const app = await open('./main.tsx', {
      platform,
      network: network(),
      host: host(['links']),
    });
    await app.waitFor('label:Apps');
    await app.host.send('hatch.host.link.open', {
      path: '/app/harvest-log/manage',
    });
    await app.waitFor('text:Deployed >> nth=0');
    const reads = () =>
      app.requests().filter((request) => request.url.endsWith('/GetApp'))
        .length;
    const before = reads();
    await app.drag('text:Deployed >> nth=0', { y: 300 });
    await app.waitUntil(() => reads() > before);
  }
});

/** `/api/theme/native`'s answer, with the colours the tests look at. */
const nativeTheme = (background: string, foreground: string) => ({
  appearance: 'dark',
  key: '0123456789abcdef',
  theme: {
    cssVars: {
      light: { background, 'surface-window': background, foreground },
    },
  },
});

/** An instance whose user gave some Apps (`themed`, by id) a theme. */
function themedNetwork(themed: () => Record<string, unknown>) {
  const usual = network() as Record<
    string,
    (request: StubRequest) => StubResponse
  >;
  return {
    [`GET ${ORIGIN}/api/theme/native*`]: (
      request: StubRequest,
    ): StubResponse => ({
      body: themed()[
        new URL(request.url).searchParams.get('app') ?? ''
      ] as StubResponse['body'],
    }),
    ...usual,
    [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse =>
      request.url.endsWith('/hatch.platform.v1.ThemeService/ListAppThemes')
        ? {
            body: { themes: Object.keys(themed()).map((appId) => ({ appId })) },
          }
        : usual[`POST ${ORIGIN}/*`](request),
  };
}

const RUNS = {
  'hatch.host.apps.open': { sessionId: 's1', presentation: 'embedded' },
  'hatch.host.apps.attach': { attached: true },
  'hatch.host.apps.close': null,
  'hatch.host.theme.changed': null,
  'hatch.host.theme.shown': null,
};
const THEMED_HOST = [
  'apps.open',
  'apps.attach',
  'apps.close',
  'theme',
  'appThemes',
];
const shownThemes = (app: App) =>
  app.host
    .posts()
    .filter((post) => post.name === 'hatch.host.theme.shown')
    .map((post) => (post.data as { appId: string | null }).appId);
const ink = (app: App, text: string) =>
  app.spanStyle(text).color.slice(0, 7).toUpperCase();

test("draws a phone's App page in the App's own theme, and tells the host", async () => {
  let theme = nativeTheme('#101820', '#F0E0D0');
  let sent = '';
  const app = await openApps({
    platform: 'ios',
    width: 390,
    height: 844,
    host: host(THEMED_HOST, RUNS),
    network: {
      [`GET ${ORIGIN}/api/events`]: (): StubResponse => {
        const body = sent;
        sent = '';
        return { headers: { 'content-type': 'text/event-stream' }, body };
      },
      ...(themedNetwork(() => ({ a1: theme })) as object),
    },
  });
  // The list is Hatch's, in the user's theme.
  const own = ink(app, 'text:Seed swap');
  expect(own).not.toBe('#F0E0D0');
  await app.press('text:Seed swap');
  await app.waitUntil(() => ink(app, 'text:Seed swap') === '#F0E0D0');
  expect(shownThemes(app)).toEqual(['a1']);
  // Another theme for it while it is open.
  theme = nativeTheme('#203040', '#A0F0B0');
  sent = `event: platform\ndata: ${JSON.stringify({ type: 'theme.updated', appId: 'a1' })}\n\n`;
  await app.waitUntil(() => ink(app, 'text:Seed swap') === '#A0F0B0');
  await app.press('label:Back');
  await app.waitFor('text:Harvest log');
  expect(shownThemes(app)).toEqual(['a1', null]);
  expect(ink(app, 'text:Seed swap')).toBe(own);
  // One without a theme of its own is Hatch's all over.
  await app.press('text:Harvest log');
  await app.waitFor('label:Back');
  expect(ink(app, 'text:Harvest log')).toBe(own);
  expect(shownThemes(app)).toEqual(['a1', null]);
});

test("keeps the title of an App beside the list in Hatch's theme", async () => {
  const app = await openApps({
    host: host(THEMED_HOST, {
      ...RUNS,
      'hatch.host.apps.open': {
        error: { code: 'not_deployed', message: 'Gone.' },
      },
    }),
    network: themedNetwork(() => ({ a1: nativeTheme('#101820', '#F0E0D0') })),
  });
  await app.press('text:Seed swap');
  await app.waitFor('text:Could not open Seed swap');
  // What the UI says in the App's place is in the App's.
  expect(ink(app, 'text:Could not open Seed swap')).toBe('#F0E0D0');
  expect(shownThemes(app)).toEqual([]);
});

test("leaves the bars in Hatch's theme while its sections are beside or above the App", async () => {
  const network = themedNetwork(() => ({
    a1: nativeTheme('#101820', '#F0E0D0'),
  }));
  const own = '#F0E0D0';
  // A tablet upright: the page has the width beside the sidebar.
  const tablet = await openApps({
    platform: 'ios',
    width: 820,
    height: 1180,
    host: host(THEMED_HOST, RUNS),
    network,
  });
  await tablet.press('text:Seed swap');
  await tablet.waitFor('label:Back');
  expect(ink(tablet, 'text:Seed swap')).not.toBe(own);
  expect(shownThemes(tablet)).toEqual([]);
  await tablet.setViewport(390, 844);
  await tablet.waitUntil(() => ink(tablet, 'text:Seed swap') === own);
  expect(shownThemes(tablet)).toEqual(['a1']);
  await tablet.setViewport(820, 1180);
  await tablet.waitUntil(() => ink(tablet, 'text:Seed swap') !== own);
  expect(shownThemes(tablet)).toEqual(['a1', null]);

  // A desktop window may do without its sidebar.
  const desktop = await openApps({
    width: 820,
    host: host(THEMED_HOST, RUNS),
    network,
  });
  await desktop.press('text:Seed swap');
  await desktop.waitFor('label:Back');
  expect(shownThemes(desktop)).toEqual([]);
  await desktop.press('label:Hide sidebar');
  await desktop.waitUntil(() => shownThemes(desktop).length === 1);
  expect(ink(desktop, 'text:Seed swap')).toBe(own);
  await desktop.press('label:Show sidebar');
  await desktop.waitUntil(() => shownThemes(desktop).length === 2);
  // A narrow one has them in tabs under its title bar.
  await desktop.setViewport(600, 760);
  await desktop.waitUntil(() => ink(desktop, 'text:Seed swap') === own);
  expect(shownThemes(desktop)).toEqual(['a1', null]);
});

test("draws the bars in the App's theme while the one beside it has no room", async () => {
  let sessions = 0;
  const app = await openApps({
    platform: 'ios',
    width: 1180,
    height: 820,
    host: host(THEMED_HOST, {
      ...RUNS,
      'hatch.host.apps.open': () => ({
        sessionId: `s${++sessions}`,
        presentation: 'embedded',
      }),
    }),
    network: themedNetwork(() => ({ a1: nativeTheme('#101820', '#F0E0D0') })),
  });
  await app.longPress('text:Harvest log');
  await app.press('label:Open beside');
  await app.waitUntil(() => attached(app, 's1').length === 1);
  await app.press('text:Seed swap');
  await app.waitUntil(() => attached(app, 's2').length === 1);
  expect(shownThemes(app)).toEqual([]);
  await app.setViewport(390, 844);
  await app.waitUntil(() => shownThemes(app).length === 1);
  expect(shownThemes(app)).toEqual(['a1']);
  expect(ink(app, 'text:Seed swap')).toBe('#F0E0D0');
});

test("draws an App beside the sections in the App's theme", async () => {
  const app = await openApps({
    platform: 'ios',
    width: 1180,
    height: 820,
    host: host(THEMED_HOST, {
      ...RUNS,
      'hatch.host.apps.open': {
        error: { code: 'not_deployed', message: 'Gone.' },
      },
    }),
    network: themedNetwork(() => ({ a1: nativeTheme('#101820', '#F0E0D0') })),
  });
  await app.longPress('text:Seed swap');
  await app.press('label:Open beside');
  await app.waitFor('text:Could not open Seed swap');
  expect(ink(app, 'text:Could not open Seed swap')).toBe('#F0E0D0');
});

test("leaves the bars in Hatch's theme while an announcement is under them", async () => {
  let opened: unknown = {
    error: { code: 'not_deployed', message: 'Gone.' },
  };
  const app = await openApps({
    platform: 'ios',
    width: 390,
    height: 844,
    host: host([...THEMED_HOST, 'announcements'], {
      ...RUNS,
      'hatch.host.apps.open': () => opened,
    }),
    network: themedNetwork(() => ({ a1: nativeTheme('#101820', '#F0E0D0') })),
  });
  await announce(app);
  await app.waitFor(STRIP);
  await app.press('text:Seed swap');
  await app.waitFor('text:Could not open Seed swap');
  expect(app.shows(STRIP)).toBe(true);
  expect(ink(app, 'text:Could not open Seed swap')).toBe('#F0E0D0');
  expect(shownThemes(app)).toEqual([]);
  opened = RUNS['hatch.host.apps.open'];
  await app.press('text:Try again');
  await app.waitUntil(() => !app.shows(STRIP));
  expect(shownThemes(app)).toEqual(['a1']);
});

test('asks for no themes of Apps where the host draws none', async () => {
  const app = await openApps({
    host: host(['apps.open', 'theme'], RUNS),
    network: themedNetwork(() => ({ a1: nativeTheme('#101820', '#F0E0D0') })),
  });
  expect(
    app.requests().filter((request) => request.url.endsWith('ListAppThemes')),
  ).toEqual([]);
});
