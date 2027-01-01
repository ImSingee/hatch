/** Real Better Auth and migrated PGlite protect native transport/auth contracts. */
import { createClient, ConnectError, Code } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-web';
import { errorFromJson } from '@connectrpc/connect/protocol-connect';
import { fromJson, toJson } from '@bufbuild/protobuf';
import { ValueSchema } from '@bufbuild/protobuf/wkt';
import { AgentService } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/agent_pb';
import {
  AppService,
  file_hatch_platform_v1_app,
} from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/app_pb';
import { AuthService } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/auth_pb';
import { WorkspaceService } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/workspace_pb';
import { PublicErrorSchema } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/error_pb';
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { execFile } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import { runInNewContext } from 'node:vm';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { eq } from 'drizzle-orm';
import { LATEST_APP_COMPATIBILITY_VERSION } from '~/app-compatibility';
import {
  FIRST_PAINT_STORAGE_KEY,
  THEME_STORAGE_KEY,
} from '~/ui/theme/theme-cache';
import { cliClient } from '../../../packages/hatch-cli/src/client';

const fixture = vi.hoisted(() => ({
  database: undefined as
    | Awaited<ReturnType<typeof import('~/db/test-db').createTestDb>>
    | undefined,
}));

vi.mock('~/db', async () => {
  const { createTestDb } = await import('~/db/test-db');
  fixture.database = await createTestDb();
  return fixture.database;
});
vi.mock('better-auth/tanstack-start', () => ({
  tanstackStartCookies: () => ({ id: 'test-cookie-transport' }),
}));
vi.mock('~server/tailscale-manager', () => ({
  getTailscaleManager: () => ({
    trustedOrigin: () => 'https://hatch.example.ts.net',
  }),
}));
vi.stubEnv('SECRET', 'mobile-contract-test-secret-at-least-32-characters');
vi.stubEnv('APP_URL', 'https://hatch.example.test');

await import('~/db');
const { db, schema } = fixture.database!;
const { auth } = await import('~auth/server');
const { handlePlatformApiRequest } = await import('./http');
const { createHandoff, handleHandoffRequest, handleHandoffCompletion } =
  await import('../handoffs');
const { authenticateSessionRequest } = await import('../session-http-auth');
const { createTheme, getTheme, updateTheme } =
  await import('../theme-settings');
const origin = 'https://hatch.example.test';
let cookie = '';
/** The user behind `cookie` and `token`. */
let sessionUserId = '';
let token = '';
let sessionId = '';

