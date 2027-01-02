/**
 * The desk of a wide browser window (`screens/desk-mode.ts`): a menu bar and a
 * Dock instead of the sidebar, each page and App in a window of its own, one
 * App beside another, and what minimizing, closing and Escape leave running.
 */
import { expect, open, test } from 'nsh/test';
import type { App, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';

/** The live version of an App that was deployed again. */
const versions: Record<string, number> = {};
let sessions = 0;

const app = (id: string, slug: string, name: string) => ({
  id,
  slug,
  name,
  status: 'deployed',
  createdAt: '2026-12-07T08:00:00.000Z',
  updatedAt: '2026-12-07T09:00:00.000Z',
  view: { currentVersion: versions[id] ?? 1, frontend: { runtime: 'native' } },
});

const answer = (method: string): StubResponse => {
  switch (method) {
    case 'ListApps':
      return {
        body: {
          resources: [app('a1', 'garden', 'Garden'), app('a2', 'shed', 'Shed')],
        },
      };
    case 'ListPins':
      return {
        body: {
          appPins: [
            {
              id: 'p1',
              appId: 'a1',
              appSlug: 'garden',
              label: 'Beds',
              appStatus: 'deployed',
            },
          ],
        },
      };
    default:
      return { body: {} };
  }
};

const page = (address: string, width = 1400, clock?: object) =>
  open('./dev/web-page.tsx', {
    clock,
    platform: 'web',
    width,
    height: 860,
    network: {
      [`POST ${ORIGIN}/*`]: (request: StubRequest) =>
        answer(/\/(\w+)$/.exec(request.url)?.[1] ?? ''),
      [`GET ${ORIGIN}/*`]: { status: 404, body: '' },
    },
    host: {
      params: { address: ORIGIN + address },
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Hatch', version: '1.0.0', platform: 'web' },
          capabilities: ['apps.open', 'apps.attach', 'apps.close'],
        },
        'hatch.host.session.get': {
          origin: ORIGIN,
          token: null,
          user: { id: 'u1', name: 'Avery Example', email: null },
        },
        'hatch.host.session.expired': null,
        'hatch.host.apps.open': (data: unknown) => ({
          // Never one that ended.
          sessionId: `s${++sessions}-${(data as { appId: string }).appId}`,
          presentation: 'embedded',
        }),
        'hatch.host.apps.attach': { attached: true },
        'hatch.host.apps.close': null,
      },
    },
  });

const calls = (ui: App, name: string) =>
  ui.host.calls().filter((call) => call.name === `hatch.host.apps.${name}`);

const dock = async (ui: App, selector: string) => {
  await ui.hover('dock-edge');
  await ui.waitFor(selector);
};

test('has a menu bar and a Dock where the window is wide, else the tabs', async () => {
  const ui = await page('/agent');
  await ui.waitFor('text:All apps');
  expect(ui.shows('label:/^Close window/')).toBe(true);
  // The Dock waits below the edge.
  expect(ui.shows('label:Beds')).toBe(false);
  await dock(ui, 'label:Beds');
  await ui.setViewport(540, 860);
  await ui.waitUntil(() => !ui.shows('label:/^Close window/'));
  expect(ui.shows('label:Me')).toBe(true);
  await ui.setViewport(1400, 860);
  await ui.waitFor('label:/^Close window/');
});

test('opens the desk, all Apps and the settings from the menu bar', async () => {
  const ui = await page('/agent');
  await ui.press('text:All apps');
  await ui.waitFor('label:Shed');
  await ui.press('label:Account menu');
  await ui.press('text:Settings');
  await ui.waitFor('text:Appearance');
  // The desk itself is no window.
  await ui.press('text:Desk');
  await ui.waitUntil(() => !ui.shows('label:/^Close window/'));
});

test('minimizes a running App, and ends it on closing its window', async () => {
  const ui = await page('/agent');
  await dock(ui, 'label:Beds');
  await ui.press('label:Beds');
  await ui.waitUntil(() => calls(ui, 'open').length === 1);
  await ui.press('label:Minimise window');
  await ui.waitUntil(() => !ui.shows('label:/^Close window/'));
  // It goes on, and comes back as it was.
  await dock(ui, 'label:Beds, running');
  await ui.press('label:Beds, running');
  await ui.waitFor('label:Minimise window');
  expect(calls(ui, 'open')).toHaveLength(1);
  expect(calls(ui, 'close')).toHaveLength(0);
  await ui.keyboard.press('escape');
  await ui.waitUntil(() => !ui.shows('label:/^Close window/'));
  expect(calls(ui, 'close')).toHaveLength(0);
  await dock(ui, 'label:Beds, running');
  await ui.press('label:Beds, running');
  await ui.press('label:/^Close window/');
  await ui.waitUntil(() => calls(ui, 'close').length === 1);
  await dock(ui, 'label:Beds');
});

test('has the new version of an App in its title bar', async () => {
  versions.a1 = 1;
  const ui = await page('/app/garden', 1400, {});
  await ui.waitUntil(() => calls(ui, 'attach').length === 1);
  expect(ui.shows('text:Update available')).toBe(false);
  versions.a1 = 2;
  await ui.clock?.runFor(30_000);
  await ui.waitFor('text:Update available');
  await ui.press('text:Update available');
  await ui.waitUntil(() => calls(ui, 'open').length === 2);
  await ui.waitUntil(() => !ui.shows('text:Update available'));
});

test('puts an App of the Dock beside the window in front', async () => {
  const ui = await page('/app/shed');
  await ui.waitUntil(() => calls(ui, 'open').length === 1);
  await dock(ui, 'label:Beds');
  await ui.rightClick('label:Beds');
  await ui.press('text:Open beside');
  await ui.waitUntil(() => calls(ui, 'open').length === 2);
  await ui.waitFor('label:Close Garden');
  // Beside the next page, too; the desk shows neither.
  await ui.press('text:Agent');
  await ui.waitFor('text:New chat');
  expect(ui.shows('label:Close Garden')).toBe(true);
  await ui.press('text:Desk');
  await ui.waitUntil(() => !ui.shows('label:Close Garden'));
  expect(calls(ui, 'close')).toHaveLength(0);
  // Its view stays meanwhile: one made again would load the App again.
  const attached = calls(ui, 'attach').length;
  await ui.press('text:Agent');
  await ui.waitFor('label:Close Garden');
  expect(calls(ui, 'attach')).toHaveLength(attached);
});

test('fills the window with the one in front, and keeps the menu bar at hand', async () => {
  const ui = await page('/agent');
  await ui.press('label:Maximize window');
  await ui.waitFor('label:Restore window');
  await ui.waitUntil(() => !ui.shows('text:All apps'));
  await ui.hover('menu-edge');
  await ui.waitFor('text:All apps');
  await ui.hover('text:No chats yet.');
  await ui.waitUntil(() => !ui.shows('text:All apps'));
  await ui.press('label:Restore window');
  await ui.waitFor('label:Maximize window');
});
