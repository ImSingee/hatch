/**
 * `AppService/ListAppActions`: what Apps offer in Siri, Shortcuts and behind
 * the client's icon, as a client or the CLI reads it, from a deployment
 * stored in PostgreSQL.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import type { PublicApiContext } from './auth';

vi.mock('~/db', async () => {
  const { createTestDb } = await import('~/db/test-db');
  return createTestDb();
});
vi.mock('./auth', () => ({
  authenticatePublicApi: async () =>
    ({
      run: { runId: 'r1', sessionId: 'as1', runnerId: 'rn1' },
    }) as PublicApiContext,
}));
vi.stubEnv('SECRET', 'app-actions-test-secret-at-least-32-characters');
vi.stubEnv('APP_URL', 'https://hatch.example.test');

const { db, schema } = await import('~/db');
const { normalizeManifest, parseSourceManifest } =
  await import('../apps/manifest');
const { handlePlatformApiRequest } = await import('./http');

async function list(body: object = {}) {
  const response = await handlePlatformApiRequest(
    new Request(
      'https://hatch.example.test/api/rpc/hatch.platform.v1.AppService/ListAppActions',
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
  expect(response.status).toBe(200);
  return (await response.json()) as {
    apps?: { appId: string; actions: { name: string }[] }[];
    nextCursor?: string;
  };
}
const ids = async (body?: object) =>
  ((await list(body)).apps ?? []).map((app) => app.appId);

async function deploy(id: string, appId: string, actions: object) {
  const manifest = normalizeManifest(
    parseSourceManifest({
      id: appId,
      name: appId,
      capabilities: { frontend: true },
      app: {
        entry: 'app/main.tsx',
        runtime: 'native',
        native: ['actions'],
        actions,
      },
    }),
  );
  await db.insert(schema.deployments).values({
    id,
    appId,
    version: Number(id.at(-1)),
    status: 'deployed',
    manifestNormalized: manifest as never,
  });
}
const live = (appId: string, deployment: string) =>
  db
    .update(schema.apps)
    .set({ currentDeploymentId: deployment })
    .where(eq(schema.apps.id, appId));
const grant = (appId: string) =>
  db
    .insert(schema.appNativeGrants)
    .values({ appId, capability: 'actions', grantedBy: 'agent' });

const water = {
  // PostgreSQL would return the shorter names first.
  'log-water': {
    title: 'Log water',
    icon: 'droplet',
    inputs: {
      millilitres: { type: 'number', title: 'Amount', default: 0 },
      drink: {
        type: 'choice',
        title: 'Drink',
        ask: 'What did you drink?',
        options: ['Water', 'Tea'],
      },
      at: { type: 'date', title: 'Time', default: 'now' },
    },
  },
  next: { title: 'When do I water next?' },
};

beforeEach(async () => {
  await db.delete(schema.apps);
  await db.insert(schema.apps).values(
    ['garden', 'plants'].map((id) => ({
      id,
      slug: `my-${id}`,
      name: id,
      workdir: `/tmp/${id}`,
      status: 'deployed' as const,
    })),
  );
  await deploy('d1', 'garden', water);
  await deploy('d2', 'plants', { next: { title: 'Next' } });
  await live('garden', 'd1');
  await live('plants', 'd2');
});
afterAll(() => vi.unstubAllEnvs());

it('gives the actions as declared, in their order', async () => {
  expect(await list()).toEqual({});
  await grant('garden');
  expect(await list({ id: 'my-garden' })).toEqual({
    apps: [
      {
        appId: 'garden',
        slug: 'my-garden',
        name: 'garden',
        actions: [
          {
            name: 'log-water',
            title: 'Log water',
            icon: 'droplet',
            inputs: [
              {
                name: 'millilitres',
                type: 'number',
                title: 'Amount',
                defaultValue: 0,
              },
              {
                name: 'drink',
                type: 'choice',
                title: 'Drink',
                ask: 'What did you drink?',
                options: ['Water', 'Tea'],
              },
              {
                name: 'at',
                type: 'date',
                title: 'Time',
                defaultValue: 'now',
              },
            ],
          },
          { name: 'next', title: 'When do I water next?' },
        ],
      },
    ],
  });
});

it('follows the grant, the live deployment and the archive', async () => {
  await grant('garden');
  await grant('plants');
  expect(await ids()).toEqual(['garden', 'plants']);

  await deploy('d3', 'garden', { next: { title: 'Next' } });
  await live('garden', 'd3');
  const names = async () =>
    (await list({ id: 'garden' })).apps?.[0].actions.map((a) => a.name);
  expect(await names()).toEqual(['next']);
  await live('garden', 'd1');
  expect(await names()).toEqual(['log-water', 'next']);

  // Declares the capability and no action.
  await deploy('d4', 'garden', {});
  await live('garden', 'd4');
  expect(await ids()).toEqual(['plants']);
  await live('garden', 'd1');

  await db
    .update(schema.apps)
    .set({ status: 'archived' })
    .where(eq(schema.apps.id, 'plants'));
  expect(await ids()).toEqual(['garden']);
  await db
    .delete(schema.appNativeGrants)
    .where(eq(schema.appNativeGrants.appId, 'garden'));
  expect(await ids()).toEqual([]);
});

it('pages by App, also past one that left the list meanwhile', async () => {
  await grant('garden');
  await grant('plants');
  const first = await list({ limit: 1 });
  expect(first.apps?.map((app) => app.appId)).toEqual(['garden']);
  expect(first.nextCursor).toBe('garden');
  await db
    .delete(schema.appNativeGrants)
    .where(eq(schema.appNativeGrants.appId, 'garden'));
  const second = await list({ limit: 1, cursor: first.nextCursor });
  expect(second.apps?.map((app) => app.appId)).toEqual(['plants']);
  expect(second.nextCursor).toBeUndefined();
});