function cookies(response: Response) {
  return response.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');
}
async function authCall(
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return auth.handler(
    new Request(`${origin}/api/auth/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { origin, 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}
function call(
  method: string,
  options: {
    body?: unknown;
    headers?: Record<string, string>;
    method?: string;
    origin?: string;
    cookieOnly?: boolean;
  } = {},
) {
  const verb = options.method ?? 'POST';
  return handlePlatformApiRequest(
    new Request(
      `${options.origin ?? origin}/api/rpc/hatch.platform.v1.${method}`,
      {
        method: verb,
        headers: {
          ...(options.cookieOnly ? {} : { authorization: `Bearer ${token}` }),
          'content-type': 'application/json',
          'connect-protocol-version': '1',
          ...options.headers,
        },
        body: verb === 'GET' ? undefined : JSON.stringify(options.body ?? {}),
      },
    ),
  );
}
function client(useBinaryFormat: boolean) {
  const transport = createConnectTransport({
    baseUrl: `${origin}/api/rpc`,
    useBinaryFormat,
    interceptors: [
      (next) => (request) => {
        request.header.set('authorization', `Bearer ${token}`);
        return next(request);
      },
    ],
    fetch: (input, init) => handlePlatformApiRequest(new Request(input, init)),
  });
  return {
    agent: createClient(AgentService, transport),
    apps: createClient(AppService, transport),
    auth: createClient(AuthService, transport),
    workspace: createClient(WorkspaceService, transport),
    cli: cliClient(transport),
  };
}
async function handoff() {
  const response = await call('AuthService/CreateHandoff', { body: {} });
  expect(response.status).toBe(200);
  return (await response.json()) as {
    ticket: string;
    url: string;
    completionUrl: string;
    expiresAt: string;
  };
}
/** The headers an Android WebView sends with its native form POST. */
const androidNavigation = {
  origin: 'null',
  'sec-fetch-site': 'none',
  'sec-fetch-mode': 'navigate',
  'sec-fetch-dest': 'document',
};
function consume(
  ticket: string,
  options: {
    headers?: Record<string, string>;
    extra?: string;
    origin?: string;
    method?: string;
  } = {},
) {
  return handleHandoffRequest(
    new Request(`${options.origin ?? origin}/api/auth/handoffs/consume`, {
      method: options.method ?? 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        ...options.headers,
      },
      body:
        options.method === 'GET'
          ? undefined
          : `ticket=${encodeURIComponent(ticket)}${options.extra ?? ''}`,
    }),
  );
}

beforeAll(async () => {
  const response = await authCall('sign-up/email', {
    name: 'Mobile test',
    email: `${randomUUID()}@mobile.test`,
    password: 'Mobile-test-password-93',
  });
  if (response.status !== 200) throw new Error('Test sign-up failed');
  cookie = cookies(response);
  token = ((await response.json()) as { token: string }).token;
  const session = await auth.api.getSession({
    headers: new Headers({ authorization: `Bearer ${token}` }),
  });
  sessionId = session!.session.id;
  sessionUserId = session!.user.id;
});
beforeEach(async () => {
  await db.delete(schema.agentSessions);
  await db.delete(schema.apps);
  await db.delete(schema.agentProviders);
  await db.delete(schema.verification);
  await db.delete(schema.dashboards);
  await db.insert(schema.dashboards).values({
    id: 'dashboard-one',
    name: 'Handoff dashboard',
  });
  await db.insert(schema.apps).values({
    id: 'app-one',
    slug: 'example-app',
    name: 'Example app',
    status: 'deployed',
    currentDeploymentId: 'deployment-one',
    webhookSecret: 'never-return-webhook-secret',
    signingSecret: 'never-return-signing-secret',
    repoPath: '/private/repo',
    capabilities: {
      frontend: true,
      backend: false,
      database: false,
      widgets: false,
      cron: false,
      webhook: false,
      kv: false,
    },
  });
  await db.insert(schema.deployments).values({
    id: 'deployment-one',
    appId: 'app-one',
    status: 'deployed',
    compatibilityVersion: LATEST_APP_COMPATIBILITY_VERSION,
  });
});
afterAll(async () => {
  await db.$client.close();
  vi.unstubAllEnvs();
});

describe('interactive Platform API contracts and authority', () => {
  it.each([false, true])(
    'inspects historical App manifests through API and CLI binary=%s without rewriting artifacts',
    async (useBinaryFormat) => {
      const manifest = {
        id: 'app-one',
        name: 'Historical App',
        description: '',
        capabilities: {
          frontend: true,
          widgets: false,
          backend: false,
          database: false,
          cron: false,
          webhook: false,
          kv: true,
        },
        backendMode: 'serverless',
        app: { url: '/api/apps/app-one/app/' },
        widgets: [],
        cron: [],
      };
      await db
        .update(schema.deployments)
        .set({ manifestNormalized: manifest, compatibilityVersion: 1 })
        .where(eq(schema.deployments.id, 'deployment-one'));
      const api = client(useBinaryFormat);
      const detail = await api.apps.getApp({ id: 'app-one' });
      const expected = {
        compatibility: { version: 1, isSupported: true },
        manifest: {
          ...manifest,
          app: { url: '/app/example-app' },
          capabilities: {
            ...manifest.capabilities,
            storage: false,
            dataTable: false,
          },
        },
      };
      expect(toJson(ValueSchema, detail.resource!.view!)).toMatchObject(
        expected,
      );
      expect(await api.cli.apps.get({ id: 'app-one' })).toMatchObject(expected);
      const stored = await db.query.deployments.findFirst({
        where: { id: 'deployment-one' },
      });
      expect(stored!.manifestNormalized).toEqual(manifest);
    },
  );

  it.each([false, true])(
    'preserves data/inspection JSON through Connect binary=%s with native session authority',
    async (useBinaryFormat) => {
      await db
        .update(schema.apps)
        .set({
          capabilities: {
            frontend: true,
            widgets: false,
            backend: false,
            database: false,
            storage: false,
            cron: false,
            webhook: false,
            dataTable: false,
            kv: true,
          },
        })
        .where(eq(schema.apps.id, 'app-one'));
      const api = client(useBinaryFormat).apps;
      const request = (
        input: Parameters<typeof fromJson<typeof ValueSchema>>[1],
      ) => ({ id: 'app-one', input: fromJson(ValueSchema, input) });
      const first = await api.queryAppKv(
        request({
          action: 'set',
          key: 'entry',
          value: '😀'.repeat(16384),
          secret: true,
        }),
      );
      expect(toJson(ValueSchema, first.result!)).toMatchObject({
        action: 'set',
        record: { value: null, secret: true },
      });
      await api.queryAppKv(request({ action: 'set', key: 'entry', value: '' }));
      const empty = await api.queryAppKv(
        request({ action: 'get', key: 'entry', revealSecrets: true }),
      );
      expect(toJson(ValueSchema, empty.result!)).toMatchObject({
        record: { value: '', secret: true },
      });
      const cleared = await api.queryAppKv(
        request({
          action: 'set',
          key: 'entry',
          value: ' \n😀\n',
          secret: false,
        }),
      );
      expect(toJson(ValueSchema, cleared.result!)).toMatchObject({
        record: { value: ' \n😀\n', secret: false },
      });
      const detail = await api.getApp({ id: 'app-one' });
      expect(toJson(ValueSchema, detail.resource!.view!)).toMatchObject({
        id: 'app-one',
        currentVersion: 1,
        ops: { kv: { enabled: true, entryCount: 1 } },
      });
      expect(await api.associateAppSession({ id: 'app-one' })).toMatchObject({
        appId: 'app-one',
        association: 'not-applicable',
      });
      expect(
        await db.query.agentSessionApps.findMany({
          where: { appId: 'app-one' },
        }),
      ).toHaveLength(0);
      const sql = await api
        .queryAppDb({ id: 'app-one', sql: 'select private_fixture_value' })
        .catch((error) => error as ConnectError);
      expect(sql).toBeInstanceOf(ConnectError);
      expect(String(sql)).not.toContain('private_fixture_value');
      // What is wrong with a key or value, never the value.
      const long = await api
        .queryAppKv(
          request({
            action: 'set',
            key: 'entry',
            value: 'private_fixture_value'.repeat(4_000),
          }),
        )
        .catch((error) => error as ConnectError);
      expect(long).toMatchObject({
        rawMessage: 'KV value too large (max 65536 bytes).',
      });
      await expect(
        api.queryAppKv(request({ action: 'set', key: ' ', value: 'x' })),
      ).rejects.toMatchObject({ rawMessage: 'KV key is required.' });
      // A structured operation says what is wrong; SQL's own text stays out.
      for (const [input, message] of [
        [{ action: 'inspect' }, 'Data Table is not available.'],
        [{ action: 'raw_sql', sql: 'select 1' }, 'Resource not found.'],
      ] as const)
        await expect(
          api.queryAppDataTable(request(input)),
        ).rejects.toMatchObject({
          code: Code.NotFound,
          rawMessage: message,
        });
      const spoofed = await call('AppService/AssociateAppSession', {
        body: { id: 'app-one', sessionId: 'spoofed-session' },
      });
      expect(spoofed.status).toBe(400);
      await expect(
        api.queryAppDataTable(
          request({
            action: 'mutate',
            operations: [
              {
                type: 'increment',
                table: 'records',
                id: 'row',
                field: 'value',
                amount: false,
              },
            ],
          }),
        ),
      ).rejects.toMatchObject({ code: Code.InvalidArgument });
    },
  );
  it('keeps API-key and live Run authority out of user-session resources', async () => {
    const keyResponse = await authCall(
      'api-key/create',
      { name: 'Interactive boundary test' },
      { cookie },
    );
    expect(keyResponse.status).toBe(200);
    const key = ((await keyResponse.json()) as { key: string }).key;
    const runSession = randomUUID();
    const runId = randomUUID();
    const runnerId = 'interactive-test-runner';
    await db.insert(schema.agentSessions).values({ id: runSession });
    await db.insert(schema.agentRuns).values({
      id: runId,
      sessionId: runSession,
      runnerId,
      providerId: 'fixture',
      modelId: 'fixture',
      input: { text: 'fixture' },
      leaseExpiresAt: new Date(Date.now() + 90_000),
    });
    const now = Math.floor(Date.now() / 1000);
    const jwt = await auth.api.signJWT({
      body: {
        payload: {
          sub: runId,
          sid: runSession,
          rnr: runnerId,
          iat: now,
          exp: now + 90,
          jti: randomUUID(),
        },
      },
    });
    for (const headers of [
      { 'x-api-key': key, cookie },
      { authorization: `Bearer ${jwt.token}`, cookie },
    ] as Record<string, string>[]) {
      // Existing resource access remains unchanged for both real credential types.
      expect((await call('AppService/ListApps', { headers })).status).toBe(200);
      for (const [path, body] of [
        ['AgentService/GetModelCatalog', {}],
        ['AgentService/GetSession', { id: runSession }],
        ['AgentService/CreateSession', {}],
        ['AuthService/CreateHandoff', {}],
        ['WorkspaceService/GetWorkspace', {}],
        [
          'WorkspaceService/SetDashboardAutoRefresh',
          { id: 'default', seconds: 5 },
        ],
      ] as const) {
        const response = await call(path, { headers, body });
        expect(response.status).toBe(403);
        const error = errorFromJson(
          await response.json(),
          undefined,
          new ConnectError('Invalid error'),
        );
        expect(error.code).toBe(Code.PermissionDenied);
        expect(error.findDetails(PublicErrorSchema)).toMatchObject([
          { code: 'SESSION_REQUIRED' },
        ]);
      }
    }
    const browser = await call('AgentService/ListSessions', {
      cookieOnly: true,
      headers: { cookie, origin, 'sec-fetch-site': 'same-origin' },
    });
    expect(browser.status).toBe(200);
    expect(
      (
        await call('AgentService/GetModelCatalog', {
          headers: { cookie, authorization: 'Bearer invalid' },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await call('AgentService/GetModelCatalog', {
          headers: { 'sec-fetch-site': 'cross-site' },
        })
      ).status,
    ).toBe(403);
  });

  it('pages chats with their activity and renames and deletes them with every credential type', async () => {
    const keyResponse = await authCall(
      'api-key/create',
      { name: 'Chat list test' },
      { cookie },
    );
    const key = ((await keyResponse.json()) as { key: string }).key;
    const runnerId = 'chat-list-test-runner';
    const at = (minute: number) =>
      new Date(`2026-12-01T10:${String(minute).padStart(2, '0')}:00.000Z`);
    // Newest first: working, needs input, answered, failed, idle, then two
    // chats with the same time that sort by id.
    const chats = [
      { id: 'chat-g', minute: 50 },
      { id: 'chat-f', minute: 40 },
      { id: 'chat-e', minute: 35 },
      { id: 'chat-d', minute: 30 },
      { id: 'chat-c', minute: 20 },
      { id: 'chat-b', minute: 10 },
      { id: 'chat-a', minute: 10 },
    ];
    for (const chat of chats)
      await db.insert(schema.agentSessions).values({
        id: chat.id,
        title: `Title ${chat.id}`,
        updatedAt: at(chat.minute),
      });
    const run = (
      sessionId: string,
      status: 'running' | 'blocked' | 'failed' | 'completed',
      extra: Partial<typeof schema.agentRuns.$inferInsert> = {},
      createdAt = at(0),
    ) =>
      db.insert(schema.agentRuns).values({
        id: randomUUID(),
        sessionId,
        runnerId,
        status,
        providerId: 'fixture',
        modelId: 'fixture',
        input: { text: 'fixture' },
        createdAt,
        leaseExpiresAt: new Date(Date.now() + 90_000),
        ...extra,
      });
    const ask = { askId: 'ask-1', questions: [] };
    await run('chat-g', 'failed', {}, at(1));
    await run('chat-g', 'running', {}, at(2));
    await run('chat-f', 'blocked', { pendingAsk: ask });
    await run('chat-e', 'blocked', {
      pendingAsk: ask,
      pendingAnswer: { askId: 'ask-1', answers: [] },
    });
    await run('chat-d', 'completed', {}, at(1));
    await run('chat-d', 'failed', {}, at(2));
    await run('chat-c', 'failed', {}, at(1));
    await run('chat-c', 'completed', {}, at(2));

    const list = async (
      headers: Record<string, string>,
      body: Record<string, unknown> = {},
    ) => {
      const response = await call('AgentService/ListSessions', {
        headers,
        body,
      });
      return {
        status: response.status,
        body: (await response.json()) as {
          sessions?: { id: string; activity: string }[];
          nextCursor?: string;
        },
      };
    };
    // Without a limit every chat comes back at once, as shipped clients ask.
    const all = await list({});
    expect(all.status).toBe(200);
    expect(all.body.nextCursor).toBeUndefined();
    expect(
      all.body.sessions!.map((session) => [session.id, session.activity]),
    ).toEqual([
      ['chat-g', 'working'],
      ['chat-f', 'needs_input'],
      ['chat-e', 'working'],
      ['chat-d', 'failed'],
      ['chat-c', 'idle'],
      ['chat-b', 'idle'],
      ['chat-a', 'idle'],
    ]);
    // Pages walk the same order with an API key; a chat that gets activity
    // meanwhile moves to the top and does not shift the later pages.
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const result = await list(
        { 'x-api-key': key },
        { limit: 3, ...(cursor ? { cursor } : {}) },
      );
      expect(result.status).toBe(200);
      seen.push(...result.body.sessions!.map((session) => session.id));
      if (page === 0)
        await db
          .update(schema.agentSessions)
          .set({ updatedAt: at(59) })
          .where(eq(schema.agentSessions.id, 'chat-b'));
      cursor = result.body.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toEqual([
      'chat-g',
      'chat-f',
      'chat-e',
      'chat-d',
      'chat-c',
      'chat-a',
    ]);
    expect((await list({}, { limit: 101 })).status).toBe(400);
    expect((await list({}, { cursor: 'not-a-cursor' })).status).toBe(400);
    const cursorOf = (updatedAt: string, id = 'chat-c') =>
      Buffer.from(JSON.stringify({ updatedAt, id })).toString('base64url');
    // Impossible times and ids the database cannot compare are the caller's
    // error, not the server's.
    for (const impossible of [
      cursorOf('2026-13-01T00:00:00.000000'),
      cursorOf('2026-02-30T00:00:00.000000'),
      cursorOf('2026-12-01T24:00:00.000000'),
      cursorOf('0000-01-01T00:00:00.000000'),
      cursorOf('2026-12-01T10:20:00.000000', 'chat\u0000c'),
    ])
      expect((await list({}, { cursor: impossible })).status).toBe(400);
    // All six fractional digits count: one microsecond after chat-c's time
    // still includes chat-c.
    expect(
      (
        await list({}, { cursor: cursorOf('2026-12-01T10:20:00.000001') })
      ).body.sessions!.map((session) => session.id),
    ).toEqual(['chat-c', 'chat-a']);

    // A Run lists, renames and deletes other chats, but not its own.
    const runId = randomUUID();
    await db.insert(schema.agentSessions).values({ id: 'chat-run' });
    await run('chat-run', 'running', { id: runId });
    const now = Math.floor(Date.now() / 1000);
    const jwt = await auth.api.signJWT({
      body: {
        payload: {
          sub: runId,
          sid: 'chat-run',
          rnr: runnerId,
          iat: now,
          exp: now + 90,
          jti: randomUUID(),
        },
      },
    });
    const runHeaders = { authorization: `Bearer ${jwt.token}` };
    expect((await list(runHeaders, { limit: 1 })).body.sessions).toHaveLength(
      1,
    );
    const rename = (headers: Record<string, string>, body: unknown) =>
      call('AgentService/RenameSession', { headers, body });
    expect(
      (await rename(runHeaders, { id: 'chat-c', title: '  Packing list ' }))
        .status,
    ).toBe(200);
    expect(
      await db.query.agentSessions.findFirst({
        where: { id: 'chat-c' },
        columns: { title: true },
      }),
    ).toEqual({ title: 'Packing list' });
    expect((await rename({}, { id: 'chat-c', title: '   ' })).status).toBe(400);
    // Whitespace the proto pattern lets through is still blank once trimmed.
    expect((await rename({}, { id: 'chat-c', title: ' ' })).status).toBe(400);
    expect(
      await db.query.agentSessions.findFirst({
        where: { id: 'chat-c' },
        columns: { title: true },
      }),
    ).toEqual({ title: 'Packing list' });
    expect((await rename({}, { id: 'missing', title: 'T' })).status).toBe(404);
    const remove = (headers: Record<string, string>, id: string) =>
      call('AgentService/DeleteSession', { headers, body: { id } });
    const own = await remove(runHeaders, 'chat-run');
    expect(own.status).toBe(409);
    expect(
      await db.query.agentSessions.findFirst({ where: { id: 'chat-run' } }),
    ).toBeDefined();
    expect((await remove({ 'x-api-key': key }, 'chat-a')).status).toBe(200);
    expect((await remove(runHeaders, 'chat-b')).status).toBe(200);
    expect(
      (
        await db.query.agentSessions.findMany({
          where: { id: { in: ['chat-a', 'chat-b'] } },
        })
      ).length,
    ).toBe(0);
    expect((await remove({}, 'chat-a')).status).toBe(404);
    // An id that cannot name stored files is still just a missing chat.
    expect((await remove({}, '..')).status).toBe(404);

    // A signed-in browser at the trusted Tailscale origin may list, rename
    // and delete; a foreign origin may not, even with an API key.
    const tailscale = {
      cookie,
      origin: 'https://hatch.example.ts.net',
      'sec-fetch-site': 'same-origin',
    };
    const browser = (method: string, body: unknown) =>
      call(`AgentService/${method}`, {
        cookieOnly: true,
        headers: tailscale,
        body,
      });
    expect((await browser('ListSessions', {})).status).toBe(200);
    expect(
      (await browser('RenameSession', { id: 'chat-c', title: 'Via tailnet' }))
        .status,
    ).toBe(200);
    expect((await browser('DeleteSession', { id: 'chat-c' })).status).toBe(200);
    for (const method of ['ListSessions', 'RenameSession', 'DeleteSession'])
      expect(
        (
          await call(`AgentService/${method}`, {
            headers: { 'x-api-key': key, origin: 'https://evil.example' },
            body: { id: 'chat-g', title: 'T' },
          })
        ).status,
      ).toBe(403);
  });

  it('lists the chats of an App named by id or current slug', async () => {
    await db
      .insert(schema.agentSessions)
      .values([{ id: 'chat-app' }, { id: 'chat-elsewhere' }]);
    await db
      .insert(schema.agentSessionApps)
      .values({ sessionId: 'chat-app', appId: 'app-one' });
    // The slug the App had before a rename reaches it only by address.
    await db
      .insert(schema.appSlugHistory)
      .values({ slug: 'example-app-before', appId: 'app-one' });
    const list = (appId: string) =>
      call('AgentService/ListSessions', { body: { appId } });
    for (const appId of ['app-one', 'example-app']) {
      const response = await list(appId);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        sessions: [expect.objectContaining({ id: 'chat-app' })],
      });
    }
    // Like every RPC that names an App, an old slug or an unknown App is not
    // found rather than an empty list.
    for (const appId of ['example-app-before', 'missing-app']) {
      const response = await list(appId);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: 'not_found' });
    }
  });

  it('reads and writes personal preferences with every credential type', async () => {
    const owner = await auth.api.getSession({
      headers: new Headers({ authorization: `Bearer ${token}` }),
    });
    const userId = owner!.user.id;
    await db
      .delete(schema.userPreferences)
      .where(eq(schema.userPreferences.userId, userId));
    const keyResponse = await authCall(
      'api-key/create',
      { name: 'Preference test' },
      { cookie },
    );
    const key = ((await keyResponse.json()) as { key: string }).key;
    const runnerId = 'preference-test-runner';
    const runJwt = async (runUserId: string | null) => {
      const runId = randomUUID();
      const runSession = randomUUID();
      await db.insert(schema.agentSessions).values({ id: runSession });
      await db.insert(schema.agentRuns).values({
        id: runId,
        sessionId: runSession,
        userId: runUserId,
        runnerId,
        providerId: 'fixture',
        modelId: 'fixture',
        input: { text: 'fixture' },
        leaseExpiresAt: new Date(Date.now() + 90_000),
      });
      const now = Math.floor(Date.now() / 1000);
      const jwt = await auth.api.signJWT({
        body: {
          payload: {
            sub: runId,
            sid: runSession,
            rnr: runnerId,
            iat: now,
            exp: now + 90,
            jti: randomUUID(),
          },
        },
      });
      return { authorization: `Bearer ${jwt.token}` };
    };
    const preferences = async (
      headers: Record<string, string>,
      update?: { messageMode?: string },
    ) => {
      const response = await call(
        update
          ? 'PreferenceService/UpdateAgentPreferences'
          : 'PreferenceService/GetAgentPreferences',
        { headers, body: update ?? {} },
      );
      return { status: response.status, body: await response.json() };
    };

    // The default applies before the user ever saved a preference.
    expect(await preferences({})).toEqual({
      status: 200,
      body: { preferences: { messageMode: 'steer' } },
    });
    expect(
      await preferences({ 'x-api-key': key }, { messageMode: 'queue' }),
    ).toEqual({ status: 200, body: { preferences: { messageMode: 'queue' } } });
    // A Run acts for the user who sent its prompt; omitting the field keeps it.
    const run = await runJwt(userId);
    expect(await preferences(run, {})).toEqual({
      status: 200,
      body: { preferences: { messageMode: 'queue' } },
    });
    expect(await preferences(run, { messageMode: 'steer' })).toEqual({
      status: 200,
      body: { preferences: { messageMode: 'steer' } },
    });
    expect(await preferences({})).toMatchObject({
      body: { preferences: { messageMode: 'steer' } },
    });
    expect((await preferences({}, { messageMode: 'later' })).status).toBe(400);
    // The homepage preference is untouched by the new column.
    expect(
      await db.query.userPreferences.findFirst({ where: { userId } }),
    ).toMatchObject({ homepage: { kind: 'page', page: 'dashboard' } });

    // The background time of minimised Apps, with each credential type.
    const desk = async (
      headers: Record<string, string>,
      update?: { backgroundAppMinutes?: number },
    ) => {
      const response = await call(
        update
          ? 'PreferenceService/UpdateDeskPreferences'
          : 'PreferenceService/GetDeskPreferences',
        { headers, body: update ?? {} },
      );
      return { status: response.status, body: await response.json() };
    };
    expect(
      await desk({ 'x-api-key': key }, { backgroundAppMinutes: 20 }),
    ).toEqual({
      status: 200,
      body: { preferences: { backgroundAppMinutes: 20 } },
    });
    expect(await desk(run)).toEqual({
      status: 200,
      body: { preferences: { backgroundAppMinutes: 20 } },
    });
    expect(await desk(run, { backgroundAppMinutes: 7 })).toEqual({
      status: 200,
      body: { preferences: { backgroundAppMinutes: 7 } },
    });
    expect((await desk({})).body).toEqual({
      preferences: { backgroundAppMinutes: 7 },
    });

    const orphan = await preferences(await runJwt(null));
    expect(orphan.status).toBe(409);
    expect((await desk(await runJwt(null))).status).toBe(409);

    const ui = async (
      headers: Record<string, string>,
      update?: { language?: string; clearLanguage?: boolean },
    ) => {
      const response = await call(
        update
          ? 'PreferenceService/UpdateInterfacePreferences'
          : 'PreferenceService/GetInterfacePreferences',
        { headers, body: update ?? {} },
      );
      return { status: response.status, body: await response.json() };
    };
    // No language until the user picks one; a Run sets it for its user.
    expect(await ui({})).toEqual({ status: 200, body: { preferences: {} } });
    expect(await ui(run, { language: 'zh-CN' })).toEqual({
      status: 200,
      body: { preferences: { language: 'zh-CN' } },
    });
    expect(await ui({ 'x-api-key': key }, {})).toEqual({
      status: 200,
      body: { preferences: { language: 'zh-CN' } },
    });
    expect((await ui({}, { language: 'fr' })).status).toBe(400);
    expect((await ui({}, { language: 'en', clearLanguage: true })).status).toBe(
      400,
    );
    expect(await ui(run, { clearLanguage: true })).toEqual({
      status: 200,
      body: { preferences: {} },
    });
    expect(await preferences({})).toMatchObject({
      body: { preferences: { messageMode: 'steer' } },
    });
    expect((await ui(await runJwt(null))).status).toBe(409);
    await db.delete(schema.agentRuns);
  });

  it('reads and writes the background time of minimised Apps', async () => {
    const owner = await auth.api.getSession({
      headers: new Headers({ authorization: `Bearer ${token}` }),
    });
    const userId = owner!.user.id;
    await db
      .delete(schema.userPreferences)
      .where(eq(schema.userPreferences.userId, userId));
    const desk = async (update?: { backgroundAppMinutes?: number }) => {
      const response = await call(
        update
          ? 'PreferenceService/UpdateDeskPreferences'
          : 'PreferenceService/GetDeskPreferences',
        { body: update ?? {} },
      );
      return { status: response.status, body: await response.json() };
    };

    // Five minutes before the user ever saved it.
    expect(await desk()).toEqual({
      status: 200,
      body: { preferences: { backgroundAppMinutes: 5 } },
    });
    expect(await desk({ backgroundAppMinutes: 30 })).toEqual({
      status: 200,
      body: { preferences: { backgroundAppMinutes: 30 } },
    });
    // Omitting the field keeps it; out-of-range values are refused.
    expect((await desk({})).body).toEqual({
      preferences: { backgroundAppMinutes: 30 },
    });
    for (const backgroundAppMinutes of [0, 1441]) {
      expect((await desk({ backgroundAppMinutes })).status).toBe(400);
    }
    expect((await desk()).body).toEqual({
      preferences: { backgroundAppMinutes: 30 },
    });
    // The other preferences keep their values.
    expect(
      await db.query.userPreferences.findFirst({ where: { userId } }),
    ).toMatchObject({
      homepage: { kind: 'page', page: 'dashboard' },
      agentMessageMode: 'steer',
      deskBackgroundMinutes: 30,
    });
  });

  it.each([false, true])(
    'round-trips generated clients, transcript values and optional presence (binary=%s)',
    async (binary) => {
      const api = client(binary);
      const created = await api.agent.createSession({ title: 'Typed client' });
      const messages = [
        {
          role: 'user',
          content: [{ type: 'text', text: 'Hello 👋' }],
          timestamp: 123,
        },
        null,
        false,
        0,
      ];
      await db
        .update(schema.agentSessions)
        .set({ messages })
        .where(eq(schema.agentSessions.id, created.id));
      const snapshot = (await api.agent.getSession({ id: created.id }))
        .session!;
      expect(snapshot.id).toBe(created.id);
      expect(snapshot.providerId).toBeUndefined();
      expect(snapshot.thinkingLevel).toBeUndefined();
      expect(snapshot.activeRun).toBeUndefined();
      expect(snapshot.runs).toEqual([]);
      expect(
        snapshot.messages.map((value) => toJson(ValueSchema, value)),
      ).toEqual(messages);
      expect(snapshot.updatedAt).toMatch(/^\d{4}-/);
      expect(snapshot.serverTime).toMatch(/^\d{4}-/);
      expect((await api.agent.listSessions({})).sessions).toMatchObject([
        { id: created.id, messageCount: 4 },
      ]);
      await db
        .insert(schema.agentSessionApps)
        .values({ sessionId: created.id, appId: 'app-one' });
      expect(
        (await api.agent.listSessions({ appId: 'app-one' })).sessions.map(
          (row) => row.id,
        ),
      ).toEqual([created.id]);
      await expect(
        api.agent.listSessions({ appId: 'other-app' }),
      ).rejects.toMatchObject({ code: Code.NotFound });
      const pendingAsk = {
        askId: 'ask-one',
        questions: [
          {
            id: 'question-one',
            prompt: 'Choose',
            allowMultiple: false,
            options: [{ id: 'yes', label: 'Yes' }],
          },
        ],
      };
      const pendingEnvRequest = {
        requestId: 'env-one',
        reason: 'Run app',
        variables: [{ key: 'TOKEN', description: 'App token', secret: true }],
      };
      await db.insert(schema.agentRuns).values({
        id: 'snapshot-run',
        sessionId: created.id,
        providerId: 'fixture',
        modelId: 'fixture',
        status: 'blocked',
        input: { text: 'Hello', userTurn: 0 },
        pendingAsk,
        pendingEnvRequest,
        pendingAnswer: {
          askId: 'ask-one',
          answers: [{ questionId: 'question-one', selectedOptionIds: ['yes'] }],
        },
      });
      await db
        .update(schema.agentSessions)
        .set({ thinkingLevel: 'high' })
        .where(eq(schema.agentSessions.id, created.id));
      const running = (await api.agent.getSession({ id: created.id })).session!;
      expect(running.thinkingLevel).toBe('high');
      expect(running.activeRun).toMatchObject({
        id: 'snapshot-run',
        userTurn: 0,
        pendingAsk,
        answeredAskId: 'ask-one',
        pendingEnvRequest,
      });
      expect(running.runs).toMatchObject([
        { id: 'snapshot-run', userTurn: 0, status: 'blocked' },
      ]);
      expect(running.runs[0].completedAt).toBeUndefined();
      const handoff = await api.auth.createHandoff({});
      expect(handoff.url).toBe(`${origin}/api/auth/handoffs/consume`);
      expect((await consume(handoff.ticket)).status).toBe(303);
    },
  );

  it('prints the webhook secret of an App only when asked for it', async () => {
    const secretOf = async (id: string, headers = {}) => {
      const response = await call('AppService/GetAppWebhookSecret', {
        body: { id },
        headers,
      });
      return { status: response.status, body: await response.json() };
    };
    // Kept on the row, but no webhook takes it.
    expect(await secretOf('app-one')).toEqual({
      status: 200,
      body: { appId: 'app-one', state: 'unused' },
    });
    const app = await db.query.apps.findFirst({ where: { id: 'app-one' } });
    await db
      .update(schema.apps)
      .set({ capabilities: { ...app!.capabilities!, tasks: true } })
      .where(eq(schema.apps.id, 'app-one'));
    await db
      .update(schema.deployments)
      .set({
        manifestNormalized: {
          rpc: { url: '', service: 'app.v1.Svc' },
          tasks: {
            concurrency: 1,
            definitions: [
              { name: 'digest', method: 'RunDigest', cron: [], webhook: true },
            ],
          },
        } as never,
      })
      .where(eq(schema.deployments.id, 'deployment-one'));
    const key = await authCall(
      'api-key/create',
      { name: 'Webhook secret test' },
      { cookie },
    );
    const runId = randomUUID();
    const runnerId = 'webhook-secret-runner';
    await db.insert(schema.agentSessions).values({ id: 'chat-secret' });
    await db.insert(schema.agentRuns).values({
      id: runId,
      sessionId: 'chat-secret',
      runnerId,
      providerId: 'fixture',
      modelId: 'fixture',
      input: { text: 'fixture' },
      leaseExpiresAt: new Date(Date.now() + 90_000),
    });
    const now = Math.floor(Date.now() / 1000);
    const jwt = await auth.api.signJWT({
      body: {
        payload: {
          sub: runId,
          sid: 'chat-secret',
          rnr: runnerId,
          iat: now,
          exp: now + 90,
          jti: randomUUID(),
        },
      },
    });
    // A session, an API key and an Agent Run read it alike, by ID or slug.
    for (const headers of [
      {},
      { 'x-api-key': ((await key.json()) as { key: string }).key, cookie },
      { authorization: `Bearer ${jwt.token}` },
    ])
      for (const id of ['app-one', 'example-app'])
        expect(await secretOf(id, headers)).toEqual({
          status: 200,
          body: {
            appId: 'app-one',
            state: 'set',
            secret: 'never-return-webhook-secret',
          },
        });
    expect(
      await client(true).cli.apps.task.webhookSecret({ id: 'app-one' }),
    ).toEqual({
      appId: 'app-one',
      state: 'set',
      secret: 'never-return-webhook-secret',
    });
    expect((await secretOf('missing')).status).toBe(404);
    const anonymous = await call('AppService/GetAppWebhookSecret', {
      body: { id: 'app-one' },
      headers: { authorization: 'Bearer invalid' },
    });
    expect(anonymous.status).toBe(401);
    const tasks = await call('AppService/ListAppTasks', {
      body: { id: 'app-one' },
    });
    const text = await tasks.text();
    expect(text).toContain('webhookPath');
    expect(text).not.toContain('never-return');
  });

  it('returns safe App projections, real session snapshots, and enabled model defaults', async () => {
    for (const [method, body] of [
      ['AppService/ListApps', {}],
      ['AppService/GetApp', { id: 'app-one' }],
    ] as const) {
      const response = await call(method, { body });
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const text = await response.text();
      expect(text).toContain('Example app');
      expect(text).not.toMatch(
        /never-return|private\/repo|webhookSecret|signingSecret/,
      );
    }
    expect(
      (await call('AppService/GetApp', { body: { id: 'missing' } })).status,
    ).toBe(404);
    const created = await call('AgentService/CreateSession', {
      body: { title: 'From mobile' },
    });
    expect(created.status).toBe(200);
    const { id } = (await created.json()) as { id: string };
    const list = await call('AgentService/ListSessions');
    expect(await list.json()).toMatchObject({
      sessions: [{ id, title: 'From mobile' }],
    });
    const detail = await call('AgentService/GetSession', { body: { id } });
    expect(await detail.json()).toMatchObject({
      session: { id, title: 'From mobile' },
    });
    expect(
      (await call('AgentService/GetSession', { body: { id: 'missing' } }))
        .status,
    ).toBe(404);
    await db.insert(schema.agentProviders).values([
      {
        id: 'enabled',
        name: 'Enabled',
        apiType: 'openai-responses',
        baseUrl: 'https://provider.test',
        apiKey: 'private-provider-key',
      },
      {
        id: 'disabled',
        name: 'Disabled',
        apiType: 'openai-responses',
        baseUrl: 'https://provider.test',
        apiKey: 'secret',
        enabled: false,
      },
    ]);
    await db.insert(schema.agentModels).values([
      {
        id: 'good',
        providerId: 'enabled',
        name: 'Good',
        modelId: 'model-good',
      },
      {
        id: 'off',
        providerId: 'enabled',
        name: 'Off',
        modelId: 'model-off',
        enabled: false,
      },
      {
        id: 'other',
        providerId: 'disabled',
        name: 'Other',
        modelId: 'model-other',
      },
    ]);
    const config = await (await call('AgentService/GetModelCatalog')).json();
    expect(config).toMatchObject({
      providers: [{ id: 'enabled', models: [{ modelId: 'model-good' }] }],
      defaultModel: { providerId: 'enabled', modelId: 'model-good' },
    });
    expect(JSON.stringify(config)).not.toMatch(
      /apiKey|private-provider-key|baseUrl|model-off|model-other/,
    );
  });

  it('reuses public App auth without falling back from explicit invalid credentials', async () => {
    for (const headers of [
      { authorization: '', cookie },
      { authorization: 'Bearer invalid', cookie },
      { authorization: 'Basic invalid', cookie },
      { authorization: 'Bearer fake.jwt.token', cookie },
      {
        authorization: `Bearer ${token}`,
        'x-api-key': 'not-a-session',
        cookie,
      },
    ] as Record<string, string>[])
      expect((await call('AppService/ListApps', { headers })).status).toBe(401);
    const cookieOnly = await call('AppService/ListApps', {
      cookieOnly: true,
      headers: { cookie },
    });
    expect(cookieOnly.status).toBe(200);
    // Browser Agent routes continue to support their existing Cookie session.
    expect(
      await authenticateSessionRequest(
        new Request(`${origin}/api/agent/runs`, {
          headers: { cookie, origin },
        }),
      ),
    ).not.toBeInstanceOf(Response);
    const mixed = await authenticateSessionRequest(
      new Request(`${origin}/api/agent/runs`, {
        headers: { cookie, authorization: 'Bearer invalid' },
      }),
    );
    expect(mixed).toBeInstanceOf(Response);
    expect((mixed as Response).status).toBe(401);
  });

  it('rejects cross-origin browser requests without enabling CORS', async () => {
    for (const headers of [
      { origin: 'https://evil.example' },
      { origin: 'null' },
      { 'sec-fetch-site': 'cross-site' },
    ] as Record<string, string>[]) {
      const response = await call('AgentService/CreateSession', {
        body: {},
        headers,
      });
      expect(response.status).toBe(403);
      expect(response.headers.get('access-control-allow-origin')).toBeNull();
    }
    expect(
      (
        await call('AppService/ListApps', {
          method: 'OPTIONS',
          headers: { origin: 'https://evil.example' },
        })
      ).status,
    ).toBe(405);
  });

  it('enforces Protovalidate fields and Connect message limits', async () => {
    expect(
      (
        await call('AgentService/CreateSession', {
          body: { title: 'x'.repeat(201) },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('AgentService/CreateSession', {
          body: {},
          headers: { 'content-type': 'text/plain' },
        })
      ).status,
    ).toBe(415);
    expect(
      (
        await call('AgentService/CreateSession', {
          body: { title: 'x'.repeat(20_000) },
        })
      ).status,
    ).toBe(429);
  });

  it('lets a person open several approval pages, and still bounds guessing', async () => {
    // On in production only.
    const { rateLimit } = await auth.$context;
    rateLimit.enabled = true;
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    try {
      const guess = async () =>
        (await authCall('device?user_code=AAAAAAAA', undefined, { cookie }))
          .status;
      for (let opened = 0; opened < 20; opened++)
        expect(await guess()).toBe(400);
      expect(await guess()).toBe(429);
      vi.setSystemTime(Date.now() + 61_000);
      expect(await guess()).toBe(400);
    } finally {
      vi.useRealTimers();
      rateLimit.enabled = false;
    }
  });

  it.each(['hatch-mobile', 'hatch-desktop'])(
    'authorizes %s through the existing explicit browser device approval',
    async (clientId) => {
      const started = await authCall('device/code', {
        client_id: clientId,
      });
      expect(started.status).toBe(200);
      const grant = (await started.json()) as {
        user_code: string;
        device_code: string;
        verification_uri: string;
      };
      expect(grant.verification_uri).toBe(`${origin}/cli/authorize`);
      const review = await authCall(
        `device?user_code=${grant.user_code}`,
        undefined,
        { cookie },
      );
      expect(await review.json()).toMatchObject({
        client_id: clientId,
        status: 'pending',
      });
      expect(
        (
          await authCall(
            'device/approve',
            { userCode: grant.user_code },
            { cookie },
          )
        ).status,
      ).toBe(200);
      const exchanged = await authCall('device/token', {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: grant.device_code,
        client_id: clientId,
      });
      expect(exchanged.status).toBe(200);
      const nativeToken = ((await exchanged.json()) as { access_token: string })
        .access_token;
      expect(
        (
          await call('AppService/ListApps', {
            headers: { authorization: `Bearer ${nativeToken}` },
          })
        ).status,
      ).toBe(200);
      expect(
        (await authCall('device/code', { client_id: 'unrecognized-client' }))
          .status,
      ).toBe(400);
    },
  );
});

describe('resource-independent session handoff', () => {
  const body = {};
  const completionPath = '/api/auth/handoffs/complete';

  it.each([false, true])(
    'uses the same session through the generated client binary=%s',
    async (useBinaryFormat) => {
      const before = await db.query.session.findMany();
      const result = await client(useBinaryFormat).auth.createHandoff({});
      expect(result.completionUrl).toBe(`${origin}${completionPath}`);
      expect(result).not.toHaveProperty('targetPath');
      expect(result.url).toBe(`${origin}/api/auth/handoffs/consume`);
      expect(Date.parse(result.expiresAt) - Date.now()).toBeLessThanOrEqual(
        60_000,
      );
      expect(JSON.stringify(result)).not.toContain(token);
      const stored = JSON.stringify(await db.query.verification.findMany());
      expect(stored).not.toContain(result.ticket);
      expect(stored).not.toContain(token);
      const response = await consume(result.ticket);
      expect(response.status).toBe(303);
      expect(response.headers.get('location')).toBe(completionPath);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('referrer-policy')).toBe('no-referrer');
      const setCookie = response.headers.get('set-cookie')!;
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('Secure');
      expect(setCookie).toContain('SameSite=Lax');
      expect(setCookie).not.toMatch(/Domain=/i);
      const web = await auth.api.getSession({
        headers: new Headers({ cookie: cookies(response) }),
      });
      expect(web?.session.id).toBe(sessionId);
      expect((await db.query.session.findMany()).map((row) => row.id)).toEqual(
        before.map((row) => row.id),
      );
      expect((await consume(result.ticket)).status).toBe(401);
    },
  );

  it('accepts a browser session but never falls back from invalid explicit credentials', async () => {
    const browser = await call('AuthService/CreateHandoff', {
      body,
      cookieOnly: true,
      headers: { cookie, origin, 'sec-fetch-site': 'same-origin' },
    });
    expect(browser.status).toBe(200);
    for (const headers of [
      { authorization: 'Bearer invalid', cookie },
      { authorization: '', cookie },
      { 'x-api-key': 'invalid', cookie },
    ] as Record<string, string>[]) {
      expect(
        (await call('AuthService/CreateHandoff', { body, headers })).status,
      ).toBe(401);
    }
    expect(
      (await call('AuthService/CreateHandoff', { body, cookieOnly: true }))
        .status,
    ).toBe(401);
  });

  it('permits one consumer under contention and rejects expired tickets', async () => {
    const ticket = await handoff();
    const responses = await Promise.all(
      Array.from({ length: 4 }, () => consume(ticket.ticket)),
    );
    expect(responses.map((response) => response.status).sort()).toEqual([
      303, 401, 401, 401,
    ]);
    const expired = await handoff();
    await db
      .update(schema.verification)
      .set({ expiresAt: new Date(Date.now() - 1) });
    expect((await consume(expired.ticket)).status).toBe(401);
  });

  it('binds issuance and consumption to the exact trusted instance origin', async () => {
    const alternate = 'https://hatch.example.ts.net';
    const attempts: { origin?: string; headers?: Record<string, string> }[] = [
      { origin: 'https://evil.example' },
      { headers: { origin: alternate } },
      { headers: { origin: 'null' } },
      { headers: { 'sec-fetch-site': 'cross-site' } },
    ];
    for (const options of attempts) {
      expect(
        (await call('AuthService/CreateHandoff', { body, ...options })).status,
      ).toBe(403);
    }
    const ticket = await handoff();
    expect(
      (await consume(ticket.ticket, { headers: { origin: alternate } })).status,
    ).toBe(403);
    expect((await consume(ticket.ticket, { origin: alternate })).status).toBe(
      403,
    );
    expect((await consume(ticket.ticket)).status).toBe(401);
    const native = await call('AuthService/CreateHandoff', {
      body,
      origin: alternate,
    });
    expect(native.status).toBe(200);
    const issued = (await native.json()) as { ticket: string; url: string };
    expect(issued.url).toBe(`${alternate}/api/auth/handoffs/consume`);
    expect((await consume(issued.ticket, { origin: alternate })).status).toBe(
      303,
    );
  });

  it('rejects injected redirects and invalid transport without setting a cookie', async () => {
    const { ticket } = await handoff();
    for (const [options, status] of [
      [{ extra: '&redirect=https://evil.example' }, 400],
      [{ extra: `&ticket=${ticket}` }, 400],
      [{ method: 'GET' }, 405],
      [{ headers: { 'content-type': 'application/json' } }, 415],
      [{ headers: { origin: 'https://evil.example' } }, 403],
      [{ headers: { origin: 'null' } }, 403],
      [{ headers: { origin: 'null', 'sec-fetch-site': 'none' } }, 403],
      // An opaque-origin page (sandboxed frame, data: URL) is cross-site.
      [
        { headers: { ...androidNavigation, 'sec-fetch-site': 'cross-site' } },
        403,
      ],
      [
        { headers: { ...androidNavigation, 'sec-fetch-site': 'same-origin' } },
        403,
      ],
      [{ headers: { ...androidNavigation, 'sec-fetch-mode': 'cors' } }, 403],
      [{ headers: { ...androidNavigation, 'sec-fetch-dest': 'iframe' } }, 403],
      [{ headers: { origin, 'sec-fetch-site': 'cross-site' } }, 403],
    ] as const) {
      const response = await consume(ticket, options);
      expect(response.status).toBe(status);
      expect(response.headers.has('set-cookie')).toBe(false);
      expect(response.headers.has('location')).toBe(false);
    }
    expect(
      (await consume(ticket, { headers: { origin, 'sec-fetch-site': 'none' } }))
        .status,
    ).toBe(303);
  });

  it('accepts the Android WebView native POST only on the ticket endpoint', async () => {
    // Android's WebView `postUrl` has no initiator: Origin null, site none.
    expect(
      (
        await call('AuthService/CreateHandoff', {
          body,
          headers: androidNavigation,
        })
      ).status,
    ).toBe(403);
    const { ticket, completionUrl } = await handoff();
    const response = await consume(ticket, { headers: androidNavigation });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(completionPath);
    // An app that opens the web UI gets React's, whatever the instance's is.
    expect(cookies(response)).toContain('hatch_web_ui=react');
    expect(
      (
        await handleHandoffCompletion(
          new Request(completionUrl, {
            headers: { cookie: cookies(response), ...androidNavigation },
          }),
        )
      ).status,
    ).toBe(403);
  });

  it('establishes authentication without resources or after resources change', async () => {
    const pending = await handoff();
    await db.update(schema.apps).set({ status: 'archived' });
    await db.delete(schema.dashboards);
    expect((await consume(pending.ticket)).status).toBe(303);
    await db.delete(schema.apps);
    const issued = await handoff();
    const records = await db.query.verification.findMany();
    expect(JSON.parse(records[0].value)).toEqual({ sessionId, origin });
    const response = await consume(issued.ticket);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(completionPath);
    const completion = await handleHandoffCompletion(
      new Request(issued.completionUrl, {
        headers: { cookie: cookies(response) },
      }),
    );
    expect(completion.status).toBe(200);
  });

  it('only completes with a live browser cookie and never exposes credentials', async () => {
    const issued = await handoff();
    const consumed = await consume(issued.ticket);
    const completed = await handleHandoffCompletion(
      new Request(issued.completionUrl, {
        headers: { cookie: cookies(consumed) },
      }),
    );
    expect(completed.status).toBe(200);
    expect(completed.headers.get('cache-control')).toBe('no-store');
    expect(completed.headers.get('content-type')).toContain('text/html');
    expect(completed.headers.get('content-security-policy')).toContain(
      "default-src 'none'",
    );
    const html = await completed.text();
    expect(html).not.toContain(token);
    expect(html).not.toContain(issued.ticket);
    for (const options of [
      {},
      { headers: { authorization: 'Bearer ' + token } },
    ]) {
      const response = await handleHandoffCompletion(
        new Request(issued.completionUrl, options),
      );
      expect(response.status).toBe(401);
      expect(response.headers.has('set-cookie')).toBe(false);
    }
    expect(
      (
        await handleHandoffCompletion(
          new Request(issued.completionUrl, {
            method: 'POST',
            headers: { cookie },
          }),
        )
      ).status,
    ).toBe(405);
    expect(
      (
        await handleHandoffCompletion(
          new Request(issued.completionUrl, {
            headers: { cookie, origin: 'https://evil.example' },
          }),
        )
      ).status,
    ).toBe(403);
  });

  it("leaves the user's theme for the pages the WebView opens next", async () => {
    const { theme: preset } = await getTheme(null);
    const custom = await createTheme({
      ...preset.theme.document,
      name: '</script><script>x',
    });
    await updateTheme(sessionUserId, { theme: custom.id });
    const issued = await handoff();
    const consumed = await consume(issued.ticket);
    const completed = await handleHandoffCompletion(
      new Request(issued.completionUrl, {
        headers: { cookie: cookies(consumed) },
      }),
    );
    const scripts = [
      ...(await completed.text()).matchAll(
        /<script nonce="([^"]+)">(.*?)<\/script>/g,
      ),
    ];
    expect(scripts).toHaveLength(1);
    const [[, nonce, script]] = scripts;
    expect(completed.headers.get('content-security-policy')).toContain(
      `script-src 'nonce-${nonce}'`,
    );
    const stored = new Map([[FIRST_PAINT_STORAGE_KEY, 'of an older visit']]);
    runInNewContext(script, {
      localStorage: {
        setItem: (key: string, value: string) => stored.set(key, value),
        removeItem: (key: string) => stored.delete(key),
      },
    });
    expect([...stored.keys()]).toEqual([THEME_STORAGE_KEY]);
    const { theme, resolved } = await getTheme(sessionUserId, {
      resolve: true,
    });
    expect(JSON.parse(stored.get(THEME_STORAGE_KEY)!)).toEqual({
      accent: theme.accent,
      theme: resolved,
    });
    expect(resolved!.name).toBe('</script><script>x');
  });

  it('caps ticket lifetime at the original session expiry and rechecks that expiry', async () => {
    const expiresAt = new Date(Date.now() + 30_000);
    await db
      .update(schema.session)
      .set({ expiresAt })
      .where(eq(schema.session.id, sessionId));
    try {
      // Better Auth refreshes sliding sessions during RPC authentication. Exercise
      // the boundary with an already-authenticated, nearly-expired snapshot.
      const ticket = await createHandoff(
        new Request(
          `${origin}/api/rpc/hatch.platform.v1.AuthService/CreateHandoff`,
        ),
        { id: sessionId, expiresAt },
      );
      expect(Date.parse(ticket.expiresAt)).toBeLessThanOrEqual(
        expiresAt.getTime(),
      );
      await db
        .update(schema.session)
        .set({ expiresAt: new Date(Date.now() - 1) })
        .where(eq(schema.session.id, sessionId));
      const response = await consume(ticket.ticket);
      expect(response.status).toBe(401);
      expect(response.headers.has('set-cookie')).toBe(false);
    } finally {
      await db
        .update(schema.session)
        .set({ expiresAt: new Date(Date.now() + 86400_000) })
        .where(eq(schema.session.id, sessionId));
    }
  });

  it('revokes both pending tickets and the browser session on native sign-out', async () => {
    const signedIn = await authCall('sign-up/email', {
      name: 'Handoff device',
      email: `${randomUUID()}@handoff.test`,
      password: 'Handoff-test-password-94',
    });
    const other = (await signedIn.json()) as { token: string };
    const headers = { authorization: `Bearer ${other.token}` };
    const issue = async () => {
      const response = await call('AuthService/CreateHandoff', {
        body,
        headers,
      });
      expect(response.status).toBe(200);
      return (await response.json()) as { ticket: string };
    };
    const first = await issue();
    const pending = await issue();
    const browser = await consume(first.ticket);
    expect(browser.status).toBe(303);
    expect((await authCall('sign-out', {}, headers)).status).toBe(200);
    expect(
      await auth.api.getSession({
        headers: new Headers({ cookie: cookies(browser) }),
      }),
    ).toBeNull();
    expect((await consume(pending.ticket)).status).toBe(401);
    expect(
      (
        await handleHandoffCompletion(
          new Request(`${origin}${completionPath}`, {
            headers: { cookie: cookies(browser) },
          }),
        )
      ).status,
    ).toBe(401);
  });
});

describe('handoff public contract and removal boundaries', () => {
  it('removes the App RPC and its messages while retaining generic handoffs', async () => {
    expect(AppService.method).not.toHaveProperty('createAppHandoff');
    const messages = file_hatch_platform_v1_app.messages.map(
      (message) => message.name,
    );
    expect(messages).not.toContain('CreateAppHandoffRequest');
    expect(messages).not.toContain('CreateAppHandoffResponse');
    for (const binary of [false, true]) {
      expect(client(binary).apps).not.toHaveProperty('createAppHandoff');
      const response = await handlePlatformApiRequest(
        new Request(
          origin + '/api/rpc/hatch.platform.v1.AppService/CreateAppHandoff',
          {
            method: 'POST',
            headers: {
              authorization: 'Bearer ' + token,
              'connect-protocol-version': '1',
              'content-type': binary ? 'application/proto' : 'application/json',
            },
            body: binary
              ? new Uint8Array([10, 7, ...new TextEncoder().encode('app-one')])
              : JSON.stringify({ id: 'app-one' }),
          },
        ),
      );
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: 'not_found' });
      expect(response.headers.has('set-cookie')).toBe(false);
    }
    expect(await db.query.verification.findMany()).toHaveLength(0);
    const issued = await handoff();
    expect(Object.keys(issued).sort()).toEqual([
      'completionUrl',
      'expiresAt',
      'ticket',
      'url',
    ]);
    expect((await consume(issued.ticket)).status).toBe(303);
  });

  it('rejects unexpired App tickets without a cookie or resource redirect', async () => {
    const ticket = randomBytes(32).toString('base64url');
    await db.insert(schema.verification).values({
      id: 'app-handoff:' + createHash('sha256').update(ticket).digest('hex'),
      identifier: 'app-handoff:' + sessionId,
      value: JSON.stringify({
        sessionId,
        appId: 'app-one',
        origin,
        targetPath: '/app/example-app/embed/',
      }),
      expiresAt: new Date(Date.now() + 60_000),
    });
    const response = await consume(ticket);
    expect(response.status).toBe(401);
    expect(response.headers.has('set-cookie')).toBe(false);
    expect(response.headers.has('location')).toBe(false);
    const fresh = await handoff();
    expect((await consume(fresh.ticket)).status).toBe(303);
  });

  it('prunes expired handoffs without deleting other authentication records', async () => {
    const expired = new Date(Date.now() - 1);
    await db.insert(schema.verification).values([
      {
        id: 'unrelated',
        identifier: 'login',
        value: 'untouched',
        expiresAt: expired,
      },
      { id: 'handoff:old', identifier: 'old', value: '{}', expiresAt: expired },
    ]);
    await handoff();
    const rows = await db.query.verification.findMany();
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.id === 'unrelated')?.value).toBe('untouched');
    expect(rows.some((row) => row.id === 'handoff:old')).toBe(false);
  });

  it('accepts an empty request and rejects resource or navigation configuration', async () => {
    for (const body of [
      { app: { id: 'app-one' } },
      { dashboard: { id: 'dashboard-one' } },
      { url: 'https://evil.example' },
      { targetPath: '//evil.example' },
      { redirect: '/settings' },
      { completionUrl: 'https://evil.example' },
    ]) {
      expect((await call('AuthService/CreateHandoff', { body })).status).toBe(
        400,
      );
    }
    expect(await db.query.verification.findMany()).toHaveLength(0);
    expect((await call('AuthService/CreateHandoff', { body: {} })).status).toBe(
      200,
    );
  });

  it('fails closed for corrupt or resource-bearing envelopes', async () => {
    for (const replacement of [
      '{invalid',
      { targetPath: '//evil.example' },
      { appId: 'app-one' },
      { target: { type: 'url', id: 'https://evil.example' } },
      { target: { type: 'dashboard', id: 'dashboard-one' } },
    ]) {
      const { ticket } = await handoff();
      const record = (await db.query.verification.findMany())[0];
      await db.update(schema.verification).set({
        value:
          typeof replacement === 'string'
            ? replacement
            : JSON.stringify({ ...JSON.parse(record.value), ...replacement }),
      });
      const response = await consume(ticket);
      expect(response.status).toBe(403);
      expect(response.headers.has('set-cookie')).toBe(false);
      expect(response.headers.has('location')).toBe(false);
      expect((await consume(ticket)).status).toBe(401);
    }
  });
});

describe('session workspace navigation', () => {
  it.each([false, true])(
    'shares persisted refresh settings between Web and native binary=%s',
    async (binary) => {
      await db
        .insert(schema.dashboards)
        .values({ id: 'refresh-test', name: 'Refresh' });
      const api = client(binary).workspace;
      const { updateDashboardAutoRefresh } =
        await import('../dashboard-settings');
      await updateDashboardAutoRefresh('refresh-test', 30);
      expect(
        (await api.getWorkspace({})).dashboards.find(
          (d) => d.id === 'refresh-test',
        )?.autoRefreshSeconds,
      ).toBe(30);
      expect(
        await api.setDashboardAutoRefresh({ id: 'refresh-test', seconds: 5 }),
      ).toMatchObject({ seconds: 5 });
      const { readDashboards } = await import('../workspace-read');
      expect(
        (await readDashboards(sessionUserId)).find(
          (d) => d.id === 'refresh-test',
        )?.autoRefreshSeconds,
      ).toBe(5);
      await api.setDashboardAutoRefresh({ id: 'refresh-test', seconds: 0 });
      expect(
        (await db.query.dashboards.findFirst({ where: { id: 'refresh-test' } }))
          ?.autoRefresh,
      ).toBe(0);
      await expect(
        api.setDashboardAutoRefresh({ id: 'missing', seconds: 5 }),
      ).rejects.toMatchObject({ code: Code.NotFound });
    },
  );

  it('rejects invalid or unauthorized refresh mutations without changing settings', async () => {
    await db
      .insert(schema.dashboards)
      .values({ id: 'refresh-test', name: 'Refresh', autoRefresh: 30 });
    for (const seconds of [-1, 3601, 1.5, true]) {
      expect(
        (
          await call('WorkspaceService/SetDashboardAutoRefresh', {
            body: { id: 'refresh-test', seconds },
          })
        ).status,
      ).toBe(400);
    }
    for (const headers of [
      {},
      { cookie, origin: 'https://evil.example' },
      { authorization: 'Bearer invalid', cookie },
    ] as Record<string, string>[]) {
      expect(
        (
          await call('WorkspaceService/SetDashboardAutoRefresh', {
            cookieOnly: true,
            headers,
            body: { id: 'refresh-test', seconds: 5 },
          })
        ).status,
      ).toBeGreaterThanOrEqual(400);
    }
    expect(
      (await db.query.dashboards.findFirst({ where: { id: 'refresh-test' } }))
        ?.autoRefresh,
    ).toBe(30);
  });

  it.each([false, true])(
    'preserves web ordering, pin identity, names and hash entries binary=%s',
    async (useBinaryFormat) => {
      await db.delete(schema.dashboards);
      await db.insert(schema.dashboards).values([
        { id: 'last', name: 'Last' },
        {
          id: 'first',
          name: 'Overview',
          description: 'Daily view',
          autoRefresh: 30,
          createdAt: new Date('2026-01-01'),
        },
        {
          id: 'second',
          name: 'Second',
          createdAt: new Date('2026-02-01'),
        },
      ]);
      const userId = sessionUserId;
      await db.insert(schema.userDashboards).values([
        { userId, dashboardId: 'last', sortOrder: 5 },
        { userId, dashboardId: 'first', sortOrder: 1, pinned: true },
        { userId, dashboardId: 'second', sortOrder: 1 },
      ]);
      await db.insert(schema.apps).values({
        id: 'archived',
        slug: 'archived',
        name: 'Archived',
        status: 'archived',
      });
      await db.insert(schema.sidebarItems).values([
        { id: 'root', userId, appId: 'app-one', label: '', sortOrder: 5 },
        {
          id: 'today',
          userId,
          appId: 'app-one',
          label: 'Today',
          entryHash: '/today?filter=mine',
          sortOrder: 1,
          createdAt: new Date('2026-01-01'),
        },
        {
          id: 'archive',
          userId,
          appId: 'app-one',
          label: 'Archive',
          entryHash: '/archive',
          sortOrder: 1,
          createdAt: new Date('2026-02-01'),
        },
        {
          id: 'hidden',
          userId,
          appId: 'archived',
          label: 'Hidden',
          sortOrder: 0,
        },
      ]);
      // Another user's pins and order never reach this user's navigation.
      await db
        .insert(schema.user)
        .values({
          id: 'workspace-other',
          name: 'Other',
          email: `${randomUUID()}@other.test`,
        })
        .onConflictDoNothing();
      await db.insert(schema.userDashboards).values({
        userId: 'workspace-other',
        dashboardId: 'last',
        pinned: true,
      });
      await db.insert(schema.sidebarItems).values({
        id: 'theirs',
        userId: 'workspace-other',
        appId: 'app-one',
        label: 'Theirs',
      });
      const workspace = await client(useBinaryFormat).workspace.getWorkspace(
        {},
      );
      expect(workspace.dashboards.map((d) => d.id)).toEqual([
        'first',
        'second',
        'last',
      ]);
      expect(workspace.dashboards[0]).toMatchObject({
        name: 'Overview',
        description: 'Daily view',
        pinned: true,
        autoRefreshSeconds: 30,
      });
      expect(workspace.dashboards[2]).toMatchObject({
        pinned: false,
        description: '',
      });
      expect(
        workspace.appPins.map(({ id, appId, appSlug, label, entryHash }) => ({
          id,
          appId,
          appSlug,
          label,
          entryHash,
        })),
      ).toEqual([
        {
          id: 'today',
          appId: 'app-one',
          appSlug: 'example-app',
          label: 'Today',
          entryHash: '/today?filter=mine',
        },
        {
          id: 'archive',
          appId: 'app-one',
          appSlug: 'example-app',
          label: 'Archive',
          entryHash: '/archive',
        },
        {
          id: 'root',
          appId: 'app-one',
          appSlug: 'example-app',
          label: 'Example app',
          entryHash: '',
        },
      ]);
      const serialized = JSON.stringify(workspace);
      expect(serialized).not.toContain('never-return');
      expect(serialized).not.toContain('/private/repo');
      const { readDashboards, readSidebarItems } =
        await import('../workspace-read');
      expect((await readDashboards(userId)).map((d) => d.id)).toEqual(
        workspace.dashboards.map((d) => d.id),
      );
      expect(
        (await readSidebarItems(userId))
          .filter((p) => p.status !== 'archived')
          .map((p) => p.id),
      ).toEqual(workspace.appPins.map((p) => p.id));
    },
  );

  it('uses the same default dashboard when web and native initialize an empty instance concurrently', async () => {
    await db.delete(schema.dashboards);
    await db.delete(schema.apps);
    // As a new user, whose first visit pins the default dashboard.
    await db
      .delete(schema.userPreferences)
      .where(eq(schema.userPreferences.userId, sessionUserId));
    const { readDashboards } = await import('../workspace-read');
    const [web, native, repeated] = await Promise.all([
      readDashboards(sessionUserId),
      client(false).workspace.getWorkspace({}),
      client(true).workspace.getWorkspace({}),
    ]);
    expect(web.map((d) => d.id)).toEqual(['default']);
    for (const value of [native, repeated]) {
      expect(value.dashboards).toMatchObject([
        { id: 'default', name: 'My Dashboard', pinned: true },
      ]);
      expect(value.appPins).toEqual([]);
    }
    expect(await db.query.dashboards.findMany()).toHaveLength(1);
  });

  it('requires a valid session, rejects explicit invalid credentials and cross-origin reads before initialization', async () => {
    await db.delete(schema.dashboards);
    for (const [headers, status] of [
      [{}, 401],
      [{ authorization: 'Bearer invalid', cookie }, 401],
      [{ 'x-api-key': 'invalid', cookie }, 401],
      [{ cookie, origin: 'https://evil.example' }, 403],
      [{ cookie, origin: 'null' }, 403],
      [{ cookie, 'sec-fetch-site': 'cross-site' }, 403],
    ] as const) {
      const response = await call('WorkspaceService/GetWorkspace', {
        cookieOnly: true,
        headers,
      });
      expect(response.status).toBe(status);
      expect(response.headers.get('access-control-allow-origin')).toBeNull();
      expect(await db.query.dashboards.findMany()).toEqual([]);
    }
    const response = await call('WorkspaceService/GetWorkspace', {
      cookieOnly: true,
      headers: { cookie, origin, 'sec-fetch-site': 'same-origin' },
    });
    expect(response.status).toBe(200);
    expect((await response.json()).dashboards).toMatchObject([
      { id: 'default' },
    ]);
  });
});

describe('notification center authority', () => {
  it('executes default and silent CLI updates against the local RPC server', async () => {
    const server = http.createServer(async (incoming, outgoing) => {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
        const response = await handlePlatformApiRequest(
          new Request(`${origin}${incoming.url}`, {
            method: incoming.method,
            headers: incoming.headers as Record<string, string>,
            body: Buffer.concat(chunks),
          }),
        );
        outgoing.writeHead(
          response.status,
          Object.fromEntries(response.headers),
        );
        outgoing.end(Buffer.from(await response.arrayBuffer()));
      } catch {
        outgoing.writeHead(500).end();
      }
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const run = (...args: string[]) =>
      promisify(execFile)(
        process.execPath,
        [
          '--import',
          'tsx',
          'packages/hatch-cli/src/main.ts',
          '--json',
          ...args,
        ],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            HATCH_CLI_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
            HATCH_CLI_TOKEN: token,
            HATCH_CLI_API_KEY: undefined,
            HATCH_CLI_RUN_ENDPOINT: undefined,
          },
          timeout: 15000,
        },
      ).then(({ stdout }) => JSON.parse(stdout));
    try {
      const { group } = await run(
        'notification',
        'group',
        'create',
        '--name',
        'CLI alerts',
      );
      const { notificationId: id } = await run(
        'notification',
        'send',
        '--group',
        group.id,
        '--title',
        'Status',
      );
      expect(
        await run('notification', 'update', id, '--title', 'Updated'),
      ).toMatchObject({ revision: 2, changed: true });
      expect(
        await db.query.notifications.findFirst({ where: { id } }),
      ).toMatchObject({ revision: 2, alertRevision: 2 });
      expect(
        await run(
          'notification',
          'update',
          id,
          '--body',
          'Correction',
          '--silent',
        ),
      ).toMatchObject({ revision: 3, changed: true });
      expect(
        await db.query.notifications.findFirst({ where: { id } }),
      ).toMatchObject({ revision: 3, alertRevision: 2 });
      expect(await run('notification', 'update', id)).toMatchObject({
        revision: 4,
        changed: true,
      });
      expect(
        await db.query.notifications.findFirst({ where: { id } }),
      ).toMatchObject({ revision: 4, alertRevision: 4 });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 30000);

  async function signUp() {
    const response = await authCall('sign-up/email', {
      name: 'Notification test',
      email: `${randomUUID()}@notify.test`,
      password: 'Notify-test-password-93',
    });
    expect(response.status).toBe(200);
    return {
      cookie: cookies(response),
      token: ((await response.json()) as { token: string }).token,
    };
  }

  it('lets users and Runs manage delivery, and binds devices to sessions', async () => {
    const user = await signUp();
    const keyResponse = await authCall(
      'api-key/create',
      { name: 'Notification boundary test' },
      { cookie: user.cookie },
    );
    const key = ((await keyResponse.json()) as { key: string }).key;
    const runSession = randomUUID();
    const runId = randomUUID();
    await db.insert(schema.agentSessions).values({ id: runSession });
    await db.insert(schema.agentRuns).values({
      id: runId,
      sessionId: runSession,
      runnerId: 'notification-test-runner',
      providerId: 'fixture',
      modelId: 'fixture',
      input: { text: 'fixture' },
      leaseExpiresAt: new Date(Date.now() + 90_000),
    });
    const now = Math.floor(Date.now() / 1000);
    const jwt = await auth.api.signJWT({
      body: {
        payload: {
          sub: runId,
          sid: runSession,
          rnr: 'notification-test-runner',
          iat: now,
          exp: now + 90,
          jti: randomUUID(),
        },
      },
    });
    const device = {
      name: 'iPhone',
      platform: 'ios',
      apnsToken: 'ef'.repeat(32),
      apnsEnvironment: 'sandbox',
      e2eKeyId: 'device-key-1',
      e2eKey: randomBytes(32).toString('base64url'),
    };
    const errorCode = async (response: Response) =>
      errorFromJson(
        await response.json(),
        undefined,
        new ConnectError('Invalid error'),
      ).findDetails(PublicErrorSchema)[0]?.code;

    // API keys manage configuration but cannot register a device.
    const apiKey = { 'x-api-key': key };
    const created = await call('NotificationService/CreateChannel', {
      headers: apiKey,
      body: {
        name: 'Monitoring',
        kinds: { kinds: [{ kind: 'alert', name: 'Alert' }] },
      },
    });
    expect(created.status).toBe(200);
    const channelId = ((await created.json()) as { channel: { id: string } })
      .channel.id;
    const alert = { channelId, kind: 'alert', title: 'Disk full' };
    // Users send as a channel without its token; routing still applies.
    const sent = await call('NotificationService/SendNotification', {
      headers: apiKey,
      body: alert,
    });
    expect(sent.status).toBe(200);
    expect(await sent.json()).toMatchObject({
      notificationId: expect.any(String),
    });
    // Titles are limited after trimming, exactly like a token push.
    const padded = await call('NotificationService/SendNotification', {
      headers: apiKey,
      body: { ...alert, title: ` ${'a'.repeat(200)} ` },
    });
    expect(padded.status).toBe(200);
    const tooLong = await call('NotificationService/SendNotification', {
      headers: apiKey,
      body: { ...alert, title: 'a'.repeat(201) },
    });
    expect(tooLong.status).toBe(400);
    // Data at the 32 KiB Channel push limit fits even when escaping doubles
    // it inside data_json.
    const quotes = { blob: '"'.repeat(16_000) };
    expect(Buffer.byteLength(JSON.stringify(quotes))).toBeLessThan(32 * 1024);
    const largeData = await call('NotificationService/SendNotification', {
      headers: apiKey,
      body: { ...alert, dataJson: JSON.stringify(quotes) },
    });
    expect(largeData.status).toBe(200);
    // auto_open_url presence survives the RPC: unset follows url, false keeps
    // the notification page.
    const autoOpen = async (extra: Record<string, unknown>) => {
      const response = await call('NotificationService/SendNotification', {
        headers: apiKey,
        body: { ...alert, url: 'https://status.example.com/1', ...extra },
      });
      expect(response.status).toBe(200);
      const { notificationId } = (await response.json()) as {
        notificationId: string;
      };
      const detail = await call('NotificationService/GetNotification', {
        headers: apiKey,
        body: { id: notificationId },
      });
      return (
        (await detail.json()) as {
          notification: { summary: { autoOpenUrl?: boolean } };
        }
      ).notification.summary.autoOpenUrl;
    };
    expect(await autoOpen({})).toBe(true);
    expect(await autoOpen({ autoOpenUrl: false })).toBeFalsy();
    // Priority reaches the stored notification (0 is omitted in JSON);
    // Pushover's emergency 2 is rejected by the RPC contract.
    const priorityOf = async (extra: Record<string, unknown>) => {
      const response = await call('NotificationService/SendNotification', {
        headers: apiKey,
        body: { ...alert, ...extra },
      });
      expect(response.status).toBe(200);
      const { notificationId } = (await response.json()) as {
        notificationId: string;
      };
      const detail = await call('NotificationService/GetNotification', {
        headers: apiKey,
        body: { id: notificationId },
      });
      return (
        (await detail.json()) as {
          notification: { summary: { priority?: number } };
        }
      ).notification.summary.priority;
    };
    expect(await priorityOf({})).toBeUndefined();
    expect(await priorityOf({ priority: -2 })).toBe(-2);
    expect(await priorityOf({ priority: 1 })).toBe(1);
    for (const priority of [2, -3]) {
      const response = await call('NotificationService/SendNotification', {
        headers: apiKey,
        body: { ...alert, priority },
      });
      expect(response.status).toBe(400);
    }
    const undeclared = await call('NotificationService/SendNotification', {
      headers: apiKey,
      body: { ...alert, kind: 'other' },
    });
    expect(undeclared.status).toBe(400);
    // Exactly one recipient: a channel (needs a kind), a group or a
    // destination. Group and destination sends come from the caller.
    const { channelId: _, kind: __, ...message } = alert;
    for (const body of [
      message,
      { ...alert, groupId: 'g1' },
      { channelId, title: 'No kind' },
    ]) {
      const response = await call('NotificationService/SendNotification', {
        headers: apiKey,
        body,
      });
      expect(response.status).toBe(400);
    }
    const group = await call('NotificationService/CreateGroup', {
      headers: apiKey,
      body: { name: 'Pager' },
    });
    const groupId = ((await group.json()) as { group: { id: string } }).group
      .id;
    const toGroup = await call('NotificationService/SendNotification', {
      headers: apiKey,
      body: { ...message, groupId },
    });
    expect(toGroup.status).toBe(200);
    const { notificationId: direct } = (await toGroup.json()) as {
      notificationId: string;
    };
    const directDetail = await call('NotificationService/GetNotification', {
      headers: apiKey,
      body: { id: direct },
    });
    expect(
      ((await directDetail.json()) as { notification: { summary: unknown } })
        .notification.summary,
    ).toMatchObject({
      sourceType: 'user',
      sourceName: 'Notification test',
      kind: 'message',
    });
    const missingTarget = await call('NotificationService/SendNotification', {
      headers: apiKey,
      body: { ...message, destinationId: 'missing' },
    });
    expect(missingTarget.status).toBe(404);
    // Members edit and recall any notification by its id alone.
    const editDirect = await call('NotificationService/UpdateNotification', {
      headers: apiKey,
      body: { id: direct, title: 'Paged twice' },
    });
    expect(editDirect.status).toBe(200);
    expect(await editDirect.json()).toMatchObject({
      revision: 2,
      changed: true,
    });
    const recallDirect = await call('NotificationService/RecallNotification', {
      headers: apiKey,
      body: { id: direct },
    });
    expect(await recallDirect.json()).toMatchObject({
      revision: 3,
      changed: true,
    });
    const register = await call('NotificationService/RegisterDevice', {
      headers: apiKey,
      body: device,
    });
    expect(register.status).toBe(403);
    expect(await errorCode(register)).toBe('SESSION_REQUIRED');

    // Run credentials have the same authority as users: they read and change
    // configuration and send, as the platform Agent.
    const run = { authorization: `Bearer ${jwt.token}` };
    const runGroup = await call('NotificationService/CreateGroup', {
      headers: run,
      body: { name: 'Agents' },
    });
    expect(runGroup.status).toBe(200);
    const runGroupId = ((await runGroup.json()) as { group: { id: string } })
      .group.id;
    const runGroups = await call('NotificationService/ListGroups', {
      headers: run,
    });
    expect(
      ((await runGroups.json()) as { groups: { id: string }[] }).groups.map(
        (entry) => entry.id,
      ),
    ).toContain(runGroupId);
    const runChannelSend = await call('NotificationService/SendNotification', {
      headers: run,
      body: alert,
    });
    expect(runChannelSend.status).toBe(200);
    const agentSend = async () => {
      const response = await call('NotificationService/SendNotification', {
        headers: run,
        body: { ...message, groupId: runGroupId, dedupeKey: 'agent-1' },
      });
      expect(response.status).toBe(200);
      return (await response.json()) as {
        notificationId: string;
        deduplicated?: boolean;
      };
    };
    const agentFirst = await agentSend();
    // Platform sends dedupe by key like any other sender.
    expect(await agentSend()).toEqual({
      ...agentFirst,
      deduplicated: true,
    });
    const agentDetail = await call('NotificationService/GetNotification', {
      headers: run,
      body: { id: agentFirst.notificationId },
    });
    expect(
      ((await agentDetail.json()) as { notification: { summary: unknown } })
        .notification.summary,
    ).toMatchObject({ sourceType: 'platform', sourceName: 'Hatch Agent' });
    // A Run's send keeps its chat, so answers come back to the Agent there.
    expect(
      await db.query.notifications.findFirst({
        where: { id: agentFirst.notificationId },
        columns: { agentSessionId: true },
      }),
    ).toEqual({ agentSessionId: runSession });

    // A Run reads and moves the platform Agent's own read position.
    const runUnread = await call(
      'NotificationService/GetNotificationReadState',
      {
        headers: run,
        body: {},
      },
    );
    expect(runUnread.status).toBe(200);
    const runRead = await call('NotificationService/MarkNotificationsRead', {
      headers: run,
      body: { latest: true },
    });
    expect(runRead.status).toBe(200);
    expect(
      ((await runRead.json()) as { state: { unreadCount?: number } }).state
        .unreadCount,
    ).toBeUndefined();
    const userUnread = await call(
      'NotificationService/GetNotificationReadState',
      { headers: apiKey, body: {} },
    );
    expect(
      ((await userUnread.json()) as { state: { unreadCount?: number } }).state
        .unreadCount,
    ).toBeGreaterThan(0);

    // A Run asks a new question, adds a card and reads earlier versions.
    const channelNotification = (
      (await runChannelSend.json()) as { notificationId: string }
    ).notificationId;
    const runAsk = await call('NotificationService/UpdateNotification', {
      headers: run,
      body: {
        id: channelNotification,
        reply: {
          fields: [
            {
              id: 'merge',
              type: 'buttons',
              label: 'Merge?',
              options: [
                { id: 'merge', label: 'Merge' },
                { id: 'hold', label: 'Hold' },
              ],
            },
          ],
        },
        card: { status: { label: 'CI passed', tone: 'success' } },
      },
    });
    expect(runAsk.status).toBe(200);
    const runVersions = await call(
      'NotificationService/ListNotificationRevisions',
      { headers: run, body: { id: channelNotification } },
    );
    expect(
      ((await runVersions.json()) as { revisions: unknown[] }).revisions,
    ).toHaveLength(1);
    // Answers can only go to the Agent once a model can run them.
    const runAgentRoute = await call(
      'NotificationService/CreateResponseRoute',
      {
        headers: run,
        body: { sourceType: 'any', agent: true },
      },
    );
    expect(runAgentRoute.status).toBe(409);

    const runRecall = await call('NotificationService/RecallNotification', {
      headers: run,
      body: { id: agentFirst.notificationId },
    });
    expect(runRecall.status).toBe(200);
    // A device belongs to the native login session that registered it.
    const runRegister = await call('NotificationService/RegisterDevice', {
      headers: run,
      body: device,
    });
    expect(runRegister.status).toBe(403);
    expect(await errorCode(runRegister)).toBe('SESSION_REQUIRED');

    // Members delete any notification from history by its id.
    const deleteDirect = await call('NotificationService/DeleteNotification', {
      headers: apiKey,
      body: { id: direct },
    });
    expect(deleteDirect.status).toBe(200);
    const deletedDetail = await call('NotificationService/GetNotification', {
      headers: apiKey,
      body: { id: direct },
    });
    expect(deletedDetail.status).toBe(404);
    const deleteAgain = await call('NotificationService/DeleteNotification', {
      headers: apiKey,
      body: { id: direct },
    });
    expect(deleteAgain.status).toBe(404);
    // A Run deletes with the same authority.
    const runDelete = await call('NotificationService/DeleteNotification', {
      headers: run,
      body: { id: agentFirst.notificationId },
    });
    expect(runDelete.status).toBe(200);

    // A session registers its own device; revoking the session removes it.
    const session = { authorization: `Bearer ${user.token}` };
    const registered = await call('NotificationService/RegisterDevice', {
      headers: session,
      body: device,
    });
    expect(registered.status).toBe(200);
    const current = await call('NotificationService/GetCurrentDevice', {
      headers: session,
    });
    expect(
      ((await current.json()) as { destination?: { type: string } })
        .destination,
    ).toMatchObject({ type: 'device' });
    // APNs device tokens vary in length; simulators issue 128-byte ones.
    // Up to 256 bytes are accepted.
    for (const bytes of [128, 256]) {
      const longToken = await call('NotificationService/RegisterDevice', {
        headers: session,
        body: { ...device, apnsToken: 'ab'.repeat(bytes) },
      });
      expect(longToken.status).toBe(200);
    }
    const oversizedToken = await call('NotificationService/RegisterDevice', {
      headers: session,
      body: { ...device, apnsToken: 'ab'.repeat(256) + 'a' },
    });
    expect(oversizedToken.status).toBe(400);

    // An app that names no topic (every one up to 0.1.7) is the default
    // credential's; one that does needs a key of its own, which any
    // credential can add.
    const pushOf = async (response: Response) => {
      expect(response.status).toBe(200);
      return (
        (await response.json()) as {
          destination: { device: { topic: string; pushCredential: string } };
        }
      ).destination.device;
    };
    const registerApp = (extra: object) =>
      call('NotificationService/RegisterDevice', {
        headers: session,
        body: { ...device, ...extra },
      });
    expect(await pushOf(await registerApp({}))).toMatchObject({
      topic: 'app.hatch.mobile',
      pushCredential: 'ready',
    });
    const topic = 'com.example.todo';
    expect(await pushOf(await registerApp({ apnsTopic: topic }))).toMatchObject(
      { topic, pushCredential: 'no_credential' },
    );
    for (const apnsTopic of ['', 'a b', `${topic}.push-type.liveactivity`]) {
      expect((await registerApp({ apnsTopic })).status).toBe(400);
    }
    // An app made for one App names it; an App that is gone is NOT_FOUND.
    const noApp = await registerApp({ appId: 'no-such-app' });
    expect(noApp.status).toBe(404);
    expect(await errorCode(noApp)).toBe('NOT_FOUND');
    const p8 = () =>
      generateKeyPairSync('ec', { namedCurve: 'P-256' })
        .privateKey.export({ type: 'pkcs8', format: 'pem' })
        .toString();
    const apnsKey = {
      topic,
      teamId: 'TEAMTODO01',
      keyId: 'TODOKEY001',
      privateKey: p8(),
      sandbox: true,
    };
    const added = await call('NotificationService/CreateApnsCredential', {
      headers: run,
      body: apnsKey,
    });
    expect(added.status).toBe(200);
    const { credential } = (await added.json()) as {
      credential: { id: string };
    };
    expect(credential).toEqual({
      id: expect.any(String),
      topic,
      teamId: 'TEAMTODO01',
      keyId: 'TODOKEY001',
      sandbox: true,
      deviceCount: 1,
      devicesWithoutKey: 1,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    });
    const sandboxOnly = await call('NotificationService/CreateApnsCredential', {
      headers: run,
      body: { ...apnsKey, topic: `${topic}.two` },
    });
    const second = (await sandboxOnly.json()) as { credential: { id: string } };
    const list = async (body: object) =>
      (await (
        await call('NotificationService/ListApnsCredentials', {
          headers: run,
          body,
        })
      ).json()) as { credentials?: { id: string }[]; nextCursor?: string };
    const first = await list({ limit: 1 });
    expect(first.credentials).toEqual([credential]);
    const rest = await list({ limit: 1, cursor: first.nextCursor });
    expect(rest.credentials).toMatchObject([{ id: second.credential.id }]);
    expect(rest.nextCursor).toBeUndefined();
    const again = await call('NotificationService/CreateApnsCredential', {
      headers: apiKey,
      body: apnsKey,
    });
    expect(again.status).toBe(409);
    const nowhere = await call('NotificationService/CreateApnsCredential', {
      headers: apiKey,
      body: { ...apnsKey, sandbox: false },
    });
    expect(nowhere.status).toBe(400);
    const replaced = await call('NotificationService/ReplaceApnsCredential', {
      headers: apiKey,
      body: { id: credential.id, keyId: 'TODOKEY002', privateKey: p8() },
    });
    expect(await replaced.json()).toMatchObject({
      credential: { teamId: 'TEAMTODO01', keyId: 'TODOKEY002', sandbox: true },
    });
    const removed = await call('NotificationService/DeleteApnsCredential', {
      headers: apiKey,
      body: { id: credential.id },
    });
    expect(await removed.json()).toEqual({ devicesWithoutKey: 1 });
    const gone = await call('NotificationService/DeleteApnsCredential', {
      headers: apiKey,
      body: { id: credential.id },
    });
    expect(gone.status).toBe(404);

    await authCall('sign-out', {}, { cookie: user.cookie });
    const after = await call('NotificationService/ListDestinations', {
      headers: apiKey,
    });
    expect(
      ((await after.json()) as { destinations?: unknown[] }).destinations ?? [],
    ).toEqual([]);
  });
});

describe('notification content over the RPC', () => {
  type Dto = {
    title?: string;
    body?: string;
    format?: string;
    summary?: string;
    markdown?: string;
    contentJson?: string;
    text?: string;
    flag?: string;
    icon?: string;
    cardStatus?: { label: string; tone?: string };
  };
  const json = async <T>(response: Response) => {
    expect(response.status).toBe(200);
    return (await response.json()) as T;
  };

  it('carries each format as its own fields, in versions too', async () => {
    const { channel } = await json<{ channel: { id: string } }>(
      await call('NotificationService/CreateChannel', {
        body: {
          name: 'CI',
          kinds: { kinds: [{ kind: 'pr', name: 'Pull request' }] },
        },
      }),
    );
    const sent = async (body: Record<string, unknown>) =>
      (
        await json<{ notificationId: string }>(
          await call('NotificationService/SendNotification', {
            body: { channelId: channel.id, kind: 'pr', ...body },
          }),
        )
      ).notificationId;
    const get = async (id: string) =>
      (
        await json<{ notification: { summary: Dto } }>(
          await call('NotificationService/GetNotification', { body: { id } }),
        )
      ).notification.summary;

    const card = await sent({
      summary: 'CI failed on PR #261',
      cardMarkup:
        '<Card icon="pr" status="CI failed" tone="danger" flag="Urgent"><Title>PR #261</Title><Progress label="Checks" value="12 / 14" percent="86" tone="danger" /></Card>',
    });
    const cardDto = await get(card);
    expect(cardDto).toMatchObject({
      format: 'card',
      summary: 'CI failed on PR #261',
      text: 'CI failed · Urgent\nPR #261\nChecks: 12 / 14',
      flag: 'Urgent',
      icon: 'pr',
      cardStatus: { label: 'CI failed', tone: 'danger' },
    });
    // Title and body belong to text notifications; there is no #319 card.
    expect(cardDto).not.toHaveProperty('title');
    expect(cardDto).not.toHaveProperty('body');
    expect(cardDto).not.toHaveProperty('card');
    expect(JSON.parse(cardDto.contentJson!)).toMatchObject({
      type: 'Card',
      children: [{ type: 'Title' }, { type: 'Progress' }],
    });

    const markdown = await get(
      await sent({
        summary: 'v12 released',
        markdown: '## v12\n\n- faster cold start',
      }),
    );
    expect(markdown).toMatchObject({
      format: 'markdown',
      summary: 'v12 released',
      text: 'v12\n- faster cold start',
      markdown: '## v12\n\n- faster cold start',
    });
    expect(markdown).not.toHaveProperty('title');

    // An edit to text keeps the card it replaced as a card version.
    await json(
      await call('NotificationService/UpdateNotification', {
        body: { id: card, title: 'CI passed', body: 'All green', silent: true },
      }),
    );
    const { revisions } = await json<{ revisions: Dto[] }>(
      await call('NotificationService/ListNotificationRevisions', {
        body: { id: card },
      }),
    );
    expect(revisions[0]).toMatchObject({
      format: 'card',
      summary: 'CI failed on PR #261',
      cardStatus: { label: 'CI failed', tone: 'danger' },
    });
    expect(revisions[0]).not.toHaveProperty('title');
    expect(await get(card)).toMatchObject({
      format: 'text',
      title: 'CI passed',
      body: 'All green',
    });
    // The card's summary named the card, so the text has none.
    expect(await get(card)).not.toHaveProperty('summary');
  });
});

describe('the session that changes the password', () => {
  const email = `${randomUUID()}@mobile.test`;
  let password = 'Mobile-test-password-93';
  const signedIn = async (credential: Record<string, string>) =>
    (await auth.api.getSession({ headers: new Headers(credential) }))?.session
      .id;
  const change = async (credential: Record<string, string>, next: string) => {
    const response = await call('AccountService/ChangePassword', {
      cookieOnly: true,
      headers: { origin, ...credential },
      body: { currentPassword: password, newPassword: next },
    });
    if (response.ok) password = next;
    return response;
  };
  const signIn = async () => {
    const response = await authCall('sign-in/email', { email, password });
    expect(response.status).toBe(200);
    const { token: bearer } = (await response.json()) as { token: string };
    return { cookie: cookies(response), bearer };
  };
  beforeAll(async () => {
    const response = await authCall('sign-up/email', {
      name: 'Browser',
      email,
      password,
    });
    if (!response.ok) throw new Error('Test sign-up failed');
  });

  it('gets a new cookie in a browser, so a copy of the old one is worthless', async () => {
    const { cookie: old, bearer } = await signIn();
    const id = (await signedIn({ cookie: old }))!;
    const refused = await change({ cookie: old }, 'short');
    expect(refused.status).toBe(400);
    expect(refused.headers.has('set-cookie')).toBe(false);
    expect(await signedIn({ cookie: old })).toBe(id);

    const response = await change({ cookie: old }, 'Browser-password-94');
    expect(response.status).toBe(200);
    const renewed = cookies(response);
    // It replaces the one the sign-in set: the same name, path and flags.
    expect(renewed.split('=')[0]).toBe(old.split('=')[0]);
    expect(response.headers.get('set-cookie')).toMatch(
      /; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/,
    );
    // The same session, with what is registered for it.
    expect(await signedIn({ cookie: renewed })).toBe(id);
    expect(await signedIn({ cookie: old })).toBeUndefined();
    expect(await signedIn({ authorization: `Bearer ${bearer}` })).toBe(
      undefined,
    );
  });

  it('keeps its token in an app and the CLI, which have no cookie', async () => {
    const { bearer } = await signIn();
    const credential = { authorization: `Bearer ${bearer}` };
    const id = await signedIn(credential);
    const response = await change(credential, 'Native-password-95');
    expect(response.status).toBe(200);
    expect(response.headers.has('set-cookie')).toBe(false);
    expect(await signedIn(credential)).toBe(id);
  });
});
