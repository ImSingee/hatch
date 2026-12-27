/**
 * What the account page makes of the instance's answers: Connect JSON leaves
 * out what is empty or false, lists come in pages, a target of the homepage is
 * one of three kinds, and a key's last day is a local day.
 */
import { describe, expect, it } from 'vitest';
import { Instance } from '../app/core/instance';
import {
  homepageInput,
  readAppRoutes,
  readHomepageSettings,
  secondsUntilEndOf,
} from '../app/core/own-account';
import type { HomepageTarget } from '../app/core/own-account';
import { readUserAgent } from '../../hatch-platform-api/user-agent';

const ORIGIN = 'https://hatch.example.test';

function instance(answers: { status?: number; body: unknown }[]) {
  const sent: { method: string; body: unknown }[] = [];
  const client = new Instance({
    origin: ORIGIN,
    token: () => 't0k3n',
    fetch: async (input, init) => {
      sent.push({
        method: String(input).split('/').at(-1) ?? '',
        body: JSON.parse(String(init?.body)),
      });
      const { status = 200, body } = answers.shift() ?? { body: {} };
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  return { client, sent };
}

describe('the lists of an account', () => {
  it('reads every page, and an entry that names no more than its id', async () => {
    const { client, sent } = instance([
      { body: { sessions: [{ id: 's1', current: true }], nextCursor: 'n1' } },
      { body: { sessions: [{ id: 's2' }, { userAgent: 'no id' }] } },
    ]);
    await expect(client.loginSessions()).resolves.toEqual([
      { id: 's1', updatedAt: null, userAgent: null, current: true },
      { id: 's2', updatedAt: null, userAgent: null, current: false },
    ]);
    expect(sent.map((call) => call.body)).toEqual([
      { limit: 100 },
      { limit: 100, cursor: 'n1' },
    ]);
  });

  it('are empty when the answer leaves them out', async () => {
    const { client } = instance([{ body: {} }, { body: {} }]);
    await expect(client.apiKeys()).resolves.toEqual([]);
    await expect(client.passkeys()).resolves.toEqual([]);
  });
});

describe('a new API key', () => {
  it('names no lifetime for one that never expires', async () => {
    const made = { body: { apiKey: { id: 'k1', name: 'CLI' }, key: 'secret' } };
    const { client, sent } = instance([made, made]);
    await client.createApiKey('CLI', null);
    await client.createApiKey('CLI', 3600);
    expect(sent.map((call) => call.body)).toEqual([
      { name: 'CLI' },
      { name: 'CLI', expiresInSeconds: 3600 },
    ]);
  });

  it('is a failure when the answer has no key', async () => {
    const { client } = instance([{ body: { apiKey: { id: 'k1' } } }]);
    await expect(client.createApiKey('CLI', null)).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });

  it('lasts until the end of a local day from tomorrow on', () => {
    const now = new Date(2026, 2, 10, 23, 30);
    expect(secondsUntilEndOf('2026-03-10', now)).toBeNull();
    expect(secondsUntilEndOf('2026-03-11', now)).toBe(
      (new Date(2026, 2, 11, 23, 59, 59).getTime() - now.getTime()) / 1000,
    );
    expect(secondsUntilEndOf('2037-01-01', now)).toBeNull();
    expect(secondsUntilEndOf('soon', now)).toBeNull();
  });
});

describe('what the instance refuses', () => {
  it.each([
    ['PASSWORD_INCORRECT', 'password_incorrect'],
    ['PASSWORD_NOT_SET', 'password_not_set'],
  ])('reads %s', async (code, read) => {
    const { client } = instance([
      {
        status: 400,
        body: {
          code: 'failed_precondition',
          details: [
            {
              type: 'hatch.platform.v1.PublicError',
              debug: { code },
            },
          ],
        },
      },
    ]);
    await expect(client.changePassword('a', 'b')).rejects.toMatchObject({
      code: read,
    });
  });
});

describe('the homepage', () => {
  const targets: [unknown, HomepageTarget][] = [
    [{ page: 'agent' }, { kind: 'page', page: 'agent' }],
    [{ dashboardId: 'd1' }, { kind: 'dashboard', dashboardId: 'd1' }],
    [{ app: { appId: 'a1' } }, { kind: 'app', appId: 'a1', entryHash: '' }],
    [
      { app: { appId: 'a1', entryHash: '/beds' } },
      { kind: 'app', appId: 'a1', entryHash: '/beds' },
    ],
  ];
  it.each(targets)('reads and writes %j', (sent, target) => {
    expect(
      readHomepageSettings({
        homepage: { target: sent, available: true, path: '/somewhere' },
      }),
    ).toEqual({ target, available: true, path: '/somewhere', apps: [] });
    expect(homepageInput(target)).toEqual(sent);
  });

  it('is unavailable when the answer leaves that out', () => {
    expect(
      readHomepageSettings({
        homepage: { target: { dashboardId: 'gone' } },
        apps: [{ id: 'a1', name: 'Garden desk' }, {}],
      }),
    ).toMatchObject({
      available: false,
      path: '/dashboard',
      apps: [{ id: 'a1', name: 'Garden desk' }],
    });
  });

  it('suggests the pages of the App that is live', () => {
    const routes = [{ path: '/beds', description: 'Beds' }, { path: '/log' }];
    expect(
      readAppRoutes({ resource: { view: { manifest: { app: { routes } } } } }),
    ).toEqual([
      { path: '/beds', description: 'Beds' },
      { path: '/log', description: '' },
    ]);
    expect(readAppRoutes({ resource: { view: {} } })).toEqual([]);
  });
});

describe('a User-Agent', () => {
  it.each([
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      { kind: 'desktop', browser: 'Edge', os: 'macOS', product: null },
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
      { kind: 'mobile', browser: 'Safari', os: 'iOS', product: null },
    ],
    [
      'Mozilla/5.0 (Linux; Android 15; Pixel Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      { kind: 'tablet', browser: 'Chrome', os: 'Android', product: null },
    ],
    [
      'hatch-cli/0.4.2',
      { kind: 'unknown', browser: null, os: null, product: 'hatch-cli/0.4.2' },
    ],
    [null, { kind: 'unknown', browser: null, os: null, product: null }],
  ])('%s', (value, summary) => {
    expect(readUserAgent(value)).toEqual(summary);
  });
});
