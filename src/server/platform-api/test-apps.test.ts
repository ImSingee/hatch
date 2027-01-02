/**
 * CreateTestApp and SetTestAppLifetime: open to every credential type, with
 * stable error codes. The domain rules are covered in apps/test-apps.test.ts.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, isNotNull } from 'drizzle-orm';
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
// The data cutover lock lives in a database server.
vi.mock('~server/apps/data-table/provision', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  withAppDataCutoverLock: (_id: string, fn: () => Promise<unknown>) => fn(),
}));
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'hatch-test-app-rpc-'));
vi.stubEnv('HATCH_DATA_DIR', dataDir);
vi.stubEnv('SECRET', 'test-app-rpc-secret-at-least-32-characters');
vi.stubEnv('APP_URL', 'https://hatch.example.test');

const { db, schema } = await import('~/db');
const { handlePlatformApiRequest } = await import('./http');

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

// The chat of the Run credential.
await db.insert(schema.agentSessions).values({ id: 'as1' });

beforeEach(async () => {
  fixture.credential = CREDENTIALS.session;
  fixture.publishPlatformEvent.mockClear();
  await db.delete(schema.apps).where(isNotNull(schema.apps.testSourceAppId));
  await db.delete(schema.apps);
  await db.insert(schema.apps).values([
    { id: 'app-tracker', slug: 'tracker', name: 'Tracker' },
    { id: 'app-ledger', slug: 'ledger', name: 'Ledger' },
  ]);
});
afterAll(async () => {
  await db.$client.close();
  await rm(dataDir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

/** The public error code of a failed call. */
function failure({ status, data }: Awaited<ReturnType<typeof call>>) {
  return {
    status,
    code: (data.details as { debug?: { code?: string } }[] | undefined)?.[0]
      ?.debug?.code,
  };
}

describe('test Apps', () => {
  it.each(Object.keys(CREDENTIALS))(
    'lets a %s make one and set how long it lives',
    async (credential) => {
      fixture.credential = CREDENTIALS[credential];
      const made = await call('CreateTestApp', {
        sourceId: 'tracker',
        ttlSeconds: 3600,
      });
      expect(made).toMatchObject({
        status: 200,
        data: {
          resource: {
            slug: 'tracker-test',
            view: {
              test: {
                source: { id: 'app-tracker', slug: 'tracker', name: 'Tracker' },
              },
            },
          },
        },
      });
      const { id } = made.data.resource;
      expect(
        (
          await db.query.agentSessionApps.findMany({ where: { appId: id } })
        ).map((row) => row.sessionId),
      ).toEqual(credential === 'run' ? ['as1'] : []);
      const expiry = async () =>
        (
          await db.query.apps.findFirst({ where: { id } })
        )?.testExpiresAt?.getTime() ?? 0;
      expect(Math.abs((await expiry()) - Date.now() - 3_600_000)).toBeLessThan(
        60_000,
      );
      expect(
        (await call('SetTestAppLifetime', { id, ttlSeconds: 86_400 })).status,
      ).toBe(200);
      expect((await expiry()) - Date.now()).toBeGreaterThan(86_000_000);

      await db
        .update(schema.apps)
        .set({
          status: 'deployed',
          currentDeploymentId: 'd1',
          capabilities: {
            database: false,
            frontend: true,
            widgets: false,
            backend: true,
            cron: false,
            webhook: false,
            kv: false,
          },
        })
        .where(eq(schema.apps.id, id));
      expect(
        await call('CreateTestAppLink', { id, platform: 'ios' }),
      ).toMatchObject({
        status: 200,
        data: {
          path: expect.stringMatching(/^\/api\/app-preview\/.+\?platform=ios$/),
        },
      });

      const listed = (await call('ListApps', {})).data.resources as {
        id: string;
        view: { test: unknown };
      }[];
      expect(
        Object.fromEntries(listed.map((app) => [app.id, !!app.view.test])),
      ).toEqual({ 'app-tracker': false, 'app-ledger': false, [id]: true });
    },
  );

  it('answers with stable error codes', async () => {
    for (const [request, expected] of [
      [{ sourceId: 'nothing' }, { status: 404, code: 'NOT_FOUND' }],
      [{ sourceId: 'tracker', ttlSeconds: 5 }, { status: 400 }],
      [
        { sourceId: 'tracker', slug: 'ledger' },
        { status: 409, code: 'APP_SLUG_TAKEN' },
      ],
    ] as const)
      expect(failure(await call('CreateTestApp', request))).toMatchObject(
        expected,
      );
    expect(
      failure(
        await call('SetTestAppLifetime', { id: 'ledger', ttlSeconds: 3600 }),
      ),
    ).toMatchObject({ status: 409, code: 'CONFLICT' });
    // A link never opens the App people use.
    expect(
      failure(await call('CreateTestAppLink', { id: 'ledger' })),
    ).toMatchObject({ status: 409, code: 'CONFLICT' });
  });
});
