/** Runs of every App, build logs of versions and the Runner status over RPC. */
import { beforeEach, expect, it, vi } from 'vitest';
import type { PublicApiContext } from './auth';

const fixture = vi.hoisted(() => ({
  credential: undefined as PublicApiContext | undefined,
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
vi.stubEnv('SECRET', 'instance-reads-test-secret-at-least-32-characters');
vi.stubEnv('APP_URL', 'https://hatch.example.test');

const { db, schema } = await import('~/db');
const { handlePlatformApiRequest } = await import('./http');

const user = { id: 'u1', email: 'owner@example.test', name: 'Owner' };
/** Every credential type, each acting for `user`. */
const CREDENTIALS: Record<string, PublicApiContext> = {
  session: {
    run: null,
    session: { id: 's-current', expiresAt: new Date(Date.now() + 60_000) },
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

async function call(method: string, body: unknown = {}) {
  const response = await handlePlatformApiRequest(
    new Request(
      `https://hatch.example.test/api/rpc/hatch.platform.v1.${method}`,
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
/** The public code of a refused call. */
const refusal = (result: { data: any }) =>
  result.data.details?.[0]?.debug?.code ?? result.data.code;

beforeEach(async () => {
  fixture.credential = CREDENTIALS.session;
  await db.delete(schema.apps);
  await db.delete(schema.agentSessions);
  await db.insert(schema.apps).values([
    { id: 'app-a', slug: 'alpha', name: 'Alpha' },
    { id: 'app-b', slug: 'beta', name: 'Beta' },
  ]);
});

it.each(Object.keys(CREDENTIALS))(
  'pages the runs of every App newest first for a %s credential',
  async (type) => {
    fixture.credential = CREDENTIALS[type];
    await db.insert(schema.appTaskRuns).values(
      (
        [
          ['01run1', 'app-a', 'failed'],
          ['01run2', 'app-b', 'succeeded'],
          ['01run3', 'app-b', 'failed'],
          ['01run4', 'app-a', 'failed'],
        ] as const
      ).map(([id, appId, status]) => ({
        id,
        appId,
        status,
        taskName: 'sync',
        trigger: 'manual' as const,
      })),
    );
    const ids = (page: { data: any }) =>
      page.data.runs.map((entry: any) => `${entry.appSlug}:${entry.run.id}`);
    const all = await call('AppService/ListTaskRuns');
    expect(ids(all)).toEqual([
      'alpha:01run4',
      'beta:01run3',
      'beta:01run2',
      'alpha:01run1',
    ]);
    expect(all.data.nextCursor).toBeUndefined();
    expect(all.data.runs[0]).toMatchObject({
      appId: 'app-a',
      appName: 'Alpha',
      run: { task: 'sync', status: 'failed' },
    });
    const first = await call('AppService/ListTaskRuns', {
      status: 'failed',
      limit: 2,
    });
    expect(ids(first)).toEqual(['alpha:01run4', 'beta:01run3']);
    const second = await call('AppService/ListTaskRuns', {
      status: 'failed',
      limit: 2,
      cursor: first.data.nextCursor,
    });
    expect(ids(second)).toEqual(['alpha:01run1']);
    expect(second.data.nextCursor).toBeUndefined();
    expect(
      (await call('AppService/ListTaskRuns', { status: 'done' })).status,
    ).toBe(400);
  },
);

it.each(Object.keys(CREDENTIALS))(
  'reads the stored build log of a version without a deployment request for a %s credential',
  async (type) => {
    fixture.credential = CREDENTIALS[type];
    // No `app_builds` row, like every version 0.1.7 released.
    await db.insert(schema.deployments).values([
      {
        id: 'dep-1',
        appId: 'app-a',
        version: 1,
        status: 'failed',
        buildLog: 'line 1\nline 2',
        error: 'Type error',
      },
      { id: 'dep-2', appId: 'app-a', version: 2, status: 'deployed' },
    ]);
    const read = (id: string, deploymentId: string) =>
      call('AppService/GetAppReleaseBuildLog', { id, deploymentId });
    expect((await read('alpha', 'dep-1')).data).toEqual({
      deploymentId: 'dep-1',
      version: 1,
      status: 'failed',
      log: 'line 1\nline 2',
      error: 'Type error',
    });
    expect((await read('app-a', 'dep-2')).data).not.toHaveProperty('log');
    // A version is read through its own App only.
    expect(refusal(await read('app-b', 'dep-1'))).toBe('NOT_FOUND');
    expect(refusal(await read('app-a', 'dep-9'))).toBe('NOT_FOUND');
  },
);

it.each(Object.keys(CREDENTIALS))(
  'reports the Agent runs whose lease is broken to a %s credential',
  async (type) => {
    fixture.credential = CREDENTIALS[type];
    await db
      .insert(schema.agentSessions)
      .values({ id: 'as1', title: 'Fix the sync' });
    await db.insert(schema.agentRuns).values({
      id: 'r1',
      sessionId: 'as1',
      status: 'blocked',
      runnerId: 'runner-gone',
      leaseExpiresAt: new Date('2026-01-01'),
      providerId: 'fixture',
      modelId: 'fixture',
      input: { text: 'do not report the prompt' },
    });
    const { data } = await call('ServerService/GetAgentRunnerStatus');
    expect(data).toMatchObject({
      state: 'attention',
      blockedRuns: 1,
      staleLeases: 1,
      activeRuns: [
        {
          runId: 'r1',
          sessionId: 'as1',
          sessionTitle: 'Fix the sync',
          status: 'blocked',
          runnerId: 'runner-gone',
          lease: 'expired',
        },
      ],
    });
    expect(JSON.stringify(data)).not.toContain('do not report');
  },
);
