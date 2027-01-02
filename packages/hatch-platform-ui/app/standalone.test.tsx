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

type Listed = {
  status: string;
  version: number | null;
  data?: string;
} | null;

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
        ...(of.data ? { dataSchemaHash: of.data } : {}),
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
  /** As an iPhone app, with what the system says about notifications. */
  phone?: { permission: string; enabled?: boolean };
  /** As an Android app, which has no push. */
  android?: boolean;
  /** The system does not say what it allows. */
  pushFails?: boolean;
  /** The instance does not answer a change of notifications. */
  pushRefused?: boolean;
  /** What the user allowed the App here; none: a host that asks for none. */
  consents?: { appId: string; capability: string; at: string | null }[];
  /** What this device kept from before. */
  storage?: Record<string, string>;
  /** What each connection to the instance's events sends. */
  events?: () => string[];
}): Promise<App> {
  let sessions = 0;
  const push = { enabled: false, ...options.phone };
  const phone = Boolean(options.phone ?? options.android);
  return open('./main.tsx', {
    platform: options.android ? 'android' : options.phone ? 'ios' : 'macos',
    width: phone ? 390 : 1000,
    height: phone ? 844 : 720,
    ...(options.still ? { clock: {} } : {}),
    ...(options.storage ? { storage: options.storage } : {}),
    network: {
      [`GET ${ORIGIN}/api/events`]: (): StubResponse => ({
        headers: { 'content-type': 'text/event-stream' },
        body: (options.events?.() ?? [])
          .map((data) => `data: ${data}\n\n`)
          .join(''),
      }),
      ...(network(
        options.own ?? (() => ({ status: 'deployed', version: 4 })),
        options.delay,
      ) as object),
    },
    host: {
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Hatch', version: '2.5.0', platform: 'macos' },
          capabilities: options.signedOut
            ? ['url.open', 'instances', ...(options.phone ? ['commands'] : [])]
            : [
                ...(options.phone ? ['push', 'session.signOut'] : []),
                ...(options.android ? ['session.signOut'] : []),
                ...(options.consents ? ['consents'] : []),
                'url.open',
                'apps.open',
                'apps.attach',
                'apps.close',
                'links',
                'commands',
                'theme',
              ],
          app: OWN,
        },
        'hatch.host.session.get': options.signedOut
          ? null
          : { origin: ORIGIN, token: 't0k3n', user: USER },
        'hatch.host.session.expired': null,
        'hatch.host.theme.changed': null,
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
        'hatch.host.push.get': () => {
          if (options.pushFails) throw new Error('no answer');
          return { ...push };
        },
        'hatch.host.push.set': (request: unknown) => {
          if (options.pushRefused)
            return { error: { code: 'registration_failed', message: '' } };
          push.enabled = (request as { enabled: boolean }).enabled;
          push.permission = 'granted';
          return { ...push };
        },
        'hatch.host.session.signOut': { signedOut: true },
        'hatch.host.consents.list': () => ({ consents: options.consents }),
        'hatch.host.consents.withdraw': () => {
          options.consents = [];
          return { withdrawn: true };
        },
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

test('has the host read the theme again when the user changes it', async () => {
  let connections = 0;
  const app = await start({
    android: true,
    still: true,
    events: () => {
      connections += 1;
      return connections === 1 ? ['{}'] : ['{"type":"theme.updated"}'];
    },
  });
  const told = () =>
    app.host.posts().filter((post) => post.name === 'hatch.host.theme.changed')
      .length;
  await app.waitUntil(() => told() === 1);
  await app.clock?.runFor(1_000);
  await app.waitUntil(() => told() === 2);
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

test('loads an App whose data changed again by itself, where the user was', async () => {
  let live = { status: 'deployed', version: 4, data: 'a' };
  const app = await start({ own: () => live, still: true });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  await app.host.send('hatch.host.link.open', { path: '/app/seed-swap#/bed' });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 2);
  live = { ...live, version: 5, data: 'b' };
  await app.clock?.runFor(30_000);
  await app.waitFor('text:Seed swap was updated');
  await app.clock?.runFor(8_000);
  await app.waitUntil(() => calls(app, 'apps.attach').length === 3);
  expect(calls(app, 'apps.open')[2].route).toBe('/bed');
  await app.clock?.runFor(60_000);
  expect(calls(app, 'apps.open')).toHaveLength(3);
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

test('opens a link that names the App by id at its route, under any slug', async () => {
  let own: Listed | 'down' = 'down';
  const app = await start({ own: () => own });
  await app.waitFor('text:Could not load Seed swap');
  // Its widget's, drawn before a rename.
  await app.host.send('hatch.host.link.open', {
    path: '/app/old-swap?appId=a1#/bed',
  });
  own = { status: 'deployed', version: 1 };
  await app.press('text:Try again');
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  expect(calls(app, 'apps.open')).toMatchObject([
    { slug: 'seed-swap', route: '/bed' },
  ]);
});

test('starts the running App again on the page a link names, and only then', async () => {
  const app = await start({});
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  const link = (path: string) =>
    app.host.send('hatch.host.link.open', { path });
  // No page, another App's page, and the page it was opened at.
  await link('/app/seed-swap');
  await link('/app/old-swap#/bed');
  await link('/app/seed-swap#/bed');
  await app.waitUntil(() => calls(app, 'apps.attach').length === 2);
  await link('/app/seed-swap#/bed');
  await link('/app/old-swap?appId=a1#/shed');
  await app.waitUntil(() => calls(app, 'apps.attach').length === 3);
  expect(calls(app, 'apps.open').map((call) => call.route)).toEqual([
    '',
    '/bed',
    '/shed',
  ]);
  expect(calls(app, 'apps.close')).toEqual([
    { sessionId: 's1' },
    { sessionId: 's2' },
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

test('shows Settings over the App on a phone, which keeps running', async () => {
  const app = await start({ phone: { permission: 'prompt' } });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  // Its notifications are on from the start, and once it says where
  // Settings is.
  await app.waitUntil(() => calls(app, 'push.set').length === 1);
  expect(calls(app, 'push.set')).toEqual([{ enabled: true }]);
  await app.waitFor(
    'text:Settings are behind a long press on this app’s icon.',
  );
  // The App has the whole screen.
  expect(app.shows('label:Settings')).toBe(false);

  await app.host.send('hatch.host.command', { command: 'settings' });
  await app.waitFor('text:Signed in as');
  await app.press('text:Notifications');
  await app.waitFor(
    'text:This device gets every notification from Seed swap, and no others.',
  );
  await app.press('label:Push notifications from this instance');
  await app.waitUntil(() => calls(app, 'push.set').length === 2);
  expect(calls(app, 'push.set')[1]).toEqual({ enabled: false });
  await app.press('label:Back');
  await app.waitFor('text:Signed in as');
  await app.press('label:Back');
  expect(app.shows('text:Signed in as')).toBe(false);
  expect(calls(app, 'apps.open')).toHaveLength(1);
  expect(calls(app, 'apps.close')).toHaveLength(0);

  // A link to the App, and Reload, bring the App back.
  await app.host.send('hatch.host.command', { command: 'settings' });
  await app.waitFor('text:Signed in as');
  await app.host.send('hatch.host.link.open', { path: '/app/seed-swap' });
  await app.waitUntil(() => !app.shows('text:Signed in as'));
  await app.host.send('hatch.host.command', { command: 'settings' });
  await app.host.send('hatch.host.command', { command: 'reload' });
  await app.waitUntil(() => calls(app, 'apps.open').length === 2);
  expect(app.shows('text:Signed in as')).toBe(false);
});

test('shows what the App was allowed, and no notifications, on Android', async () => {
  const app = await start({
    android: true,
    consents: [{ appId: 'a1', capability: 'alarm', at: null }],
  });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  await app.waitFor(
    'text:Settings are behind a long press on this app’s icon.',
  );
  await app.host.send('hatch.host.command', { command: 'settings' });
  await app.waitFor('text:Signed in as');
  // Nothing notifies on this host.
  expect(app.shows('text:Notifications')).toBe(false);
  expect(calls(app, 'push.get')).toEqual([]);
  await app.press('text:App permissions');
  await app.waitFor('text:Seed swap');
  expect(calls(app, 'consents.list')).toHaveLength(1);
  await app.press('label:Back');
  await app.waitFor('text:Signed in as');
});

test('asks nothing of a user who does not allow notifications', async () => {
  const app = await start({ phone: { permission: 'denied' } });
  await app.waitFor(
    'text:Settings are behind a long press on this app’s icon.',
  );
  expect(calls(app, 'push.set')).toEqual([]);
});

test('says where Settings is although notifications fail', async () => {
  const app = await start({ phone: { permission: 'prompt' }, pushFails: true });
  await app.waitFor(
    'text:Settings are behind a long press on this app’s icon.',
  );
});

test('has a way to Settings wherever the App itself does not show', async () => {
  const signedOut = await start({
    signedOut: true,
    phone: { permission: 'prompt' },
  });
  await signedOut.waitFor('text:Sign in to open Seed swap');
  await signedOut.press('label:Settings');
  await signedOut.waitFor('text:Interface version');
  for (const own of ['Sign out', 'Notifications', 'Language'])
    expect(signedOut.shows(`text:${own}`)).toBe(false);
  await signedOut.press('label:Back');
  await signedOut.host.send('hatch.host.command', { command: 'settings' });
  await signedOut.waitFor('text:Interface version');

  for (const [own, title] of [
    [null, 'Seed swap isn’t on your instance'],
    [{ status: 'archived', version: 1 }, 'Seed swap is archived'],
    ['down', 'Could not load Seed swap'],
  ] as [Listed | 'down', string][]) {
    const app = await start({
      own: () => own,
      phone: { permission: 'prompt' },
    });
    await app.waitFor(`text:${title}`);
    await app.press('label:Settings');
    await app.waitFor('text:Sign out');
  }
  // A computer's application has a menu, and what it says names it.
  const gone = 'It may have been deleted, or your account cannot open it.';
  const phone = await start({
    own: () => null,
    phone: { permission: 'prompt' },
  });
  await phone.waitFor(`text:${gone}`);
  const mac = await start({ own: () => null });
  await mac.waitFor(
    `text:${gone} To remove this application, choose File › Show in Hatch.`,
  );
  expect(mac.shows('text:Settings')).toBe(false);
});

test('says why there is no App in the middle of the screen', async () => {
  for (const [own, title] of [
    [null, 'Seed swap isn’t on your instance'],
    [{ status: 'archived', version: 1 }, 'Seed swap is archived'],
    [{ status: 'building', version: null }, 'Seed swap is being built'],
    ['down', 'Could not load Seed swap'],
  ] as [Listed | 'down', string][]) {
    // On a phone and in a computer's window, by their heights.
    for (const [phone, height] of [
      [{ permission: 'prompt' }, 844],
      [undefined, 720],
    ] as const) {
      const app = await start({ own: () => own, phone });
      await app.waitFor(`text:${title}`);
      // Its icon is above it, and Settings at the bottom: about the
      // middle, and so clear of the status bar.
      const { y } = app.layout(`text:${title}`)!;
      expect(y).toBeGreaterThan(height / 3);
      expect(y).toBeLessThan((height * 2) / 3);
    }
  }
});

test('brings the App back when Reload is pressed over Settings', async () => {
  let version = 4;
  const app = await start({
    own: () => ({ status: 'deployed', version }),
    phone: { permission: 'denied' },
    still: true,
  });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  await app.host.send('hatch.host.command', { command: 'settings' });
  await app.waitFor('text:Signed in as');
  version = 5;
  await app.clock?.runFor(30_000);
  await app.waitFor('text:A new version of Seed swap is available');
  await app.press('text:Reload');
  await app.waitUntil(() => calls(app, 'apps.open').length === 2);
  expect(app.shows('text:Signed in as')).toBe(false);
});

test('takes back in Settings what the user allowed the App', async () => {
  const older = await start({ phone: { permission: 'denied' } });
  await older.waitUntil(() => calls(older, 'apps.attach').length === 1);
  await older.host.send('hatch.host.command', { command: 'settings' });
  await older.waitFor('text:Signed in as');
  expect(older.shows('text:App permissions')).toBe(false);

  const app = await start({
    phone: { permission: 'denied' },
    consents: [{ appId: 'a1', capability: 'alarm', at: null }],
  });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  await app.host.send('hatch.host.command', { command: 'settings' });
  await app.press('text:App permissions');
  await app.press('text:Seed swap');
  await app.press('label:Withdraw');
  await app.waitFor('text:Nothing allowed yet');
  expect(calls(app, 'consents.withdraw')).toEqual([
    { appId: 'a1', capability: 'alarm' },
  ]);
  expect(calls(app, 'apps.close')).toEqual([]);
});

test('keeps what the user chose, whether the instance answers or not', async () => {
  for (const pushRefused of [false, true]) {
    const app = await start({
      phone: { permission: 'granted', enabled: true },
      pushRefused,
    });
    await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
    await app.host.send('hatch.host.command', { command: 'settings' });
    await app.press('text:Notifications');
    await app.press('label:Push notifications from this instance');
    await app.waitUntil(() => calls(app, 'push.set').length === 1);
    expect(calls(app, 'push.set')).toEqual([{ enabled: false }]);
    // The host finishes it later: the next start must not undo it.
    await app.waitUntil(() => app.storage()['standalone.push.u1'] === 'off');
  }
});

test('leaves notifications off that this user turned off', async () => {
  const app = await start({
    phone: { permission: 'granted' },
    storage: { 'standalone.push.u1': 'off', 'standalone.settingsNoted': '1' },
  });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  await app.host.send('hatch.host.command', { command: 'settings' });
  await app.waitFor('text:Signed in as');
  expect(calls(app, 'push.set')).toEqual([]);
  expect(
    app.shows('text:Settings are behind a long press on this app’s icon.'),
  ).toBe(false);
});
