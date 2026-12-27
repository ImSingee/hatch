/**
 * Native capability grants: open to every credential type (a Run's grant is
 * the platform Agent's), limited to what the live deployment declares, read
 * by shells through GetApp, and deleted with the App.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
vi.stubEnv('SECRET', 'native-grants-test-secret-at-least-32-characters');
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

async function call(method: string, body: unknown = {}) {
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
async function failure(method: string, body: unknown) {
  const { status, data } = await call(method, body);
  expect(status).toBeGreaterThanOrEqual(400);
  return (data.details as { debug?: { code?: string } }[] | undefined)?.[0]
    ?.debug?.code;
}

type Capability = {
  capability: string;
  state: string;
  sensitive?: boolean;
  grant?: {
    params?: { name: string; values: string[] }[];
    effectiveParams?: { name: string; values: string[] }[];
    grantedBy: string;
    grantedByName?: string;
  };
};

async function capabilities(): Promise<Capability[]> {
  const { data } = await call('ListNativeGrants', { id: 'tracker' });
  return data.grants.capabilities ?? [];
}

/** What shells receive: GetApp's `frontend.nativeGrants`. */
async function shellGrants() {
  const { status, data } = await call('GetApp', { id: 'tracker' });
  expect({ status, data }).toMatchObject({ status: 200 });
  return data.resource.view.frontend.nativeGrants;
}

const nativeManifest = (native: unknown[]) => ({
  id: 'app-tracker',
  name: 'Tracker',
  description: '',
  backendMode: 'serverless',
  capabilities: { frontend: true },
  app: { url: '/api/app/app-tracker/app/', runtime: 'native', native },
  widgets: [],
  cron: [],
});

let version = 0;
async function deployment(id: string, manifest: unknown) {
  version += 1;
  await db.insert(schema.deployments).values({
    id,
    appId: 'app-tracker',
    version,
    status: 'deployed',
    compatibilityVersion: 2,
    manifestNormalized: manifest as never,
  });
}

async function makeLive(id: string) {
  const { eq } = await import('drizzle-orm');
  await db
    .update(schema.apps)
    .set({ currentDeploymentId: id })
    .where(eq(schema.apps.id, 'app-tracker'));
}

