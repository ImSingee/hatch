/** The caller's own account and homepage over RPC, for every credential type. */
import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicApiContext } from './auth';

const fixture = vi.hoisted(() => {
  const dataDir = `${process.env.TMPDIR ?? '/tmp'}/hatch-account-rpc-${process.pid}-${Date.now()}`;
  process.env.HATCH_DATA_DIR = dataDir;
  return { dataDir, credential: undefined as PublicApiContext | undefined };
});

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
vi.mock('better-auth/tanstack-start', () => ({
  tanstackStartCookies: () => ({ id: 'test-cookie-transport' }),
}));
vi.stubEnv('SECRET', 'account-rpc-test-secret-at-least-32-characters');
vi.stubEnv('APP_URL', 'https://hatch.example.test');

const { db, schema } = await import('~/db');
const { handlePlatformApiRequest } = await import('./http');

const user = { id: 'u1', email: 'owner@example.test', name: 'Owner' };
const other = { id: 'u2', email: 'other@example.test', name: 'Other' };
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
/** A Run credential whose run no user prompted. */
const USERLESS_RUN = {
  run: { runId: 'r0', sessionId: 'as1', runnerId: 'rn1' },
} as PublicApiContext;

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

const NO_CAPABILITIES = {
  database: false,
  frontend: false,
  widgets: false,
  backend: false,
  cron: false,
  webhook: false,
  kv: false,
};
const sessionIds = async () =>
  (await db.query.session.findMany({ orderBy: { id: 'asc' } })).map(
    (row) => row.id,
  );

beforeEach(async () => {
  fixture.credential = CREDENTIALS.session;
  await rm(fixture.dataDir, { recursive: true, force: true });
  await db.delete(schema.dashboards);
  await db.delete(schema.apps);
  await db.delete(schema.agentSessions);
  await db.delete(schema.user);
  await db.insert(schema.user).values([user, other]);
  await db.insert(schema.agentSessions).values({ id: 'as1' });
  await db.insert(schema.agentRuns).values(
    [
      { id: 'r1', userId: user.id },
      { id: 'r0', userId: null, status: 'completed' as const },
    ].map((run) => ({
      ...run,
      sessionId: 'as1',
      providerId: 'fixture',
      modelId: 'fixture',
      input: { text: 'fixture' },
    })),
  );
  const session = (
    id: string,
    userId: string,
    day: number,
    expiresAt = new Date('2099-01-01'),
  ) => ({
    id,
    userId,
    token: `secret-token-of-${id}`,
    createdAt: new Date(Date.UTC(2026, 0, day)),
    updatedAt: new Date(Date.UTC(2026, 0, day)),
    expiresAt,
    userAgent: `Browser ${id}`,
  });
  await db
    .insert(schema.session)
    .values([
      session('s-old', user.id, 1),
      session('s-current', user.id, 2),
      session('s-new', user.id, 3),
      session('s-expired', user.id, 4, new Date('2026-01-05')),
      session('s-other', other.id, 5),
    ]);
  await db.insert(schema.apps).values([
    {
      id: 'app-notes',
      slug: 'notes',
      name: 'Notes',
      status: 'deployed',
      capabilities: { ...NO_CAPABILITIES, frontend: true },
    },
    {
      id: 'app-hook',
      slug: 'hook',
      name: 'Hook',
      status: 'deployed',
      capabilities: NO_CAPABILITIES,
    },
  ]);
  await db.insert(schema.deployments).values([
    {
      id: 'd-notes',
      appId: 'app-notes',
      status: 'deployed',
      compatibilityVersion: 2,
      manifestNormalized: {
        name: 'Notes',
        app: { url: '/app/notes', routes: [] },
      },
    },
    {
      id: 'd-hook',
      appId: 'app-hook',
      status: 'deployed',
      compatibilityVersion: 2,
      manifestNormalized: { name: 'Hook' },
    },
  ]);
  for (const [id, currentDeploymentId] of [
    ['app-notes', 'd-notes'],
    ['app-hook', 'd-hook'],
  ])
    await db
      .update(schema.apps)
      .set({ currentDeploymentId })
      .where(eq(schema.apps.id, id));
});

