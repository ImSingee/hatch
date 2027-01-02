/**
 * Back from an App leads to the page the user opened it from, in an app: a
 * browser's history does that by itself (`web.test.tsx`).
 */
import { expect, open, test } from 'nsh/test';
import type { App, OpenOptions, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';

const listed = (id: string, slug: string, name: string) => ({
  id,
  slug,
  name,
  status: 'deployed',
  updatedAt: '2026-12-07T09:00:00.000Z',
  view: {
    currentVersion: 1,
    capabilities: ['frontend'],
    frontend: { runtime: 'native' },
  },
});

const ANSWERS: Record<string, unknown> = {
  GetHomepage: {
    homepage: {
      target: { page: 'agent' },
      available: true,
      path: '/agent',
    },
  },
  ListApps: {
    resources: [listed('a1', 'garden', 'Garden'), listed('a2', 'shed', 'Shed')],
  },
  GetApp: { resource: listed('a2', 'shed', 'Shed') },
  ListPins: {
    appPins: [
      {
        id: 'n1',
        appId: 'a1',
        appSlug: 'garden',
        label: 'Tools',
        entryHash: '/tools',
        appStatus: 'deployed',
      },
    ],
  },
};

const NARROW = { width: 700, height: 800 };
const WIDE = { width: 1200, height: 800 };
/** What is at the end of the list's page, and on no other. */
const LIST = 'text:Shed';
const SETTINGS = 'text:/^Manage your profile/';

async function start(options: OpenOptions): Promise<App> {
  let sessions = 0;
  const app = await open('./main.tsx', {
    platform: 'macos',
    network: {
      [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => ({
        body: ANSWERS[/\/(\w+)$/.exec(request.url)?.[1] ?? ''] ?? {},
      }),
      [`GET ${ORIGIN}/*`]: { status: 404, body: '' },
    },
    host: {
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Test host', version: '1.2.0', platform: 'macos' },
          capabilities: [
            'apps.open',
            'apps.attach',
            'apps.close',
            'links',
            'commands',
          ],
        },
        'hatch.host.session.get': {
          origin: ORIGIN,
          token: 't0k3n',
          user: { id: 'u1', name: 'Avery Example', email: null },
        },
        'hatch.host.session.expired': null,
        'hatch.host.apps.open': () => ({
          sessionId: `s${++sessions}`,
          presentation: 'embedded',
        }),
        'hatch.host.apps.attach': { attached: true },
        'hatch.host.apps.close': null,
      },
    },
    ...options,
  });
  await app.waitFor('label:Me');
  return app;
}

/** Waits until the host shows its `count`th App. */
const shown = (app: App, count = 1) =>
  app.waitUntil(
    () =>
      app.host.calls().filter((call) => call.name === 'hatch.host.apps.attach')
        .length === count,
  );
const link = (app: App, path: string) =>
  app.host.send('hatch.host.link.open', { path });
const command = (app: App) =>
  app.host.send('hatch.host.command', { command: 'back' });
/** Me, with the account's page over it. */
async function openAccount(app: App) {
  await link(app, '/settings/account');
  await app.waitFor(SETTINGS);
}

test('leads from an App back to the page it was opened from', async () => {
  const app = await start(NARROW);
  const ways: Record<string, () => Promise<unknown>> = {
    pin: async () => {
      await app.press('label:Pinned Apps');
      await app.press('text:Tools');
    },
    search: async () => {
      await app.keyboard.press('cmd+k');
      await app.type('label:Search Apps and pages', 'shed');
      await app.waitFor('text:Shed');
      await app.keyboard.press('enter');
    },
    link: () => link(app, '/app/garden#/beds'),
    app: () =>
      app.host.send('hatch.host.apps.navigate', {
        sessionId: 's9',
        slug: 'shed',
        route: '',
      }),
  };
  let count = 0;
  for (const [way, go] of Object.entries(ways)) {
    await openAccount(app);
    await go();
    await shown(app, (count += 1));
    expect(app.shows(SETTINGS)).toBe(false);
    if (way === 'link') await command(app);
    else await app.press('label:Back');
    await app.waitFor(SETTINGS);
    // The App was left: its section shows the list.
    await app.press('label:Apps');
    await app.waitFor(LIST);
    expect(app.shows('label:Back')).toBe(false);
  }
});

