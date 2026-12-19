/**
 * The dev harness as the reference host for the picker: it opens no
 * approval page but the instance's own, and a session the instance issues
 * as the user cancels is revoked, never saved.
 */
import { expect, open, test } from 'nsh/test';
import type { App, OpenOptions, StubRequest, StubResponse } from 'nsh/test';

const A = 'https://a.example.test';
const B = 'https://b.example.test';
const STORAGE_KEY = 'dev-host.instances.v1';

type Requests = { method: string; url: string; auth: string | null }[];

/** An instance at `A` that the harness saved before, signed out, whose
 * device login answers with `page` and whose token endpoint answers with
 * `token`. */
function instance(options: {
  page: string;
  token: () => StubResponse | Promise<StubResponse>;
}): { network: OpenOptions['network']; requests: Requests } {
  const requests: Requests = [];
  const network: OpenOptions['network'] = {
    [`POST ${A}/*`]: (request: StubRequest) => {
      const path = request.url.slice(A.length);
      requests.push({
        method: request.method,
        url: path,
        auth: request.headers.authorization ?? null,
      });
      switch (path) {
        case '/api/auth/device/code':
          return {
            body: {
              device_code: 'device-1',
              user_code: 'ABCD-EFGH',
              verification_uri_complete: options.page,
              expires_in: 600,
              interval: 1,
            },
          };
        case '/api/auth/device/token':
          return options.token();
        case '/api/auth/sign-out':
          return { body: { success: true } };
        default:
          return { status: 404, body: { code: 'not_found' } };
      }
    },
  };
  return { network, requests };
}

async function openHarness(network: OpenOptions['network']): Promise<App> {
  return open('./dev.tsx', {
    platform: 'macos',
    width: 1100,
    height: 800,
    network,
    storage: {
      [STORAGE_KEY]: JSON.stringify({
        instances: [{ origin: A, token: null, user: null, expired: false }],
        current: null,
      }),
    },
  });
}

test("opens no approval page but the instance's own", async () => {
  const { network, requests } = instance({
    page: `${B}/cli/authorize?user_code=ABCD-EFGH`,
    token: () => ({ status: 400, body: { error: 'authorization_pending' } }),
  });
  const app = await openHarness(network);
  await app.press('text:a.example.test');
  await app.press('text:Sign in with the browser');
  // The host refuses the sign-in itself: the instance is no use for it.
  await app.waitFor('text:Sign-in not available');
  expect(app.openedUrls()).toEqual([]);
  expect(requests.map((request) => request.url)).toEqual([
    '/api/auth/device/code',
  ]);
});

test('revokes a session the instance issued as the user cancelled', async () => {
  const opened: { app: App | null } = { app: null };
  const { network, requests } = instance({
    page: `${A}/cli/authorize?user_code=ABCD-EFGH`,
    // The user cancels while the first poll is under way; the instance
    // then answers it with a session.
    token: () => {
      const app = opened.app as App;
      void app.press('text:Cancel sign-in');
      return new Promise<StubResponse>((resolve) => {
        const answer = () =>
          app.shows('text:Sign-in cancelled')
            ? resolve({ body: { access_token: 'late-token' } })
            : setTimeout(answer, 10);
        answer();
      });
    },
  });
  const app = await openHarness(network);
  opened.app = app;
  await app.press('text:a.example.test');
  await app.press('text:Sign in with the browser');
  await app.waitUntil(() =>
    requests.some((request) => request.url === '/api/auth/sign-out'),
  );
  expect(
    requests.find((request) => request.url === '/api/auth/sign-out')?.auth,
  ).toBe('Bearer late-token');
  expect(app.storage()[STORAGE_KEY]).not.toContain('late-token');
  expect(app.shows('text:Sign-in cancelled')).toBe(true);
});
