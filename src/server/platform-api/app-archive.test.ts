/**
 * ArchiveApp, UnarchiveApp and DeleteApp: open to every credential type,
 * backed by the manage page's domain functions.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicApiContext } from './auth';

const fixture = vi.hoisted(() => ({
  credential: undefined as PublicApiContext | undefined,
  dropData: vi.fn<(id: string) => Promise<void>>(async () => {}),
  killApp: vi.fn<(id: string) => void>(),
  reloadScheduler: vi.fn<() => Promise<void>>(async () => {}),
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
// The App databases live on a PostgreSQL server this test has none of.
vi.mock('~server/apps/provision', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~server/apps/provision')>()),
  dropAppDatabase: async () => {},
}));
vi.mock('~server/apps/data-table/provision', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('~server/apps/data-table/provision')
  >()),
  withAppDataCutoverLock: async (_id: string, run: () => Promise<unknown>) =>
    run(),
  dropAppDataDatabase: fixture.dropData,
}));
vi.mock('~server/apps/runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~server/apps/runtime')>()),
  killApp: fixture.killApp,
}));
vi.mock('~server/apps/scheduler', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~server/apps/scheduler')>()),
  reloadScheduler: fixture.reloadScheduler,
}));
vi.stubEnv('SECRET', 'app-archive-test-secret-at-least-32-characters');
vi.stubEnv('APP_URL', 'https://hatch.example.test');
// Deleting removes the App's directories: never the real workspace.
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'hatch-app-archive-'));
vi.stubEnv('HATCH_DATA_DIR', dataDir);

const { db, schema } = await import('~/db');
const { appStorageDir, BUILD_WORK_DIR } = await import('~agent/paths');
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

async function call(method: string, id: string) {
  const response = await handlePlatformApiRequest(
    new Request(
      `https://hatch.example.test/api/rpc/hatch.platform.v1.AppService/${method}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'connect-protocol-version': '1',
        },
        body: JSON.stringify({ id }),
      },
    ),
  );
  const data = await response.json();
  return {
    status: response.status,
    data,
    code: (data.details as { debug?: { code?: string } }[] | undefined)?.[0]
      ?.debug?.code,
  };
}
const statusOf = async (id: string) =>
  (await db.query.apps.findFirst({ where: { id } }))?.status;

beforeEach(async () => {
  vi.clearAllMocks();
  fixture.dropData.mockResolvedValue();
  fixture.credential = CREDENTIALS.session;
  await db.delete(schema.notifications);
  await db.delete(schema.apps);
  await db.insert(schema.apps).values([
    {
      id: 'app-tracker',
      slug: 'tracker',
      name: 'Tracker',
      status: 'deployed',
      currentDeploymentId: 'dep-1',
    },
    { id: 'app-draft', slug: 'draft', name: 'Draft', status: 'failed' },
  ]);
});
afterAll(async () => {
  await db.$client.close();
  vi.unstubAllEnvs();
  rmSync(dataDir, { recursive: true, force: true });
});

describe.each(Object.keys(CREDENTIALS))('with a %s', (credential) => {
  beforeEach(() => {
    fixture.credential = CREDENTIALS[credential];
  });

  it('archives an App by slug, brings it back by id, and deletes it', async () => {
    expect(await call('ArchiveApp', 'tracker')).toMatchObject({
      status: 200,
      data: {
        id: 'app-tracker',
        slug: 'tracker',
        status: 'archived',
        changed: true,
      },
    });
    expect(await statusOf('app-tracker')).toBe('archived');
    expect(fixture.killApp).toHaveBeenCalledWith('app-tracker');

    expect((await call('UnarchiveApp', 'app-tracker')).data).toMatchObject({
      status: 'deployed',
      changed: true,
    });
    expect(await statusOf('app-tracker')).toBe('deployed');

    expect(await call('DeleteApp', 'tracker')).toMatchObject({
      status: 200,
      data: { id: 'app-tracker', slug: 'tracker', name: 'Tracker' },
    });
    expect(await statusOf('app-tracker')).toBeUndefined();
  });
});

describe('ArchiveApp and UnarchiveApp', () => {
  it('change nothing when the App already is in that state', async () => {
    // `failed` would otherwise be rewritten to `draft`.
    const { data } = await call('UnarchiveApp', 'draft');
    expect(data).toEqual({ id: 'app-draft', slug: 'draft', status: 'failed' });
    expect(await statusOf('app-draft')).toBe('failed');

    await call('ArchiveApp', 'draft');
    expect((await call('ArchiveApp', 'draft')).data).toEqual({
      id: 'app-draft',
      slug: 'draft',
      status: 'archived',
    });
    expect((await call('UnarchiveApp', 'draft')).data).toMatchObject({
      status: 'draft',
      changed: true,
    });
  });
});

describe('DeleteApp', () => {
  it("removes the App's rows and files, keeps other Apps and sent notifications", async () => {
    await db
      .insert(schema.appKv)
      .values({ appId: 'app-tracker', key: 'k', value: 'v' });
    await db.insert(schema.notifications).values({
      sourceType: 'app',
      appId: 'app-tracker',
      sourceName: 'Tracker',
      kind: 'reminder',
      kindName: 'Reminder',
      title: 'Water plants',
      occurredAt: new Date(),
    });
    for (const id of ['app-tracker', 'app-draft'])
      mkdirSync(appStorageDir(id), { recursive: true });
    const leftover = path.join(BUILD_WORK_DIR, 'app-tracker', 'interrupted');
    mkdirSync(leftover, { recursive: true });
    expect(appStorageDir('app-tracker').startsWith(dataDir)).toBe(true);

    expect((await call('DeleteApp', 'app-tracker')).status).toBe(200);

    expect(await db.query.appKv.findMany()).toEqual([]);
    expect(await db.query.notifications.findMany()).toMatchObject([
      { appId: null, sourceName: 'Tracker', title: 'Water plants' },
    ]);
    expect(existsSync(appStorageDir('app-tracker'))).toBe(false);
    expect(existsSync(path.dirname(leftover))).toBe(false);
    expect(existsSync(appStorageDir('app-draft'))).toBe(true);
    expect(await statusOf('app-draft')).toBe('failed');
    expect(await call('DeleteApp', 'app-tracker')).toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
  });

  it('leaves the App archived when its data cannot be dropped, and can be repeated', async () => {
    await db
      .update(schema.apps)
      .set({ dataSchemaHash: 'h1' })
      .where(eq(schema.apps.id, 'app-tracker'));
    fixture.dropData.mockRejectedValueOnce(new Error('server unreachable'));

    const failed = await call('DeleteApp', 'tracker');
    expect(failed.status).toBe(500);
    expect(JSON.stringify(failed.data)).not.toContain('unreachable');
    expect(await statusOf('app-tracker')).toBe('archived');

    expect((await call('DeleteApp', 'tracker')).status).toBe(200);
    expect(await statusOf('app-tracker')).toBeUndefined();
  });

  it('requires a credential', async () => {
    fixture.credential = undefined;
    expect((await call('DeleteApp', 'tracker')).status).toBe(401);
    expect(await statusOf('app-tracker')).toBe('deployed');
  });
});
