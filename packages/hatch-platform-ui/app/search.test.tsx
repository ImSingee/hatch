/**
 * Search (`screens/Search.tsx`): ⌘K and the button by the sections lead to
 * the places of the instance and to its Apps, and what an App keeps of the
 * keyboard is told to the host with it.
 */
import { expect, open, test } from 'nsh/test';
import type { App, OpenOptions } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';
const FIELD = 'label:Search Apps and pages';

const app = (id: string, slug: string, name: string, more: object = {}) => ({
  id,
  slug,
  name,
  status: 'deployed',
  createdAt: '2026-12-07T08:00:00.000Z',
  updatedAt: '2026-12-07T09:00:00.000Z',
  view: { currentVersion: 1, capabilities: ['frontend'] },
  ...more,
});

const APPS = [
  app('a1', 'garden-desk', 'Garden desk', { description: 'Beds and sowing' }),
  app('a2', 'seed-swap', 'Seeds'),
  app('a3', 'frost-mail', 'Frost mail', {
    view: { currentVersion: 1, capabilities: ['tasks'] },
  }),
  app('a4', 'old-shed', 'Old shed', { status: 'archived' }),
];

const start = async (
  platform: 'web' | 'macos' | 'windows' | 'ios' = 'macos',
  size: { width: number; height: number } = { width: 1200, height: 800 },
  state: { appsFail?: boolean } = {},
): Promise<App> => {
  let sessions = 0;
  const network: OpenOptions['network'] = {
    [`POST ${ORIGIN}/*`]: ({ url, body }) => {
      if (url.endsWith('/ListApps'))
        return state.appsFail
          ? { status: 503, body: { code: 'unavailable' } }
          : { body: { resources: APPS } };
      if (url.endsWith('/GetApp')) {
        // An App's address, or its id.
        const { id } = JSON.parse(body ?? '{}') as { id: string };
        const found = APPS.find((one) => one.id === id || one.slug === id);
        if (!found) return { status: 404, body: { code: 'not_found' } };
        return {
          body: {
            resource: {
              ...found,
              view: {
                ...found.view,
                frontend: { runtime: 'web' },
                manifest: {
                  keyboard: { reserve: found.id === 'a1' ? ['mod+k'] : [] },
                },
              },
            },
          },
        };
      }
      return { status: 501, body: { code: 'unimplemented' } };
    },
  };
  const shown = await open('./main.tsx', {
    platform,
    ...size,
    network,
    host: {
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Hatch', version: '1.0.0', platform },
          capabilities: [
            'url.open',
            'apps.open',
            'apps.attach',
            'apps.close',
            'session.signOut',
          ],
        },
        'hatch.host.session.get': {
          origin: ORIGIN,
          token: 't',
          user: { id: 'u1', name: 'Avery Example', email: null },
        },
        'hatch.host.apps.open': () => ({
          sessionId: `s${++sessions}`,
          presentation: 'embedded',
        }),
        'hatch.host.apps.attach': { attached: true },
        'hatch.host.url.open': { opened: true },
      },
    },
  });
  await shown.waitFor('text:Desk');
  return shown;
};

const calls = (from: App, name: string) =>
  from.host.calls().filter((call) => call.name === `hatch.host.${name}`);
const mod = (platform: string) => (platform === 'macos' ? 'cmd+k' : 'ctrl+k');

for (const platform of ['macos', 'windows', 'web'] as const)
  test(`opens an App by its name from the keyboard (${platform})`, async () => {
    const ui = await start(platform);
    await ui.keyboard.press(mod(platform));
    await ui.waitFor(FIELD);
    await ui.type(FIELD, 'sowing');
    await ui.keyboard.press('enter');
    await ui.waitUntil(() => calls(ui, 'apps.open').length === 1);
    // It has ⌘K to itself, which the host must know.
    expect(calls(ui, 'apps.open')[0].data).toMatchObject({
      appId: 'a1',
      route: '',
      reserved: ['mod+k'],
    });
    expect(ui.shows(FIELD)).toBe(false);
  });

test('names nothing an App does not keep', async () => {
  const ui = await start();
  await ui.keyboard.press('cmd+k');
  await ui.type(FIELD, 'swap');
  await ui.keyboard.press('enter');
  await ui.waitUntil(() => calls(ui, 'apps.open').length === 1);
  const { data } = calls(ui, 'apps.open')[0];
  expect(data).toMatchObject({ appId: 'a2' });
  expect('reserved' in (data as object)).toBe(false);
});

test('shows the details of an App without a page, and no archived one', async () => {
  const ui = await start();
  await ui.keyboard.press('cmd+k');
  await ui.type(FIELD, 'shed');
  await ui.waitFor('text:Nothing matches. Try an App or page name.');
  await ui.clear(FIELD);
  await ui.type(FIELD, 'frost');
  await ui.keyboard.press('enter');
  await ui.waitFor('text:/Manage/');
  expect(calls(ui, 'apps.open')).toEqual([]);
});