afterAll(() => rm(fixture.dataDir, { recursive: true, force: true }));

describe('AccountService', () => {
  const names = async () =>
    (await db.query.user.findMany({ orderBy: { id: 'asc' } })).map(
      (row) => row.name,
    );

  it.each(Object.keys(CREDENTIALS))(
    "reads and replaces the user's nickname with a %s credential",
    async (type) => {
      fixture.credential = CREDENTIALS[type];
      expect((await call('AccountService/GetName')).data).toEqual({
        name: 'Owner',
      });
      const set = await call('AccountService/SetName', { name: ' Ada  L. ' });
      expect(set.data).toEqual({ name: 'Ada  L.' });
      expect((await call('AccountService/GetName')).data).toEqual(set.data);
      expect(await names()).toEqual(['Ada  L.', 'Other']);
    },
  );

  it.each(['', '   ', '\u3000\n'])(
    'refuses the blank name %j',
    async (name) => {
      const result = await call('AccountService/SetName', { name });
      expect(result.status).toBe(400);
      expect(result.data.code).toBe('invalid_argument');
      expect(await names()).toEqual(['Owner', 'Other']);
    },
  );

  it.each(Object.keys(CREDENTIALS))(
    "sets, reads and clears the user's avatar with a %s credential",
    async (type) => {
      fixture.credential = CREDENTIALS[type];
      expect((await call('AccountService/GetAvatar')).data).toEqual({
        avatar: {},
      });
      // Noise does not compress, so this stays near the 4 MB limit and
      // proves the request limit leaves room for the message around it.
      const side = 1150;
      const image = await sharp(randomBytes(side * side * 3), {
        raw: { width: side, height: side, channels: 3 },
      })
        .png()
        .toBuffer();
      expect(image.byteLength).toBeGreaterThan(3.7 * 1024 * 1024);
      const set = await call('AccountService/SetAvatar', {
        image: image.toString('base64'),
      });
      expect(set.status).toBe(200);
      expect(set.data.avatar.path).toBe(
        `/api/users/${user.id}/avatar?v=${set.data.avatar.key}`,
      );
      expect((await call('AccountService/GetAvatar')).data).toEqual(set.data);
      expect((await call('AccountService/ClearAvatar')).data).toEqual({
        avatar: {},
      });
    },
  );

  it.each(Object.keys(CREDENTIALS))(
    "lists the user's active sessions without tokens to a %s credential",
    async (type) => {
      fixture.credential = CREDENTIALS[type];
      const { data } = await call('AccountService/ListLoginSessions');
      expect(
        data.sessions.map((session: { id: string; current?: boolean }) => [
          session.id,
          session.current ?? false,
        ]),
      ).toEqual([
        ['s-new', false],
        // Only a login session is a session of the user itself.
        ['s-current', type === 'session'],
        ['s-old', false],
      ]);
      expect(JSON.stringify(data)).not.toContain('secret-token');
    },
  );

  it('pages the sessions', async () => {
    const first = await call('AccountService/ListLoginSessions', { limit: 2 });
    expect(first.data.sessions).toHaveLength(2);
    const second = await call('AccountService/ListLoginSessions', {
      limit: 2,
      cursor: first.data.nextCursor,
    });
    expect(second.data.sessions.map((s: { id: string }) => s.id)).toEqual([
      's-old',
    ]);
    expect(second.data.nextCursor).toBeUndefined();
  });

  it('signs out only a session of the user, never the one that asks', async () => {
    const revoke = (sessionId: string) =>
      call('AccountService/RevokeLoginSession', { sessionId });
    expect(refusal(await revoke('s-current'))).toBe('LOGIN_SESSION_CURRENT');
    // Another user's session answers like one that does not exist.
    expect((await revoke('s-other')).data).toEqual(
      (await revoke('missing')).data,
    );
    expect(await sessionIds()).toContain('s-other');
    expect((await revoke('s-old')).data).toEqual({ revoked: true });
    expect((await revoke('s-old')).data).toEqual({});
    // A key and a Run are no session, so no session is protected from them.
    fixture.credential = CREDENTIALS.run;
    expect((await revoke('s-current')).data).toEqual({ revoked: true });
    expect(await sessionIds()).toEqual(['s-expired', 's-new', 's-other']);
  });

  it('refuses a Run no user prompted', async () => {
    fixture.credential = USERLESS_RUN;
    for (const [method, body] of [
      ['AccountService/GetName', {}],
      ['AccountService/SetName', { name: 'Run' }],
      ['AccountService/GetAvatar', {}],
      ['AccountService/ClearAvatar', {}],
      ['AccountService/ListLoginSessions', {}],
      ['AccountService/RevokeLoginSession', { sessionId: 's-new' }],
      ['PreferenceService/GetHomepage', {}],
      ['PreferenceService/SetHomepage', { target: { page: 'apps' } }],
    ] as const)
      expect(refusal(await call(method, body))).toBe('CONFLICT');
    expect(await sessionIds()).toHaveLength(5);
    expect(await names()).toEqual(['Owner', 'Other']);
  });
});

