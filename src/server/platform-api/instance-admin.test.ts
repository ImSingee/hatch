/**
 * Instance administration RPCs (users, sign-up, Tailscale, models, what the
 * notification settings refuse): the services behind the Web UI's settings, for
 * every credential, never anonymous.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicApiContext } from './auth';
import type { TailscaleConfig } from '~/tailscale';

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
vi.stubEnv('SECRET', 'instance-admin-test-secret-at-least-32-characters');
vi.stubEnv('APP_URL', 'https://hatch.example.test');

const { db, schema } = await import('~/db');
const { handlePlatformApiRequest } = await import('./http');
const { TailscaleManager } = await import('~server/tailscale-manager');

const user = { id: 'u1', email: 'owner@example.test', name: 'Owner' };
const other = { id: 'u2', email: 'other@example.test', name: 'Other' };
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
/** A Run no user prompted: it acts for nobody. */
const UNPROMPTED = {
  run: { runId: 'r2', sessionId: 'as2', runnerId: 'rn1' },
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

beforeEach(async () => {
  fixture.credential = CREDENTIALS.session;
  await db.delete(schema.agentSessions);
  await db.delete(schema.user);
  await db.delete(schema.platformConfig);
  await db.insert(schema.user).values([
    { ...user, createdAt: new Date('2026-01-01T00:00:00Z') },
    { ...other, createdAt: new Date('2026-02-01T00:00:00Z') },
  ]);
  await db.insert(schema.agentSessions).values([
    { id: 'as1', title: 'Chat' },
    { id: 'as2', title: 'Automatic' },
  ]);
  const run = {
    status: 'running',
    providerId: 'p1',
    modelId: 'm1',
    input: { text: 'hi' },
  } as const;
  await db.insert(schema.agentRuns).values([
    { ...run, id: 'r1', sessionId: 'as1', userId: user.id },
    { ...run, id: 'r2', sessionId: 'as2', userId: null },
  ]);
});

it('answers nobody without a credential', async () => {
  fixture.credential = undefined;
  for (const method of [
    'UserService/ListUsers',
    'UserService/GetSignupSettings',
    'TailscaleService/GetTailscaleStatus',
    'TailscaleService/DisconnectTailscale',
  ])
    expect((await call(method)).status).toBe(401);
});

describe('users', () => {
  const ids = async () =>
    (await db.query.user.findMany({ orderBy: { id: 'asc' } })).map(
      (row) => row.id,
    );

  it.each(Object.keys(CREDENTIALS))(
    'lists and deletes accounts with a %s credential, never its own',
    async (type) => {
      fixture.credential = CREDENTIALS[type];
      const first = await call('UserService/ListUsers', { limit: 1 });
      expect(first.data).toMatchObject({
        users: [{ id: 'u1', email: user.email }],
        currentUserId: 'u1',
      });
      const second = await call('UserService/ListUsers', {
        limit: 1,
        cursor: first.data.nextCursor,
      });
      expect(second.data.users[0].id).toBe('u2');
      expect(second.data.nextCursor).toBeUndefined();

      expect((await call('UserService/DeleteUser', { id: 'u1' })).status).toBe(
        400,
      );
      expect((await call('UserService/DeleteUser', { id: 'x' })).status).toBe(
        404,
      );
      expect(await ids()).toEqual(['u1', 'u2']);
      expect((await call('UserService/DeleteUser', { id: 'u2' })).status).toBe(
        200,
      );
      expect(await ids()).toEqual(['u1']);
    },
  );

  it('keeps the last account from a Run no user prompted', async () => {
    fixture.credential = UNPROMPTED;
    const listed = await call('UserService/ListUsers');
    expect(listed.data.currentUserId).toBeUndefined();
    await call('UserService/DeleteUser', { id: 'u2' });
    expect((await call('UserService/DeleteUser', { id: 'u1' })).status).toBe(
      400,
    );
    expect(await ids()).toEqual(['u1']);
  });

  it.each(Object.keys(CREDENTIALS))(
    'opens and closes sign-up with a %s credential',
    async (type) => {
      fixture.credential = CREDENTIALS[type];
      for (const allowSignup of [true, false]) {
        await call('UserService/UpdateSignupSettings', { allowSignup });
        const { data } = await call('UserService/GetSignupSettings');
        expect(data.settings.allowSignup ?? false).toBe(allowSignup);
      }
      await call('UserService/UpdateSignupSettings', { allowSignup: true });
      // Left out is not "closed".
      expect((await call('UserService/UpdateSignupSettings')).status).toBe(400);
      expect(
        (await call('UserService/GetSignupSettings')).data.settings.allowSignup,
      ).toBe(true);
    },
  );
});

describe('models', () => {
  it('moves a model to another kind in the same change as its other fields', async () => {
    const { data } = await call('ProviderService/CreateProvider', {
      name: 'Example',
      apiType: 'openai-responses',
      baseUrl: 'https://models.example.test/v1',
      apiKey: 'sk-example',
      models: [{ modelId: 'draw-1' }, { modelId: 'talk-1' }],
    });
    const [draw, talk] = data.provider.models;
    const update = (body: object) => call('ModelService/UpdateModel', body);

    expect(
      await update({ id: draw.id, kind: 'image', description: 'Icons' }),
    ).toMatchObject({
      status: 200,
      data: { model: { id: draw.id, kind: 'image', description: 'Icons' } },
    });
    // What an image model has none of changes nothing at all.
    expect(
      await update({ id: talk.id, kind: 'image', maxTokens: 100 }),
    ).toMatchObject({ status: 400 });
    expect(
      await update({ id: talk.id, kind: 'image', modelId: 'draw-1' }),
    ).toMatchObject({
      status: 409,
      data: {
        details: expect.arrayContaining([
          expect.objectContaining({
            debug: expect.objectContaining({ code: 'PROVIDER_MODEL_EXISTS' }),
          }),
        ]),
      },
    });
    const models = await call('ModelService/ListModels', {
      providerId: data.provider.id,
      kind: 'chat',
    });
    expect(models.data.models).toMatchObject([{ id: talk.id }]);
    // Without a name it is called what it is after the change.
    await update({ id: talk.id, name: 'Talker' });
    expect(
      await update({ id: talk.id, modelId: 'talk-2', name: '' }),
    ).toMatchObject({
      status: 200,
      data: { model: { modelId: 'talk-2', name: 'talk-2' } },
    });
  });
});

describe('Tailscale', () => {
  const KEY = 'tskey-auth-test-only';
  let dir: string;
  let config: TailscaleConfig;

  /** The real manager with a stand-in for the Tailscale program. */
  const install = (binary: string, Manager = TailscaleManager) => {
    globalThis.hatchTailscaleManager = new Manager({
      binary,
      stateDir: path.join(dir, 'state'),
      port: 3700,
      load: async () => config,
      save: async (value) => {
        config = value;
      },
    });
  };

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'hatch-tailscale-rpc-'));
    config = { enabled: false, hostname: 'hatch' };
    const binary = path.join(dir, 'helper');
    await writeFile(
      binary,
      `#!/usr/bin/env node
const fs = require('node:fs');
process.stdin.on('data', (chunk) => fs.writeFileSync(${JSON.stringify(path.join(dir, 'input'))}, chunk));
process.stdin.on('end', () => process.exit());
console.log(JSON.stringify({ state: 'connected', origin: 'https://hatch.example.ts.net', loginUrl: '', message: '', dns: { magicDnsEnabled: true, httpsCertificatesEnabled: null } }));
`,
      { mode: 0o700 },
    );
    install(binary);
  });
  afterEach(async () => {
    await globalThis.hatchTailscaleManager?.shutdown();
    globalThis.hatchTailscaleManager = undefined;
    await rm(dir, { recursive: true, force: true });
  });

  it.each(Object.keys(CREDENTIALS))(
    'connects and disconnects with a %s credential, without giving the key back',
    async (type) => {
      fixture.credential = CREDENTIALS[type];
      const answers = [
        await call('TailscaleService/ConnectTailscale', {
          hostname: 'desk',
          authKey: KEY,
        }),
      ];
      await vi.waitFor(async () => {
        const answer = await call('TailscaleService/GetTailscaleStatus');
        answers.push(answer);
        expect(answer.data.status).toEqual({
          enabled: true,
          hostname: 'desk',
          available: true,
          state: 'connected',
          origin: 'https://hatch.example.ts.net',
          // The certificates setting is unknown, not off.
          magicDnsEnabled: true,
        });
      });
      await vi.waitFor(async () =>
        expect(await readFile(path.join(dir, 'input'), 'utf8')).toContain(KEY),
      );
      answers.push(await call('TailscaleService/DisconnectTailscale'));
      // The device name stays for the next connection.
      expect(config).toEqual({ enabled: false, hostname: 'desk' });
      expect(answers.at(-1)?.data.status.state).toBe('disconnected');
      expect(JSON.stringify(answers)).not.toContain(KEY);
    },
  );

  it.each([
    [{ code: 'tailscale.status.authKeyRejected' }, 'auth-key-rejected'],
    [
      { https: { phase: 'certificate-delayed', retryAt: null } },
      'certificate-delayed',
    ],
    [
      { dns: { magicDnsEnabled: null, httpsCertificatesEnabled: null } },
      'magic-dns-unknown',
    ],
    // One of another version of the program.
    [{}, undefined],
  ])('names the problem of %j', async (said, problem) => {
    fixture.credential = CREDENTIALS.session;
    const binary = path.join(dir, 'helper');
    await writeFile(
      binary,
      `#!/usr/bin/env node
process.stdin.on('end', () => process.exit()).resume();
console.log(${JSON.stringify(
        JSON.stringify({
          state: 'error',
          origin: '',
          loginUrl: '',
          message: 'No.',
          ...said,
        }),
      )});
`,
      { mode: 0o700 },
    );
    await call('TailscaleService/ConnectTailscale');
    await vi.waitFor(async () => {
      const { status } = (await call('TailscaleService/GetTailscaleStatus'))
        .data;
      expect(status.state).toBe('error');
      expect(status.message).toBe('No.');
      expect(status.problem).toBe(problem);
    });
  });

  it('refuses bad settings without repeating them, and changes nothing', async () => {
    for (const body of [
      { hostname: 'Not A Name' },
      { hostname: '' },
      { authKey: `${KEY} with spaces` },
      { authKey: '' },
    ]) {
      const refused = await call('TailscaleService/ConnectTailscale', body);
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.data)).not.toContain(KEY);
    }
    expect(config).toEqual({ enabled: false, hostname: 'hatch' });
  });

  it('says so when the instance has no Tailscale program', async () => {
    // The production build has two copies of the server modules, and the one
    // that starts the platform creates the manager: its error classes are not
    // the ones the RPC layer knows.
    vi.resetModules();
    const otherCopy = await import('~server/tailscale-manager');
    install(path.join(dir, 'missing'), otherCopy.TailscaleManager);
    const refused = await call('TailscaleService/ConnectTailscale');
    expect(JSON.stringify(refused.data.details)).toContain(
      'TAILSCALE_UNAVAILABLE',
    );
    expect(config.enabled).toBe(false);
  });
});

