/**
 * The UI in a page of the instance (`docs/web-ui.md`): it shows what the
 * page's address names, with the browser's session, and leads to the classic
 * UI when it cannot start. What it writes into the address and the history
 * is `test/page-address.test.ts`'s.
 */
import { expect, open, test } from 'nsh/test';
import type { App } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';

const page = (
  address: string,
  contract = { min: 1, max: 1 },
  network: Record<string, object> = {},
  file = './dev/web-page.tsx',
  width = 1100,
) =>
  open(file, {
    platform: 'web',
    width,
    height: 760,
    network: {
      [`POST ${ORIGIN}/api/rpc/hatch.platform.v1.AgentService/ListSessions`]: {
        body: {
          sessions: [
            {
              id: 'c1',
              title: 'Seed swap',
              status: 'idle',
              createdAt: '2026-12-07T08:00:00.000Z',
              updatedAt: '2026-12-07T09:00:00.000Z',
            },
          ],
        },
      },
      [`POST ${ORIGIN}/api/rpc/hatch.platform.v1.AppService/ListApps`]: {
        body: {
          resources: [
            {
              id: 'a1',
              slug: 'seed-swap',
              name: 'Seed swap',
              status: 'deployed',
              createdAt: '2026-12-07T08:00:00.000Z',
              updatedAt: '2026-12-07T09:00:00.000Z',
              view: { currentVersion: 1 },
            },
          ],
        },
      },
      ...network,
      // The first that fits answers: this one is the last.
      ...(`POST ${ORIGIN}/*` in network
        ? {}
        : {
            [`POST ${ORIGIN}/*`]: { status: 404, body: { code: 'not_found' } },
          }),
    },
    host: {
      params: { address: ORIGIN + address },
      handlers: {
        'hatch.host.url.open': { opened: true },
        'hatch.host.session.expired': null,
        'hatch.host.hello': {
          contract,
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

/** What the page wrote into the address and the history. */
const written = (app: App) =>
  app.host
    .posts()
    .map(({ data }) => data as { url: string; history?: string })
    .filter(({ history }) => history)
    .map(({ url, history }) => `${history} ${url.slice(ORIGIN.length)}`);

/** Presses what `selector` names in the Dock, which waits below the edge. */
const inDock = async (app: App, selector: string, menu?: string) => {
  await app.hover('dock-edge');
  await app.waitFor(selector);
  if (menu === undefined) return app.press(selector);
  await app.rightClick(selector);
  await app.press(menu);
};

test('starts with what the address names, and makes no other section', async () => {
  const app = await page('/agent');
  await app.waitFor('text:Seed swap');
  const asked = () => app.requests().map((request) => request.url);
  // Its widgets would start Apps nobody looks at.
  expect(asked().filter((url) => url.includes('Dashboard'))).toEqual([]);
  await app.press('text:Desk');
  await app.waitFor('text:Could not load your dashboards');
  expect(asked().some((url) => url.includes('Dashboard'))).toBe(true);
  // The browser's cookie says who asks.
  for (const { headers } of app.requests())
    expect(headers.authorization).toBe(undefined);
});

test('says each time that the session was refused, which has no token to tell it by', async () => {
  const refused = { status: 401, body: { code: 'unauthenticated' } };
  const app = await page('/notifications', undefined, {
    [`POST ${ORIGIN}/*`]: refused,
    [`GET ${ORIGIN}/*`]: refused,
  });
  const reports = () =>
    app.host.posts().filter(({ name }) => name.endsWith('session.expired'));
  await app.waitUntil(() => reports().length > 0);
  await app.wait(500);
  const before = reports().length;
  await app.press('text:Desk');
  await app.waitUntil(() => reports().length > before);
});

test('writes the address of an App that did not open, as of one that did', async () => {
  const app = await page(
    '/app/seed-swap#beds/3',
    undefined,
    {},
    undefined,
    700,
  );
  await app.waitFor('text:Could not open Seed swap');
  // It names the App already, and where in it.
  expect(written(app)).toEqual([]);
  await app.press('label:Agent');
  await app.waitUntil(() => written(app).length === 1);
  await app.press('label:Apps');
  await app.waitUntil(() => written(app).length === 2);
  expect(written(app)).toEqual(['push /agent', 'push /app/seed-swap#beds/3']);
});

test("keeps the address of an App's tasks while their file is on its way", async () => {
  const app = await page(
    '/app/seed-swap/tasks/runs?task=sort',
    undefined,
    {},
    './dev/late-files-page.tsx',
  );
  // The list behind them is there already.
  await app.waitUntil(() =>
    app.requests().some(({ url }) => url.endsWith('/ListPins')),
  );
  await app.wait(200);
  expect(written(app)).toEqual([]);
});

/** The App with the pages under its details; the instance finds it by an
 * address it had before, too. */
const managed = {
  [`POST ${ORIGIN}/api/rpc/hatch.platform.v1.AppService/GetApp`]: {
    body: {
      resource: {
        id: 'a1',
        slug: 'seed-swap',
        name: 'Seed swap',
        status: 'deployed',
        createdAt: '2026-12-07T08:00:00.000Z',
        updatedAt: '2026-12-07T09:00:00.000Z',
        view: {
          currentVersion: 1,
          ops: { kv: { enabled: true, entryCount: 0 } },
        },
      },
    },
  },
};

test("says the address of a part of an App before the part's file is there", async () => {
  const app = await page(
    '/app/seed-swap/manage',
    undefined,
    managed,
    './dev/late-files-page.tsx',
  );
  await app.press('text:Keys and values');
  await app.wait(200);
  // Into the entry the step made, and no other: one Back undoes it.
  expect(written(app)).toEqual(['replace /app/seed-swap/manage#kv']);
});

test('corrects the address of a part opened by a slug the App has left', async () => {
  const app = await page('/app/old-swap/manage#kv', undefined, managed);
  await app.waitUntil(() =>
    written(app).includes('replace /app/seed-swap/manage#kv'),
  );
});

test('leads to the same page of the classic UI when it cannot start', async () => {
  const app = await page('/app/seed-swap?from=mail#beds/3', { min: 2, max: 2 });
  await app.press('text:Open the classic version');
  expect(app.host.posts().at(-1)).toMatchObject({
    data: { url: `${ORIGIN}/app/seed-swap?from=mail&web-ui=react#beds/3` },
  });
});

/** Seed swap is pinned, and the Apps take a while to come. */
const PINNED = {
  [`POST ${ORIGIN}/api/rpc/hatch.platform.v1.PinService/ListPins`]: {
    body: {
      appPins: [
        {
          id: 'p1',
          appId: 'a1',
          appSlug: 'seed-swap',
          label: 'Swaps',
          route: '',
          position: 0,
          archived: false,
        },
      ],
    },
  },
};

test('adds one entry for an App opened from another page before the Apps are read', async () => {
  const app = await page('/agent', undefined, {
    ...PINNED,
    [`POST ${ORIGIN}/api/rpc/hatch.platform.v1.AppService/ListApps`]: {
      delay: 600,
      body: {
        resources: [
          {
            id: 'a1',
            slug: 'seed-swap',
            name: 'Seed swap',
            status: 'deployed',
            createdAt: '2026-12-07T08:00:00.000Z',
            updatedAt: '2026-12-07T09:00:00.000Z',
            view: { currentVersion: 1 },
          },
        ],
      },
    },
  });
  await inDock(app, 'label:Swaps');
  await app.waitFor('text:Could not open Seed swap');
  await app.wait(500);
  // Not the list's first: Back would stop there.
  expect(written(app)).toEqual(['push /app/seed-swap']);
});

test('shows the list on Back from an App the browser led to', async () => {
  const app = await page('/agent', undefined, {}, undefined, 700);
  // The Apps are there already: they take what is asked at once.
  await app.press('label:Apps');
  await app.waitFor('text:/^Seed swap$/');
  await app.press('label:Agent');
  await app.waitUntil(() => written(app).length === 2);
  await app.host.send('dev.page.step', { url: `${ORIGIN}/app/seed-swap` });
  await app.waitFor('text:Could not open Seed swap');
  await app.press('label:Back');
  await app.waitUntil(() => written(app).at(-1)?.endsWith('/apps') === true);
  expect(app.shows('text:Could not open Seed swap')).toBe(false);
});

test('follows the user on from a section that has not come', async () => {
  const app = await page(
    '/agent',
    undefined,
    PINNED,
    './dev/late-apps-page.tsx',
  );
  await inDock(app, 'label:Swaps');
  await app.wait(200);
  await app.press('label:Notifications');
  await app.waitUntil(() => written(app).length === 1);
  await inDock(app, 'label:Swaps', 'text:App details');
  await app.wait(200);
  await app.press('text:Agent');
  await app.waitUntil(() => written(app).length === 2);
  expect(written(app)).toEqual(['push /notifications', 'push /agent']);
});
