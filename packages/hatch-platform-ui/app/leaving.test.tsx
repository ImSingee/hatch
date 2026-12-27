/**
 * Leaving the page of the instance (closing its tab, reloading, a link in the
 * same tab): the browser asks first while something typed or changed would be
 * lost, and only then (`dev/page-around.ts` says whether it asks).
 */
import { expect, open, test } from 'nsh/test';
import type { App, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';

const DASHBOARD = {
  id: 'd1',
  name: 'Garden',
  pinned: true,
  autoRefreshSeconds: 0,
};
const PLACES = [{ id: 'p1', x: 0, y: 0, w: 4, h: 3 }];
const CHAT = {
  id: 'c1',
  title: 'Seed swap',
  status: 'idle',
  createdAt: '2026-12-07T08:00:00.000Z',
  updatedAt: '2026-12-07T09:00:00.000Z',
};
const ANSWERS: Record<string, unknown> = {
  ListSessions: { sessions: [CHAT] },
  GetSession: { session: CHAT, messages: [], runs: [] },
  ListDashboards: { dashboards: [DASHBOARD] },
  GetDashboard: {
    detail: {
      dashboard: DASHBOARD,
      revision: 1,
      layouts: { desktop: PLACES, tablet: PLACES, mobile: PLACES },
      widgets: [
        {
          id: 'p1',
          appId: 'a1',
          appSlug: 'beds',
          appName: 'Beds',
          widgetId: 'today',
          name: 'Today',
          runtime: 'native',
          defaultSize: { w: 4, h: 3 },
          supportedSizes: [],
        },
      ],
    },
  },
  ListApps: { resources: [] },
  ListPins: { appPins: [] },
  ListAvailableWidgets: { widgets: [] },
};

const page = (address: string) =>
  open('./dev/web-page.tsx', {
    platform: 'web',
    width: 1500,
    height: 900,
    network: {
      [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => {
        const body = ANSWERS[request.url.split('/').pop() ?? ''];
        return body
          ? { body }
          : { status: 404, body: { code: 'not_found', message: 'None.' } };
      },
    },
    host: {
      params: { address: ORIGIN + address },
      handlers: {
        'hatch.host.url.open': { opened: true },
        'hatch.host.session.expired': null,
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Hatch', version: '1.0.0', platform: 'web' },
          capabilities: ['url.open'],
        },
        'hatch.host.session.get': {
          origin: ORIGIN,
          token: null,
          user: { id: 'u1', name: 'Avery Example', email: null },
        },
      },
    },
  });

/** Whether the browser asks before the page goes. */
const asks = (app: App) =>
  (app.host.posts() as { name: string; data: { asks?: boolean } }[])
    .map((post) => post.data?.asks)
    .filter((asked) => asked !== undefined)
    .at(-1) ?? false;

test('asks before the page goes with a message not sent yet', async () => {
  const app = await page('/agent');
  expect(asks(app)).toBe(false);
  await app.press('text:Seed swap');
  await app.waitFor('label:Message');
  await app.type('label:Message', 'Water the beds');
  expect(asks(app)).toBe(true);
  // Kept while the user is elsewhere, so still to be lost.
  await app.press('text:Desk');
  await app.waitFor('text:Today');
  expect(asks(app)).toBe(true);
  await app.press('text:Agent');
  await app.clear('label:Message');
  expect(asks(app)).toBe(false);
});

test('asks before the page goes with changes of a dashboard', async () => {
  const app = await page('/dashboard');
  await app.waitFor('text:Today');
  await app.press('label:Garden');
  await app.press('text:Edit widgets');
  await app.waitFor('label:Options for Today');
  await app.waitUntil(() => !app.shows('text:Edit widgets'));
  await app.press('label:Options for Today');
  await app.press('text:Remove');
  expect(asks(app)).toBe(true);
  await app.press('text:Cancel');
  expect(asks(app)).toBe(false);
});
