/**
 * RenameApp: open to every credential type, backed by the Web UI's domain
 * service (validation, conflicts, the old slug's history, the desk event).
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicApiContext } from './auth';

const fixture = vi.hoisted(() => ({
  credential: undefined as PublicApiContext | undefined,
  publishPlatformEvent: vi.fn<(event: unknown) => void>(),
}));

vi.mock('~/db', async () => {
  const { createTestDb } = await import('~/db/test-db');
  return createTestDb();
});
vi.mock('./auth', async () => {
  const { publicApiError } = await import('./errors');
  return {
    authenticatePublicApi: async () => {
      if (!fixture.credential) throw publicApiError('UNAUTHORIZED');
      return fixture.credential;
    },
  };
});
vi.mock('~server/platform-events', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~server/platform-events')>()),
  publishPlatformEvent: fixture.publishPlatformEvent,
}));
vi.stubEnv('SECRET', 'app-rename-test-secret-at-least-32-characters');
vi.stubEnv('APP_URL', 'https://hatch.example.test');

const { db, schema } = await import('~/db');
const { handlePlatformApiRequest } = await import('./http');
const { appIdForSlug } = await import('~server/apps/access');

const user = { id: 'u1', email: 'owner@example.test', name: 'Owner' };
const CREDENTIALS: Record<string, PublicApiContext> = {
  session: {
    run: null,
    session: { id: 's1', expiresAt: new Date(Date.now() + 60_000) },
    status: {
      authenticated: true,
      credentialType: 'session',
      authority: 'platform',
      expiresAt: null,
      user,
    },
  },
  'api-key': {
    run: null,
    status: {
      authenticated: true,
      credentialType: 'api-key',
      authority: 'platform',
      expiresAt: null,
      user,
      key: { id: 'k1', name: null },
    },
  },
  run: {
    run: { runId: 'r1', sessionId: 'as1', runnerId: 'rn1' },
  } as PublicApiContext,
};

const rename = (body: unknown) => call('RenameApp', body);

async function call(method: string, body: unknown) {
  const response = await handlePlatformApiRequest(
    new Request(
      `https://hatch.example.test/api/rpc/hatch.platform.v1.AppService/${method}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'connect-protocol-version': '1',
        },
        body: JSON.stringify(body),
      },
    ),
  );
  return { status: response.status, data: await response.json() };
}

/** The public error code of a failed call. */
async function failure(body: unknown) {
  const { status, data } = await rename(body);
  expect(status).toBeGreaterThanOrEqual(400);
  return {
    status,
    code: (data.details as { debug?: { code?: string } }[] | undefined)?.[0]
      ?.debug?.code,
  };
}

beforeEach(async () => {
  fixture.credential = CREDENTIALS.session;
  fixture.publishPlatformEvent.mockClear();
  await db.delete(schema.apps);
  await db.insert(schema.apps).values([
    { id: 'app-tracker', slug: 'tracker', name: 'Tracker' },
    { id: 'app-ledger', slug: 'ledger', name: 'Ledger' },
  ]);
});
afterAll(async () => {
  await db.$client.close();
  vi.unstubAllEnvs();
});

describe('RenameApp', () => {
  it.each(Object.keys(CREDENTIALS))(
    'lets a %s rename an App by id or slug, keeping the old slug reachable',
    async (credential) => {
      fixture.credential = CREDENTIALS[credential];

      expect(await rename({ id: 'tracker', slug: 'habits' })).toEqual({
        status: 200,
        data: {
          id: 'app-tracker',
          slug: 'habits',
          previousSlug: 'tracker',
          changed: true,
        },
      });
      expect(
        (await rename({ id: 'app-tracker', slug: 'habit-log' })).data,
      ).toMatchObject({ slug: 'habit-log', previousSlug: 'habits' });

      await expect(appIdForSlug('tracker')).resolves.toBe('app-tracker');
      expect(fixture.publishPlatformEvent).toHaveBeenCalledWith({
        type: 'dashboards.updated',
      });
    },
  );

  it('reports an unchanged slug without touching anything', async () => {
    expect(await rename({ id: 'tracker', slug: 'tracker' })).toEqual({
      status: 200,
      // Proto3 JSON leaves out `changed: false`, the default.
      data: { id: 'app-tracker', slug: 'tracker', previousSlug: 'tracker' },
    });
    expect(fixture.publishPlatformEvent).not.toHaveBeenCalled();
  });

  it('refuses a slug another App holds with APP_SLUG_TAKEN', async () => {
    expect(await failure({ id: 'tracker', slug: 'ledger' })).toEqual({
      status: 409,
      code: 'APP_SLUG_TAKEN',
    });
    await expect(appIdForSlug('tracker')).resolves.toBe('app-tracker');
  });

  it('lets an App take a slug another App left, which then reaches it', async () => {
    await rename({ id: 'ledger', slug: 'books' });
    expect((await rename({ id: 'tracker', slug: 'ledger' })).status).toBe(200);
    await expect(appIdForSlug('ledger')).resolves.toBe('app-tracker');
  });

  it('lets GetApp find an App by an old slug only when asked by address', async () => {
    const get = (body: unknown) => call('GetApp', body);
    await rename({ id: 'tracker', slug: 'habits' });
    expect((await get({ id: 'tracker' })).status).toBe(404);
    for (const id of ['tracker', 'habits', 'app-tracker'])
      expect(await get({ id, byAddress: true })).toMatchObject({
        status: 200,
        data: { resource: { id: 'app-tracker', slug: 'habits' } },
      });
    expect((await get({ id: 'missing', byAddress: true })).status).toBe(404);
    // Whoever holds the slug now wins.
    await rename({ id: 'ledger', slug: 'tracker' });
    expect((await get({ id: 'tracker', byAddress: true })).data).toMatchObject({
      resource: { id: 'app-ledger' },
    });
  });

  it('addresses Apps by id or current slug only, never an old slug', async () => {
    await rename({ id: 'tracker', slug: 'habits' });
    expect(await failure({ id: 'tracker', slug: 'other' })).toEqual({
      status: 404,
      code: 'NOT_FOUND',
    });
  });

  it('rejects malformed slugs before the domain service', async () => {
    for (const slug of ['', 'Upper', '-lead', 'under_score', 'a'.repeat(65)])
      expect(await failure({ id: 'tracker', slug })).toEqual({
        status: 400,
        code: 'BAD_REQUEST',
      });
  });

  it('requires a credential', async () => {
    fixture.credential = undefined;
    expect((await failure({ id: 'tracker', slug: 'habits' })).status).toBe(401);
  });
});