test('goes to the places, those of the web too', async () => {
  const ui = await start();
  const go = async (words: string) => {
    await ui.press('text:/^Search/');
    await ui.waitFor(FIELD);
    await ui.type(FIELD, words);
    await ui.keyboard.press('enter');
    await ui.waitUntil(() => !ui.shows(FIELD));
  };
  await go('settings');
  await ui.waitFor('text:Avery Example');
  await go('executions');
  await ui.waitUntil(() => calls(ui, 'url.open').length === 1);
  expect(calls(ui, 'url.open')[0].data).toMatchObject({
    url: `${ORIGIN}/executions`,
  });
});

/** A page of the instance in a browser (`web.test.tsx`), on a phone or a
 * computer. */
const inBrowser = (touch: boolean) =>
  open('./dev/web-page.tsx', {
    platform: 'web',
    width: touch ? 390 : 1200,
    height: 800,
    modules: touch
      ? { nsh: { 'platform.desktop': false, 'platform.idiom': 'phone' } }
      : undefined,
    network: {
      [`POST ${ORIGIN}/*`]: { status: 501, body: { code: 'unimplemented' } },
    },
    host: {
      params: { address: `${ORIGIN}/notifications` },
      handlers: {
        'hatch.host.url.open': { opened: true },
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Hatch', version: '1.0.0', platform: 'web' },
          capabilities: ['url.open', 'apps.open', 'apps.attach', 'apps.close'],
        },
        'hatch.host.session.get': {
          origin: ORIGIN,
          token: null,
          user: { id: 'u1', name: 'Avery Example', email: null },
        },
      },
    },
  });

test('opens a page only the classic UI has in a tab of its own', async () => {
  const ui = await inBrowser(false);
  await ui.waitFor('label:Desk');
  await ui.keyboard.press('ctrl+k');
  await ui.type(FIELD, 'executions');
  await ui.keyboard.press('enter');
  const opened = () =>
    ui.host
      .posts()
      .map(({ data }) => data as { url?: string })
      .filter((data) => data?.url === `${ORIGIN}/executions`);
  await ui.waitUntil(() => opened().length > 0);
  // This page stays, with all that runs and is written in it.
  expect(opened()).toEqual([{ url: `${ORIGIN}/executions`, target: '_blank' }]);
});

test("has a button on each section's page in a phone's browser", async () => {
  const ui = await inBrowser(true);
  for (const section of ['Desk', 'Agent', 'Apps', 'Notifications', 'Me']) {
    await ui.press(`label:${section}`);
    await ui.waitUntil(() => ui.count(FIELD) === 1);
    await ui.press(FIELD);
    await ui.waitFor('text:Executions');
    await ui.press('label:Close');
    await ui.waitUntil(() => !ui.shows('text:Executions'));
  }
});

test('finds the pages of the settings by their names', async () => {
  const ui = await start();
  await ui.keyboard.press('cmd+k');
  await ui.type(FIELD, 'account');
  await ui.keyboard.press('enter');
  await ui.waitFor('label:Back');
  await ui.waitFor('text:/^Manage your profile/');
});

test('closes with the same keys, and stays away from a dialog', async () => {
  const ui = await start();
  await ui.keyboard.press('cmd+k');
  await ui.waitFor(FIELD);
  await ui.keyboard.press('cmd+k');
  await ui.waitUntil(() => !ui.shows(FIELD));
  await ui.press('text:Me');
  await ui.press('label:Sign out');
  await ui.waitFor('text:Sign out?');
  await ui.keyboard.press('cmd+k');
  await ui.wait(300);
  expect(ui.shows(FIELD)).toBe(false);
});

test('offers the places while the Apps cannot be read', async () => {
  const ui = await start('macos', undefined, { appsFail: true });
  await ui.keyboard.press('cmd+k');
  await ui.waitFor('text:Could not load Apps');
  await ui.type(FIELD, 'notif');
  await ui.keyboard.press('enter');
  await ui.waitUntil(() => !ui.shows(FIELD));
});

test('is one icon by the tabs of a narrow window', async () => {
  const ui = await start('web', { width: 390, height: 780 });
  expect(ui.shows('text:/^Search/')).toBe(false);
  await ui.press(FIELD);
  await ui.waitFor('text:Garden desk');
});

test('fills a phone, where only a keyboard opens it', async () => {
  const ui = await start('ios', { width: 390, height: 800 });
  expect(ui.shows('text:/^Search/')).toBe(false);
  await ui.keyboard.press('cmd+k');
  await ui.waitFor(FIELD);
  await ui.press('text:Seeds');
  await ui.waitUntil(() => calls(ui, 'apps.open').length === 1);
});