beforeEach(async () => {
  fixture.credential = CREDENTIALS.session;
  await db.delete(schema.apps);
  await db.delete(schema.user);
  await db.insert(schema.user).values({
    ...user,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await db.insert(schema.apps).values({
    id: 'app-tracker',
    slug: 'tracker',
    name: 'Tracker',
    status: 'deployed',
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
  await deployment(
    'd1',
    nativeManifest([
      { id: 'health', params: { read: ['sleep', 'steps'] } },
      { id: 'media', params: {} },
      { id: 'widget', params: {} },
    ]),
  );
  await makeLive('d1');
});
afterAll(async () => {
  await db.$client.close();
  vi.unstubAllEnvs();
});

describe('native capability grants', () => {
  it.each(Object.keys(CREDENTIALS))(
    'lets a %s grant, recording a Run as the platform Agent',
    async (credential) => {
      fixture.credential = CREDENTIALS[credential];
      const { status } = await call('GrantNativeCapability', {
        id: 'tracker',
        capability: 'health',
      });
      expect(status).toBe(200);
      const health = (await capabilities()).find(
        (entry) => entry.capability === 'health',
      );
      expect(health).toMatchObject({
        state: 'granted',
        sensitive: true,
        grant: {
          effectiveParams: [{ name: 'read', values: ['sleep', 'steps'] }],
          grantedBy: credential === 'run' ? 'agent' : 'u1',
        },
      });
      expect(health?.grant?.grantedByName).toBe(
        credential === 'run' ? undefined : 'Owner',
      );
    },
  );

  it('grants only what the live deployment declares', async () => {
    expect(
      await failure('GrantNativeCapability', {
        id: 'tracker',
        capability: 'alarm',
      }),
    ).toBe('NATIVE_CAPABILITY_NOT_DECLARED');
    expect(
      await failure('GrantNativeCapability', {
        id: 'tracker',
        capability: 'camera',
      }),
    ).toBe('NATIVE_CAPABILITY_UNKNOWN');
    for (const params of [
      [{ name: 'read', values: ['heart-rate'] }],
      [{ name: 'read', values: ['no-such-type'] }],
      [{ name: 'format', values: ['raw'] }],
      // Health of no type at all would be a grant of nothing.
      [],
    ])
      expect(
        await failure('GrantNativeCapability', {
          id: 'tracker',
          capability: 'health',
          params: { params },
        }),
      ).toBe('NATIVE_CAPABILITY_PARAMS_NOT_DECLARED');
    // `media` declares no capture: granting the camera is beyond it.
    expect(
      await failure('GrantNativeCapability', {
        id: 'tracker',
        capability: 'media',
        params: { params: [{ name: 'capture', values: ['camera'] }] },
      }),
    ).toBe('NATIVE_CAPABILITY_PARAMS_NOT_DECLARED');
    expect(await shellGrants()).toEqual([]);
  });

  it('reads an App whose stored declaration and grant name a dropped capability', async () => {
    await deployment(
      'd2',
      nativeManifest([
        { id: 'shortcut', params: {} },
        { id: 'widget', params: {} },
      ]),
    );
    await makeLive('d2');
    await db.insert(schema.appNativeGrants).values(
      ['shortcut', 'widget'].map((capability) => ({
        appId: 'app-tracker',
        capability,
        params: {},
        grantedBy: 'agent',
      })),
    );
    expect(await shellGrants()).toEqual([
      expect.objectContaining({ capability: 'widget' }),
    ]);
    expect((await capabilities()).map((entry) => entry.capability)).toEqual([
      'widget',
    ]);
  });

  it('gives shells the granted, declared capabilities and params only', async () => {
    await call('GrantNativeCapability', {
      id: 'tracker',
      capability: 'health',
      params: { params: [{ name: 'read', values: ['steps'] }] },
    });
    await call('GrantNativeCapability', { id: 'tracker', capability: 'media' });
    expect(await shellGrants()).toEqual([
      { capability: 'health', params: { read: ['steps'] } },
      { capability: 'media', params: {} },
    ]);
    const states = Object.fromEntries(
      (await capabilities()).map((entry) => [entry.capability, entry.state]),
    );
    expect(states).toEqual({
      health: 'granted',
      media: 'granted',
      widget: 'ungranted',
    });

    // A deployment that stops declaring health and narrows nothing else
    // leaves the grant stored but out of effect; going back restores it.
    await deployment('d2', nativeManifest([{ id: 'media', params: {} }]));
    await makeLive('d2');
    expect(await shellGrants()).toEqual([{ capability: 'media', params: {} }]);
    expect(
      (await capabilities()).find((entry) => entry.capability === 'health')
        ?.state,
    ).toBe('undeclared');
    await makeLive('d1');
    expect(await shellGrants()).toEqual([
      { capability: 'health', params: { read: ['steps'] } },
      { capability: 'media', params: {} },
    ]);

    // Revoking takes it away; revoking again changes nothing.
    for (let i = 0; i < 2; i += 1)
      expect(
        (
          await call('RevokeNativeCapability', {
            id: 'tracker',
            capability: 'health',
          })
        ).status,
      ).toBe(200);
    expect(await shellGrants()).toEqual([{ capability: 'media', params: {} }]);
  });

  it('takes a grant out of effect when none of its param values are declared', async () => {
    await call('GrantNativeCapability', {
      id: 'tracker',
      capability: 'health',
      params: { params: [{ name: 'read', values: ['steps'] }] },
    });
    // The next deployment still declares health, with other data types:
    // the shell must not get health with none.
    await deployment(
      'd2',
      nativeManifest([
        { id: 'health', params: { read: ['sleep'] } },
        { id: 'media', params: { capture: ['camera'] } },
      ]),
    );
    await makeLive('d2');
    expect(await shellGrants()).toEqual([]);
    expect(
      (await capabilities()).find((entry) => entry.capability === 'health'),
    ).toMatchObject({
      state: 'lapsed',
      grant: { params: [{ name: 'read', values: ['steps'] }] },
    });
    // A grant that names no values is a grant without them, still in effect.
    await call('GrantNativeCapability', {
      id: 'tracker',
      capability: 'media',
      params: { params: [] },
    });
    expect(await shellGrants()).toEqual([{ capability: 'media', params: {} }]);
  });

  it('keeps the lesser access when a deployment gives up a value for more', async () => {
    const open = { id: 'device-http', params: { access: ['open'] } } as const;
    await deployment('d2', nativeManifest([open]));
    await makeLive('d2');
    await call('GrantNativeCapability', {
      id: 'tracker',
      capability: 'device-http',
    });
    expect(await shellGrants()).toEqual([
      { capability: 'device-http', params: { access: ['open'] } },
    ]);
    await deployment('d3', nativeManifest([{ id: 'device-http', params: {} }]));
    await makeLive('d3');
    expect(await shellGrants()).toEqual([
      { capability: 'device-http', params: {} },
    ]);
    expect(
      (await capabilities()).find(
        (entry) => entry.capability === 'device-http',
      ),
    ).toMatchObject({ state: 'granted' });
  });

  it('refuses a param named like an object prototype key', async () => {
    for (const name of ['__proto__', 'constructor'])
      expect(
        await failure('GrantNativeCapability', {
          id: 'tracker',
          capability: 'health',
          params: { params: [{ name, values: ['steps'] }] },
        }),
      ).toBe('NATIVE_CAPABILITY_PARAMS_NOT_DECLARED');
    expect(await db.query.appNativeGrants.findMany()).toEqual([]);
  });

  it('refuses a web frontend and deletes grants with the App', async () => {
    await call('GrantNativeCapability', {
      id: 'tracker',
      capability: 'widget',
    });
    expect(await db.query.appNativeGrants.findMany()).toHaveLength(1);

    await deployment('d3', {
      ...nativeManifest([]),
      app: { url: '/api/app/app-tracker/app/' },
    });
    await makeLive('d3');
    expect(
      await failure('GrantNativeCapability', {
        id: 'tracker',
        capability: 'widget',
      }),
    ).toBe('APP_NOT_NATIVE');
    expect(await shellGrants()).toEqual([]);

    // Deleting an App ends by deleting its row (`deleteApp`); the grants
    // go with it.
    const { eq } = await import('drizzle-orm');
    await db.delete(schema.apps).where(eq(schema.apps.id, 'app-tracker'));
    expect(await db.query.appNativeGrants.findMany()).toEqual([]);
  });
});