test('leads to the list from an App opened there, whatever it was before', async () => {
  const app = await start(NARROW);
  await app.press('label:Apps');
  await app.press('text:Garden');
  await shown(app);
  // Another App over it.
  await link(app, '/app/shed');
  await shown(app, 2);
  await app.press('label:Back');
  await app.waitFor(LIST);
  // One opened from elsewhere, which the user left by the sections.
  await openAccount(app);
  await link(app, '/app/garden');
  await shown(app, 3);
  await app.press('label:Agent');
  await app.press('label:Apps');
  await app.press('label:Back');
  await app.waitFor(LIST);
  expect(app.shows(SETTINGS)).toBe(false);
});

test("leads to the list from an App opened from an App's details", async () => {
  const app = await start(NARROW);
  await openAccount(app);
  await link(app, '/app/garden');
  await shown(app);
  await link(app, '/app/shed/manage');
  await app.press('text:Open');
  await shown(app, 2);
  await app.press('label:Back');
  await app.waitFor(LIST);
  // A pin pressed over the details page.
  await openAccount(app);
  await link(app, '/app/shed');
  await shown(app, 3);
  await link(app, '/app/shed/manage');
  await app.waitFor('text:Open');
  await app.press('label:Pinned Apps');
  await app.press('text:Tools');
  await shown(app, 4);
  await app.press('label:Back');
  await app.waitFor(LIST);
});

test('leads past an App opened over another to where the first was opened', async () => {
  const app = await start(NARROW);
  await openAccount(app);
  await link(app, '/app/garden');
  await shown(app);
  await link(app, '/app/shed');
  await shown(app, 2);
  await app.press('label:Back');
  await app.waitFor(SETTINGS);
});

