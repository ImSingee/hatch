/**
 * Where the UI starts in an app (`main.tsx` on a host that plays the
 * contract): at the page the user opens Hatch to, with nothing of the Desk
 * made before it, and at the Desk when that is not known in time. What
 * launched the app goes first.
 */
import { expect, open, test } from 'nsh/test';
import type { App, OpenOptions, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';

/** An instance whose user opens Hatch to `path`; with `held`, it says so
 * only once `answerNow` is called. */
function instance(path: string | null, held = false) {
  let answerNow = () => undefined as void;
  const asked = held
    ? new Promise<void>((resolve) => {
        answerNow = resolve;
      })
    : null;
  const answer = async (method: string): Promise<StubResponse> => {
    switch (method) {
      case 'GetHomepage':
        await asked;
        return path === null
          ? { status: 503, body: { code: 'unavailable' } }
          : {
              body: {
                homepage: { target: { page: 'agent' }, available: true, path },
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
      case 'GetNotification':
        return { status: 404, body: { code: 'not_found' } };
      default:
        return { body: {} };
    }
  };
  const network: OpenOptions['network'] = {
    [`POST ${ORIGIN}/*`]: (request: StubRequest) =>
      answer(/\/(\w+)$/.exec(request.url)?.[1] ?? ''),
    [`GET ${ORIGIN}/*`]: { status: 404, body: '' },
  };
  return { network, answerNow: () => answerNow() };
}

async function start(
  network: OpenOptions['network'],
  capabilities: string[] = [],
  platform: 'macos' | 'android' = 'macos',
): Promise<App> {
  const app = await open('./main.tsx', {
    platform,
    ...(platform === 'macos'
      ? { width: 1200, height: 900 }
      : { width: 400, height: 860 }),
    network,
    // The wait for the answer passes only as the test says.
    clock: {},
    host: {
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Test host', version: '1.2.0', platform },
          capabilities: [
            'apps.open',
            'apps.attach',
            'apps.close',
            'links',
            'push',
            ...capabilities,
          ],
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
        'hatch.host.url.open': null,
      },
    },
  });
  return app;
}

const asks = (app: App, method: string) =>
  app.requests().filter((request) => request.url.endsWith(`/${method}`)).length;
const opened = (app: App) =>
  app.host
    .calls()
    .filter((call) => call.name === 'hatch.host.apps.open')
    .map((call) => call.data as Record<string, unknown>);
const onDesk = (app: App) =>
  app.waitUntil(() => asks(app, 'ListDashboards') > 0);

test('starts at the homepage, and makes nothing of the Desk', async () => {
  for (const platform of ['macos', 'android'] as const) {
    const { network, answerNow } = instance('/agent', true);
    const app = await start(network, [], platform);
    await app.waitUntil(() => asks(app, 'GetHomepage') === 1);
    expect(app.shows('label:/^(Desk|Home)$/')).toBe(false);
    answerNow();
    await app.waitUntil(() => asks(app, 'ListSessions') > 0);
    await app.wait(300);
    expect(asks(app, 'ListDashboards')).toBe(0);
    // The Desk is one press away.
    await app.press('label:/^(Desk|Home)$/');
    await onDesk(app);
  }
});

test("opens an App's page the user starts at", async () => {
  const app = await start(instance('/app/garden#/beds').network);
  await app.waitUntil(() => opened(app).length === 1);
  expect(opened(app)[0]).toMatchObject({ slug: 'garden', route: '/beds' });
  expect(asks(app, 'ListDashboards')).toBe(0);
});

test('shows the Desk when the answer fails or takes long, and stays', async () => {
  await onDesk(await start(instance(null).network));

  const { network, answerNow } = instance('/agent', true);
  const app = await start(network);
  await onDesk(app);
  answerNow();
  await app.wait(300);
  expect(asks(app, 'ListSessions')).toBe(0);
});

test('shows what launched the app, not the homepage', async () => {
  for (const [name, data, shown] of [
    ['link.open', { path: '/apps' }, 'text:Garden'],
    ['push.opened', { notificationId: 'n4' }, 'text:Notification not found'],
  ] as const) {
    const { network, answerNow } = instance('/agent', true);
    const app = await start(network);
    await app.waitUntil(() => asks(app, 'GetHomepage') === 1);
    await app.host.send(`hatch.host.${name}`, data);
    await app.waitFor(shown);
    answerNow();
    await app.wait(300);
    expect(app.shows(shown)).toBe(true);
    expect(asks(app, 'ListDashboards') + asks(app, 'ListSessions')).toBe(0);
  }
});

test('shows what the user finds meanwhile, not the homepage', async () => {
  const { network, answerNow } = instance('/agent', true);
  const app = await start(network);
  await app.waitUntil(() => asks(app, 'GetHomepage') === 1);
  await app.keyboard.press('cmd+k');
  await app.type('label:Search Apps and pages', 'me');
  await app.keyboard.press('enter');
  answerNow();
  await app.waitFor('text:Avery Example');
  expect(asks(app, 'ListDashboards') + asks(app, 'ListSessions')).toBe(0);

  // A page only the web has, over the sections.
  const other = instance('/agent', true);
  const host = await start(other.network, ['pages']);
  await host.waitUntil(() => asks(host, 'GetHomepage') === 1);
  await host.host.send('hatch.host.link.open', { path: '/passkeys/add' });
  other.answerNow();
  await host.waitUntil(() => opened(host).length === 1);
  await host.wait(300);
  expect(opened(host)[0]).toEqual({ surface: 'page', path: '/passkeys/add' });
  expect(asks(host, 'ListSessions')).toBe(0);
  expect(
    host.host.calls().some((call) => call.name === 'hatch.host.apps.close'),
  ).toBe(false);
});

test('starts at the runs of all Apps', async () => {
  const app = await start(instance('/executions').network);
  await app.waitFor('text:Runs of the tasks of all Apps');
  expect(asks(app, 'ListDashboards')).toBe(0);
});

test('shows a page only the web has where the host can, else the Desk', async () => {
  const { network } = instance('/passkeys/add');
  const app = await start(network, ['pages']);
  await app.waitUntil(() => opened(app).length === 1);
  expect(opened(app)[0]).toEqual({ surface: 'page', path: '/passkeys/add' });

  const plain = await start(network, ['url.open']);
  await onDesk(plain);
  expect(
    plain.host.calls().filter((call) => call.name === 'hatch.host.url.open'),
  ).toEqual([]);
});
