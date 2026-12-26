/**
 * The UI in a page of the instance (`docs/web-ui.md`): it shows what the
 * page's address names, with the browser's session, and leads to the classic
 * UI when it cannot start. What it writes into the address and the history
 * is `test/page-address.test.ts`'s.
 */
import { expect, open, test } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';

const page = (address: string, contract = { min: 1, max: 1 }, network = {}) =>
  open('./dev/web-page.tsx', {
    platform: 'web',
    width: 1100,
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
      [`POST ${ORIGIN}/*`]: { status: 404, body: { code: 'not_found' } },
      ...network,
    },
    host: {
      params: { address: ORIGIN + address },
      handlers: {
        'hatch.host.url.open': { opened: true },
        'hatch.host.session.expired': null,
        'hatch.host.hello': {
          contract,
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

test('leads to the same page of the classic UI when it cannot start', async () => {
  const app = await page('/app/seed-swap?from=mail#beds/3', { min: 2, max: 2 });
  await app.press('text:Open the classic version');
  expect(app.host.posts().at(-1)).toMatchObject({
    data: { url: `${ORIGIN}/app/seed-swap?from=mail&web-ui=react#beds/3` },
  });
});