describe('the homepage RPCs', () => {
  const get = async () =>
    (await call('PreferenceService/GetHomepage')).data.homepage;
  const set = (target: unknown) =>
    call('PreferenceService/SetHomepage', { target });

  it.each(Object.keys(CREDENTIALS))(
    'read and replace the choice of the user with a %s credential',
    async (type) => {
      fixture.credential = CREDENTIALS[type];
      const initial = await call('PreferenceService/GetHomepage');
      expect(initial.data).toEqual({
        homepage: {
          target: { page: 'dashboard' },
          available: true,
          path: '/dashboard',
        },
        // The App without a page cannot be a homepage.
        apps: [{ id: 'app-notes', name: 'Notes' }],
      });
      // A slug is stored as the App's id, which a rename does not change.
      const saved = await set({ app: { appId: 'notes', entryHash: '#/in' } });
      expect(saved.data.homepage).toEqual({
        target: { app: { appId: 'app-notes', entryHash: '/in' } },
        available: true,
        path: '/app/notes#/in',
      });
      expect(await get()).toEqual(saved.data.homepage);
      // The choice is replaced as a whole: no entry is left over.
      await set({ app: { appId: 'app-notes' } });
      expect((await get()).target).toEqual({ app: { appId: 'app-notes' } });
      fixture.credential = {
        run: null,
        status: { ...CREDENTIALS['api-key'].status!, user: other },
      } as PublicApiContext;
      expect((await get()).target).toEqual({ page: 'dashboard' });
    },
  );

  it('refuse a target that is not there and keep the saved one', async () => {
    await set({ page: 'agent' });
    expect(refusal(await set({ app: { appId: 'nope' } }))).toBe('NOT_FOUND');
    expect(refusal(await set({ app: { appId: 'hook' } }))).toBe(
      'HOMEPAGE_UNAVAILABLE',
    );
    expect(refusal(await set({ dashboardId: 'nope' }))).toBe(
      'HOMEPAGE_UNAVAILABLE',
    );
    for (const target of [undefined, {}, { page: 'nope' }])
      expect((await set(target)).status).toBe(400);
    // The proto counts code points; the store would cut this one short.
    expect(
      refusal(
        await set({ app: { appId: 'notes', entryHash: '😀'.repeat(512) } }),
      ),
    ).toBe('BAD_REQUEST');
    expect((await get()).target).toEqual({ page: 'agent' });
  });
});
