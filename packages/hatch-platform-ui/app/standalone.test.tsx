/**
 * The application of one App (`hello`'s `app`) of the built-in bundle
 * (`main.tsx`) on a host and an instance played here: signed out, the
 * sign-in to that App's instance and nothing else; signed in, that App
 * alone, opened by itself, at a link's route, in its newest version, and
 * said to be missing, archived or out of reach.
 */
import { expect, open, test } from 'nsh/test';
import type { App, OpenOptions, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';
const USER = { id: 'u1', name: 'Avery Example', email: null };
const OWN = { origin: ORIGIN, id: 'a1', slug: 'seed-swap', name: 'Seed swap' };

type Listed = { status: string; version: number | null } | null;

/** An instance with another App, and this one as `own` says; `null` as
 * the whole answer: out of reach. */
function network(
  own: () => Listed | 'down',
  delay: () => number = () => 0,
): OpenOptions['network'] {
  const apps = () => {
    const now = own();
    const app = (id: string, name: string, of: NonNullable<Listed>) => ({
      id,
      slug: name.toLowerCase().replace(' ', '-'),
      name,
      status: of.status,
      view: {
        currentVersion: of.version,
        frontend: { runtime: 'native' },
      },
    });
    return [
      app('a2', 'Harvest log', { status: 'deployed', version: 2 }),
      ...(now && now !== 'down' ? [app('a1', 'Seed swap', now)] : []),
    ];
  };
  return {
    [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => {
      if (own() === 'down')
        return { status: 503, body: { code: 'unavailable' } };
      if (request.url.endsWith('/hatch.platform.v1.AppService/ListApps'))
        return { body: { resources: apps() }, delay: delay() };
      return { status: 501, body: { code: 'unimplemented' } };
    },
    [`GET ${ORIGIN}/*`]: { status: 404, body: 'Not found' },
  };
}

function start(options: {
  own?: () => Listed | 'down';
  signedOut?: boolean;
  /** Time stands still until the test moves it. */
  still?: boolean;
  /** How long the instance takes to list its Apps, in milliseconds. */
  delay?: () => number;
}): Promise<App> {
  let sessions = 0;
  return open('./main.tsx', {
    platform: 'macos',
    width: 1000,
    height: 720,
    ...(options.still ? { clock: {} } : {}),
    network: network(
      options.own ?? (() => ({ status: 'deployed', version: 4 })),
      options.delay,
    ),
    host: {
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Hatch', version: '2.5.0', platform: 'macos' },
          capabilities: options.signedOut
            ? ['url.open', 'instances']
            : [
                'url.open',
                'apps.open',
                'apps.attach',
                'apps.close',
                'links',
                'commands',
              ],
          app: OWN,
        },
        'hatch.host.session.get': options.signedOut
          ? null
          : { origin: ORIGIN, token: 't0k3n', user: USER },
        'hatch.host.session.expired': null,
        'hatch.host.url.open': { opened: true },
        'hatch.host.instances.list': {
          instances: [{ origin: ORIGIN, user: null, expired: true }],
          current: ORIGIN,
        },
        'hatch.host.signIn.begin': {
          attemptId: 'a1',
          userCode: 'ABCD-EFGH',
          verificationUrl: `${ORIGIN}/cli/authorize?user_code=ABCD-EFGH`,
          expiresAt: Date.now() + 10 * 60_000,
        },
        'hatch.host.signIn.cancel': null,
        'hatch.host.apps.open': () => ({ sessionId: `s${++sessions}` }),
        'hatch.host.apps.attach': { attached: true },
        'hatch.host.apps.close': null,
      },
    },
  });
}

const calls = (app: App, name: string) =>
  app.host
    .calls()
    .filter((call) => call.name === `hatch.host.${name}`)
    .map((call) => call.data as Record<string, unknown>);

test('signs in to the App’s instance, and offers no other', async () => {
  const app = await start({ signedOut: true });
  await app.waitFor('text:Sign in to open Seed swap');
  await app.waitFor('text:Your session ended');
  expect(app.shows('text:Instances')).toBe(false);
  await app.press('text:Sign in with the browser');
  await app.waitFor('text:ABCD-EFGH');
  expect(calls(app, 'signIn.begin')).toEqual([{ origin: ORIGIN }]);
});

