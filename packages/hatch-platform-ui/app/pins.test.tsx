/**
 * The pinned Apps beside every page (`main.tsx` on a host that plays the
 * contract): in the sidebar, or behind a button in a narrow window, also
 * where the Desk was never made.
 */
import { expect, open, test } from 'nsh/test';
import type { App, OpenOptions, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';

const pin = (id: string, label: string, more: Record<string, string> = {}) => ({
  id,
  appId: 'a1',
  appSlug: 'garden',
  label,
  appStatus: 'deployed',
  ...more,
});

/** An instance whose user opens Hatch to the Agent. */
function instance() {
  const state = {
    pins: [
      pin('n1', 'Beds', { entryHash: '/beds' }),
      pin('n2', 'Old shed', { appId: 'a2', appStatus: 'archived' }),
      pin('n3', 'Tools', { entryHash: '/tools' }),
    ],
    refuse: false,
    events: '',
  };
  const answer = (method: string, body: string): StubResponse => {
    switch (method) {
      case 'GetHomepage':
        return {
          body: {
            homepage: {
              target: { page: 'agent' },
              available: true,
              path: '/agent',
            },
          },
        };
      case 'ListApps':
        return {
          body: {
            resources: [
              {
                id: 'a1',
                slug: 'garden',
                name: 'Garden',
                status: 'deployed',
                updatedAt: '2026-12-07T09:00:00.000Z',
                view: { currentVersion: 1, frontend: { runtime: 'native' } },
              },
            ],
          },
        };
      case 'ListPins':
        return { body: { appPins: state.pins } };
      case 'UnpinApp':
        if (state.refuse) return { status: 503, body: { code: 'unavailable' } };
        state.pins = state.pins.filter(
          (entry) => entry.id !== JSON.parse(body).pinId,
        );
        return { body: {} };
      default:
        return { body: {} };
    }
  };
  const network: OpenOptions['network'] = {
    [`POST ${ORIGIN}/*`]: (request: StubRequest) =>
      answer(/\/(\w+)$/.exec(request.url)?.[1] ?? '', request.body ?? '{}'),
    [`GET ${ORIGIN}/api/events`]: (): StubResponse => {
      const body = state.events;
      state.events = '';
      return { headers: { 'content-type': 'text/event-stream' }, body };
    },
    [`GET ${ORIGIN}/*`]: { status: 404, body: '' },
  };
  return { state, network };
}

const start = (network: OpenOptions['network'], width: number): Promise<App> =>
  open('./main.tsx', {
    platform: 'macos',
    width,
    height: 900,
    network,
    host: {
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Test host', version: '1.2.0', platform: 'macos' },
          capabilities: ['apps.open', 'apps.attach', 'apps.close'],
        },
        'hatch.host.session.get': {
          origin: ORIGIN,
          token: 't0k3n',
          user: { id: 'u1', name: 'Avery Example', email: null },
        },
        'hatch.host.session.expired': null,
        'hatch.host.apps.open': { sessionId: 's1', presentation: 'embedded' },
        'hatch.host.apps.attach': { attached: true },
        'hatch.host.apps.close': null,
      },
    },
  });

const asked = (app: App, method: string) =>
  app.requests().filter((request) => request.url.endsWith(`/${method}`)).length;
const opened = (app: App) =>
  app.host
    .calls()
    .filter((call) => call.name === 'hatch.host.apps.open')
    .map((call) => call.data as { appId: string; route: string });

test('has the pinned Apps beside a page the Desk was not made for', async () => {
  const { state, network } = instance();
  const app = await start(network, 1200);
  await app.waitFor('label:Tools');
  expect(asked(app, 'ListDashboards')).toBe(0);
  // Its App is archived.
  expect(app.shows('label:Old shed')).toBe(false);
  await app.press('label:Tools');
  await app.waitUntil(() => opened(app).length === 1);
  expect(opened(app)[0]).toMatchObject({ appId: 'a1', route: '/tools' });
  // Pinned on another device, with this page as it is.
  state.pins = [...state.pins, pin('n4', 'Seeds')];
  state.events = `event: platform\ndata: ${JSON.stringify({ type: 'pins.updated' })}\n\n`;
  await app.waitFor('label:Seeds');
});

test('unpins an App from its menu, and has it back when that is refused', async () => {
  const { state, network } = instance();
  const app = await start(network, 1200);
  await app.waitFor('label:Beds');
  state.refuse = true;
  await app.rightClick('label:Beds');
  await app.press('label:Unpin');
  await app.waitFor('text:Could not unpin the App');
  expect(app.shows('label:Beds')).toBe(true);
  state.refuse = false;
  await app.rightClick('label:Beds');
  await app.press('label:Unpin');
  await app.waitUntil(() => !app.shows('label:Beds'));
  await app.waitUntil(() => asked(app, 'UnpinApp') === 2);
  expect(app.shows('label:Tools')).toBe(true);
});

test('has the pinned Apps behind a button in a narrow window', async () => {
  const { network } = instance();
  const app = await start(network, 640);
  await app.waitFor('label:Pinned Apps');
  await app.press('label:Pinned Apps');
  expect(app.shows('label:Old shed')).toBe(false);
  await app.press('label:Beds');
  await app.waitUntil(() => opened(app).length === 1);
  expect(opened(app)[0]).toMatchObject({ appId: 'a1', route: '/beds' });
});