describe('notification settings', () => {
  it('says why it refuses what a client could not know', async () => {
    await db.delete(schema.agentProviders);
    const reason = async (method: string, body: object) => {
      const { status, data } = await call(
        `NotificationService/${method}`,
        body,
      );
      return { status, code: data.details?.[0]?.debug?.code };
    };
    expect(
      await reason('CreateResponseRoute', { sourceType: 'any', agent: true }),
    ).toEqual({ status: 409, code: 'NOTIFICATION_AGENT_NO_MODEL' });
    expect(
      await reason('CreateApnsCredential', {
        topic: 'com.example.todo',
        teamId: 'TEAM000001',
        keyId: 'KEY0000001',
        privateKey: 'not a key',
        production: true,
      }),
    ).toEqual({ status: 400, code: 'APNS_KEY_INVALID' });
    // The user turned push off in the phone's app.
    await db.insert(schema.session).values({
      id: 'phone',
      token: 'phone',
      userId: user.id,
      expiresAt: new Date(Date.now() + 60_000),
    });
    await db.insert(schema.notificationDestinations).values({
      id: 'd1',
      type: 'device',
      name: 'Phone',
      sessionId: 'phone',
      userId: user.id,
      platform: 'ios',
      apnsToken: 'token',
      apnsEnvironment: 'production',
      e2eKeyId: 'key',
      e2eKeyCiphertext: 'key',
      enabled: false,
      disabledReason: 'device',
    });
    expect(
      await reason('UpdateDestination', { id: 'd1', enabled: true }),
    ).toEqual({ status: 409, code: 'NOTIFICATION_DEVICE_PUSH_OFF' });
  });
});