test('opens the App by itself, in the whole window, and reloads it', async () => {
  let version = 4;
  const app = await start({ own: () => ({ status: 'deployed', version }) });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  expect(calls(app, 'apps.open')).toMatchObject([
    { appId: 'a1', runtime: 'native', surface: 'app', route: '' },
  ]);
  for (const other of ['Desk', 'Agent', 'Harvest log', 'Close'])
    expect(app.shows(`text:${other}`)).toBe(false);

  await app.host.send('hatch.host.command', { command: 'openInBrowser' });
  await app.waitUntil(() => calls(app, 'url.open').length === 1);
  expect(calls(app, 'url.open')[0].url).toBe(`${ORIGIN}/app/seed-swap/`);

  // The host ends it, and a link brings it back at its route.
  await app.host.send('hatch.host.apps.closed', {
    sessionId: 's1',
    reason: 'crashed',
  });
  await app.waitFor('text:Seed swap stopped unexpectedly');
  await app.host.send('hatch.host.link.open', { path: '/app/seed-swap#/bed' });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 2);
  expect(calls(app, 'apps.open')[1].route).toBe('/bed');

  version = 5;
  await app.host.send('hatch.host.command', { command: 'reload' });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 3);
  expect(calls(app, 'apps.close')).toEqual([{ sessionId: 's2' }]);
});

test('offers a newer version once, and never the one that runs', async () => {
  let version = 4;
  const app = await start({
    own: () => ({ status: 'deployed', version }),
    still: true,
  });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  const offer = 'text:A new version of Seed swap is available';
  // The list is read every 30 seconds.
  const readAgain = () => app.clock?.runFor(30_000);
  await readAgain();
  expect(app.shows(offer)).toBe(false);

  version = 5;
  await readAgain();
  await app.waitFor(offer);
  await app.press('text:Reload');
  await app.waitUntil(() => calls(app, 'apps.attach').length === 2);
  expect(calls(app, 'apps.close')).toEqual([{ sessionId: 's1' }]);
  await readAgain();
  expect(app.shows(offer)).toBe(false);

  // Live since the list was read: it is what opens.
  version = 6;
  await app.host.send('hatch.host.apps.closed', {
    sessionId: 's2',
    reason: 'crashed',
  });
  await app.waitFor('text:Seed swap stopped unexpectedly');
  await app.host.send('hatch.host.link.open', { path: '/app/seed-swap' });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 3);
  await readAgain();
  expect(app.shows(offer)).toBe(false);

  // A link to the App that runs says nothing about its version.
  version = 7;
  await app.host.send('hatch.host.link.open', { path: '/app/seed-swap' });
  await readAgain();
  await app.waitFor(offer);
});

test('says at once that it opens, on an instance that takes its time', async () => {
  let version = 4;
  let delay = 0;
  const app = await start({
    own: () => ({ status: 'deployed', version }),
    still: true,
    delay: () => delay,
  });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  await app.host.send('hatch.host.apps.closed', {
    sessionId: 's1',
    reason: 'crashed',
  });
  await app.waitFor('text:Seed swap stopped unexpectedly');
  delay = 20_000;
  version = 5;
  await app.press('text:Open');
  await app.waitFor('text:Opening Seed swap');
  await app.press('text:Cancel');
  await app.waitFor('text:Open');
  await app.clock?.runFor(20_000);
  expect(calls(app, 'apps.open')).toHaveLength(1);

  await app.host.send('hatch.host.link.open', { path: '/app/seed-swap#/bed' });
  await app.waitFor('text:Opening Seed swap');
  await app.clock?.runFor(40_000);
  await app.waitUntil(() => calls(app, 'apps.attach').length === 2);
  expect(calls(app, 'apps.open')[1].route).toBe('/bed');
  // What it read meanwhile is the version it runs.
  await app.clock?.runFor(60_000);
  expect(app.shows('text:A new version of Seed swap is available')).toBe(false);
});

test('leaves the route of a link to another App alone', async () => {
  let own: Listed | 'down' = 'down';
  const app = await start({ own: () => own });
  await app.waitFor('text:Could not load Seed swap');
  // The slug the application was made with, before a rename.
  await app.host.send('hatch.host.link.open', { path: '/app/old-swap#/bed' });
  own = { status: 'deployed', version: 1 };
  await app.press('text:Try again');
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  expect(calls(app, 'apps.open')).toMatchObject([
    { slug: 'seed-swap', route: '' },
  ]);
});

test('says why there is no App to show, and opens it once there is', async () => {
  let own: Listed | 'down' = 'down';
  const app = await start({ own: () => own });
  await app.waitFor('text:Could not load Seed swap');
  own = { status: 'building', version: null };
  await app.press('text:Try again');
  await app.waitFor('text:Seed swap is being built');
  expect(calls(app, 'apps.open')).toEqual([]);
  own = { status: 'deployed', version: 1 };
  await app.host.send('hatch.host.command', { command: 'reload' });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);

  for (const [now, title] of [
    [null, 'Seed swap isn’t on your instance'],
    [{ status: 'archived', version: 1 }, 'Seed swap is archived'],
  ] as [Listed, string][]) {
    const missing = await start({ own: () => now });
    await missing.waitFor(`text:${title}`);
    expect(calls(missing, 'apps.open')).toEqual([]);
  }
});