test('leads to the list from the App that started the app', async () => {
  const app = await start({
    ...NARROW,
    network: {
      [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse =>
        request.url.endsWith('/GetHomepage')
          ? {
              body: {
                homepage: {
                  target: { page: 'agent' },
                  available: true,
                  path: '/app/garden',
                },
              },
            }
          : { body: ANSWERS[/\/(\w+)$/.exec(request.url)?.[1] ?? ''] ?? {} },
      [`GET ${ORIGIN}/*`]: { status: 404, body: '' },
    },
  });
  await shown(app);
  await app.press('label:Back');
  await app.waitFor(LIST);
});

test('has the way back in a wide window too, only from another section', async () => {
  const app = await start(WIDE);
  await openAccount(app);
  await app.press('label:Tools');
  await shown(app);
  await app.press('label:Back');
  await app.waitFor(SETTINGS);
  await app.press('label:Tools');
  await shown(app, 2);
  await command(app);
  await app.waitFor(SETTINGS);
  // Picked from the list, beside which it stands.
  await app.press('label:Tools');
  await shown(app, 3);
  await app.press(LIST);
  await shown(app, 4);
  expect(app.shows('label:Back')).toBe(false);
  await command(app);
  await app.wait(100);
  expect(app.shows(SETTINGS)).toBe(false);
});

test("leads from an App's details and tasks back to the page they were opened from", async () => {
  const app = await start(NARROW);
  const paths = [
    '/app/shed/manage',
    '/app/shed/tasks',
    '/app/shed/manage#kv',
    '/executions',
  ];
  for (const path of paths) {
    await openAccount(app);
    await link(app, path);
    await app.waitUntil(() => !app.shows(SETTINGS));
    // The details are under a part of them.
    if (path.includes('#')) await app.press('label:Back');
    expect(app.shows(SETTINGS)).toBe(false);
    await app.press('label:Back');
    await app.waitFor(SETTINGS);
    await app.press('label:Apps');
    await app.waitFor(LIST);
    expect(app.shows('label:Back')).toBe(false);
  }
  // Another App's over them, which take their place.
  await openAccount(app);
  await link(app, '/app/shed/manage');
  await app.waitFor('text:Open');
  await link(app, '/app/garden/manage');
  await app.wait(100);
  expect(app.shows(SETTINGS)).toBe(false);
  await app.press('label:Back');
  await app.waitFor(SETTINGS);
});

test("leads to the list from an App's details opened there", async () => {
  const app = await start(NARROW);
  // The list itself was asked for meanwhile, or the user left.
  for (const leave of [
    () => link(app, '/apps'),
    async () => {
      await app.press('label:Agent');
      await app.press('label:Apps');
      await app.press('label:Back');
    },
  ]) {
    await openAccount(app);
    await link(app, '/app/shed/manage');
    await app.waitFor('text:Open');
    await leave();
    await app.waitFor(LIST);
    await link(app, '/app/shed/manage');
    await app.waitFor('text:Open');
    await app.press('label:Back');
    await app.waitFor(LIST);
    expect(app.shows(SETTINGS)).toBe(false);
  }
});

test("leads back with Android's own Back, and with the bar's on an iPhone", async () => {
  const android = await start({ platform: 'android' });
  await openAccount(android);
  await link(android, '/app/garden');
  await shown(android);
  await android.back();
  await android.waitFor(SETTINGS);

  const ios = await start({ platform: 'ios', width: 390, height: 844 });
  await openAccount(ios);
  await link(ios, '/app/garden');
  await shown(ios);
  // The page it came from stays drawn under it, for a swipe to uncover.
  expect(ios.shows(SETTINGS)).toBe(true);
  await ios.press('label:Back >> nth=1');
  await ios.waitFor(SETTINGS);
  await ios.waitUntil(() => !ios.shows('text:Shed'));
  // Nothing over the sections: their bar is back.
  await ios.press('label:Back');
  await ios.press('label:Apps');
  await ios.press('text:Garden');
  await shown(ios, 2);
  await ios.press('label:Back');
  await ios.waitFor(LIST);
});

test('shows the list on an iPhone once no App is over it, wherever the last came from', async () => {
  let listed = ANSWERS.ListApps;
  let gone = false;
  let emptied = false;
  const app = await start({
    platform: 'ios',
    width: 390,
    height: 844,
    network: {
      [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => {
        const call = /\/(\w+)$/.exec(request.url)?.[1] ?? '';
        if (gone && call === 'GetApp')
          return { status: 404, body: { code: 'not_found', message: '' } };
        if (call === 'ListApps') emptied = listed !== ANSWERS.ListApps;
        return {
          body: call === 'ListApps' ? listed : (ANSWERS[call] ?? {}),
        };
      },
      [`GET ${ORIGIN}/*`]: { status: 404, body: '' },
    },
  });
  /** The list is in sight, not only drawn under a page. */
  const reachable = () =>
    app.viewStyle('label:New App')?.effectiveOpacity === 1;
  // An App opened from its details, and then a link to the list.
  await link(app, '/app/shed/manage');
  await app.press('text:Open');
  await shown(app);
  await link(app, '/apps');
  await app.waitUntil(reachable);
  await app.waitUntil(() => !app.shows('text:Open'));
  // An App that is not there, asked for from another section.
  gone = true;
  await app.press('label:Agent');
  await link(app, '/app/nowhere');
  await app.waitFor('text:/nowhere/');
  await app.waitUntil(reachable);
  // One deleted elsewhere while it runs can still be closed from its page.
  await link(app, '/app/garden');
  await shown(app, 2);
  listed = { resources: [] };
  await link(app, '/app/nowhere');
  await app.waitUntil(() => emptied);
  await app.wait(500);
  await app.press('label:Close');
  await app.waitUntil(() =>
    app.host.calls().some((call) => call.name === 'hatch.host.apps.close'),
  );
});
