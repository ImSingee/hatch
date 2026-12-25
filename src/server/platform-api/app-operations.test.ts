/**
 * RunAppCronJob, ListAppCronRuns, DeleteAppSqlDatabase and
 * DeleteAppDataTableDatabase: open to every credential type, backed by the
 * Operations panel's domain functions.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseContents } from '~server/apps/database-contents';
import type { PublicApiContext } from './auth';

const fixture = vi.hoisted(() => ({
  credential: undefined as PublicApiContext | undefined,
  callBackend:
    vi.fn<
      (id: string, path: string) => Promise<{ status: number; body: string }>
    >(),
  dropSql: vi.fn<() => Promise<void>>(async () => {}),
  dropData: vi.fn<(id: string) => Promise<void>>(async () => {}),
  contents: vi.fn<(dbName: string) => Promise<DatabaseContents | null>>(),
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
vi.mock('~server/apps/runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~server/apps/runtime')>()),
  callAppBackend: fixture.callBackend,
}));
// The App databases live on a PostgreSQL server this test has none of.
vi.mock('~server/apps/database-contents', () => ({
  readDatabaseContents: fixture.contents,
}));
vi.mock('~server/apps/provision', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~server/apps/provision')>()),
  withAppDatabaseLifecycle: async (
    _id: string,
    run: (database: { drop: () => Promise<void> }) => Promise<unknown>,
  ) => run({ drop: fixture.dropSql }),
}));
vi.mock('~server/apps/data-table/provision', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('~server/apps/data-table/provision')
  >()),
  withAppDataCutoverLock: async (_id: string, run: () => Promise<unknown>) =>
    run(),
  dropAppDataDatabase: fixture.dropData,
}));
vi.stubEnv('SECRET', 'app-operations-test-secret-at-least-32-chars');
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

async function call(method: string, input: Record<string, unknown>) {
  const response = await handlePlatformApiRequest(
    new Request(
      `https://hatch.example.test/api/rpc/hatch.platform.v1.AppService/${method}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'connect-protocol-version': '1',
        },
        body: JSON.stringify(input),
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
const id = 'app-tracker';
const app = () => db.query.apps.findFirst({ where: { id } });
const capabilities = (on: { database?: boolean; dataTable?: boolean }) => ({
  database: false,
  frontend: false,
  widgets: false,
  backend: true,
  cron: true,
  webhook: false,
  storage: false,
  kv: false,
  dataTable: false,
  ...on,
});

beforeEach(async () => {
  vi.resetAllMocks();
  fixture.contents.mockResolvedValue({
    sizeBytes: 8_000_000,
    tables: [{ name: 'notes', sizeBytes: 16384 }],
  });
  fixture.credential = CREDENTIALS.session;
  await db.delete(schema.apps);
  await db.insert(schema.apps).values({
    id,
    slug: 'tracker',
    name: 'Tracker',
    status: 'deployed',
    currentDeploymentId: 'dep-1',
    capabilities: capabilities({}),
    dbName: 'app_tracker',
    dataDbName: 'hatch_data_tracker',
    dataSchemaHash: 'h1',
  });
  await db.insert(schema.deployments).values({
    id: 'dep-1',
    appId: id,
    status: 'deployed',
    manifestNormalized: {
      cron: [{ name: 'nightly', schedule: '0 3 * * *', path: '/nightly' }],
    },
  });
});
afterAll(async () => {
  await db.$client.close();
  vi.unstubAllEnvs();
});

it.each(Object.keys(CREDENTIALS))(
  'runs a job and deletes both databases with a %s',
  async (credential) => {
    fixture.credential = CREDENTIALS[credential];
    fixture.callBackend.mockResolvedValue({ status: 200, body: 'done' });
    const input = { id: 'tracker' };
    expect(
      (await call('RunAppCronJob', { ...input, job: 'nightly' })).data.run,
    ).toMatchObject({ job: 'nightly', trigger: 'manual', ok: true });
    expect((await call('ListAppCronRuns', input)).data.runs).toHaveLength(1);
    expect((await call('DeleteAppSqlDatabase', input)).data).toEqual({
      id,
      slug: 'tracker',
      database: 'app_tracker',
      contents: {
        sizeBytes: '8000000',
        tables: [{ name: 'notes', sizeBytes: '16384' }],
      },
    });
    expect(
      (await call('DeleteAppDataTableDatabase', input)).data,
    ).toMatchObject({ database: 'hatch_data_tracker' });
    expect(await app()).toMatchObject({
      status: 'deployed',
      dbName: null,
      dataDbName: null,
      dataSchemaHash: null,
    });
  },
);

it('says that a database is gone when it is queried after its deletion', async () => {
  await call('DeleteAppSqlDatabase', { id });
  expect(await call('QueryAppDb', { id, sql: 'select 1' })).toMatchObject({
    code: 'APP_DATABASE_NOT_PROVISIONED',
    data: { message: expect.stringContaining('no SQL database') },
  });
});

describe('RunAppCronJob', () => {
  it('answers a failed run with its reason, whether or not the App replied', async () => {
    fixture.callBackend.mockResolvedValueOnce({ status: 500, body: 'no disk' });
    const replied = await call('RunAppCronJob', { id, job: 'nightly' });
    expect(replied.status).toBe(200);
    // Connect's JSON leaves out `ok: false`.
    expect(replied.data.run).toMatchObject({ status: 500, detail: 'no disk' });
    expect(replied.data.run.ok).toBeUndefined();

    fixture.callBackend.mockRejectedValueOnce(new Error('backend exited (1)'));
    const silent = await call('RunAppCronJob', { id, job: 'nightly' });
    expect(silent.status).toBe(200);
    expect(silent.data.run).toMatchObject({ detail: 'backend exited (1)' });
    expect(silent.data.run.status).toBeUndefined();

    // Both are in the history, newest first, as answered.
    expect((await call('ListAppCronRuns', { id })).data.runs).toEqual([
      silent.data.run,
      replied.data.run,
    ]);
  });

  it('answers NOT_FOUND for an unknown job and an archived App', async () => {
    const unknown = await call('RunAppCronJob', { id, job: 'weekly' });
    expect(unknown).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    await db.update(schema.apps).set({ status: 'archived' });
    expect((await call('RunAppCronJob', { id, job: 'nightly' })).code).toBe(
      'NOT_FOUND',
    );
    expect(fixture.callBackend).not.toHaveBeenCalled();
  });
});

describe('ListAppCronRuns', () => {
  it('pages one App, newest first, without skipping or repeating a run', async () => {
    await db.insert(schema.apps).values({ id: 'other', slug: 'o', name: 'O' });
    // The same creation time: only the id tells them apart.
    const createdAt = new Date();
    const run = (runId: string, jobName: string, appId = id) => ({
      id: runId,
      appId,
      jobName,
      createdAt,
      trigger: 'scheduled' as const,
      ok: true,
      status: 200,
    });
    await db
      .insert(schema.appCronRuns)
      .values([
        run('r1', 'nightly'),
        run('r2', 'hourly'),
        run('r3', 'nightly'),
        run('r4', 'nightly'),
        run('r5', 'nightly', 'other'),
      ]);
    const page = async (input: object) => {
      const { data } = await call('ListAppCronRuns', { id, ...input });
      return [data.runs.map((r: { id: string }) => r.id), data.nextCursor];
    };
    expect(await page({ limit: 2 })).toEqual([['r4', 'r3'], 'r3']);
    expect(await page({ limit: 2, cursor: 'r3' })).toEqual([
      ['r2', 'r1'],
      undefined,
    ]);
    expect(await page({ limit: 2, job: 'nightly' })).toEqual([
      ['r4', 'r3'],
      'r3',
    ]);
    expect((await call('ListAppCronRuns', { id, limit: 201 })).status).toBe(
      400,
    );
  });
});

describe.each([
  {
    method: 'DeleteAppSqlDatabase',
    capability: { database: true },
    column: 'dbName' as const,
    drop: fixture.dropSql,
    missing: 'APP_DATABASE_NOT_PROVISIONED',
  },
  {
    method: 'DeleteAppDataTableDatabase',
    capability: { dataTable: true },
    column: 'dataDbName' as const,
    drop: fixture.dropData,
    missing: 'CONFLICT',
  },
])('$method', ({ method, capability, column, drop, missing }) => {
  it('refuses a database the live version uses', async () => {
    await db
      .update(schema.apps)
      .set({ capabilities: capabilities(capability) })
      .where(eq(schema.apps.id, id));
    expect(await call(method, { id })).toMatchObject({
      status: 409,
      code: 'CONFLICT',
      data: { message: expect.stringContaining('Disable capabilities.') },
    });
    expect(drop).not.toHaveBeenCalled();
  });

  it('keeps the record when the drop fails, and can be repeated', async () => {
    drop.mockRejectedValueOnce(new Error('server unreachable'));
    const failed = await call(method, { id });
    expect(failed.status).toBe(500);
    expect(JSON.stringify(failed.data)).not.toContain('unreachable');
    expect((await app())?.[column]).not.toBeNull();

    // The first attempt may have removed the database already.
    fixture.contents.mockResolvedValue(null);
    const repeated = await call(method, { id });
    expect(repeated.status).toBe(200);
    expect(repeated.data.contents).toBeUndefined();
    expect((await app())?.[column]).toBeNull();
    expect((await call(method, { id })).code).toBe(missing);
  });
});
