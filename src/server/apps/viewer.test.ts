/**
 * What a preview link opens: one test App, for a while, for a browser nobody
 * signed in to. It must never reach an App people use.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { AppCapabilities } from '~/db/schema';

const mocks = vi.hoisted(() => ({
  getSession: vi.fn<() => Promise<unknown>>(),
  proxyAppRequest: vi.fn<(id: string) => Promise<Response>>(),
}));
vi.mock('~/db', async () => {
  const { createTestDb } = await import('~/db/test-db');
  return createTestDb();
});
vi.mock('~auth/server', () => ({
  auth: { api: { getSession: mocks.getSession } },
}));
vi.mock('~server/apps/runtime', () => ({
  BackendDeploymentChangedError: class extends Error {},
  proxyAppRequest: mocks.proxyAppRequest,
}));
vi.stubEnv('SECRET', 'preview-link-secret-at-least-32-characters');
vi.stubEnv('APP_URL', 'https://hatch.example.test');

const { db, schema } = await import('~/db');
const { appViewer, createPreviewLink, handlePreviewLink } =
  await import('./viewer');
const { handleRpcRequest } = await import('./runtime-api/rpc');
const { handleDataRequest } = await import('./runtime-api/data');

// The Agent's browser reaches the platform on an address other than APP_URL.
const HOST = 'http://app:3700';

beforeEach(async () => {
  vi.useRealTimers();
  mocks.getSession.mockReset().mockResolvedValue(null);
  mocks.proxyAppRequest
    .mockReset()
    .mockImplementation(async () => new Response('from the App'));
  await db.delete(schema.apps).where(eq(schema.apps.slug, 'notes-test'));
  await db.delete(schema.apps);
  await db.delete(schema.user);
  await db
    .insert(schema.user)
    .values({ id: 'u1', name: 'Owner', email: 'owner@example.test' });
  const live = {
    status: 'deployed' as const,
    currentDeploymentId: 'd1',
    capabilities: {
      database: false,
      frontend: true,
      widgets: false,
      backend: true,
      cron: false,
      webhook: false,
      kv: false,
      dataTable: true,
    },
  };
  await db
    .insert(schema.apps)
    .values({ id: 'notes', slug: 'notes', name: 'Notes', ...live });
  await db.insert(schema.apps).values({
    id: 'notes-t',
    slug: 'notes-test',
    name: 'Notes (test)',
    testSourceAppId: 'notes',
    testExpiresAt: new Date(Date.now() + 86_400_000),
    ...live,
  });
  await db.insert(schema.deployments).values({
    id: 'd1',
    appId: 'notes-t',
    status: 'deployed',
    manifestNormalized: {},
  });
});
afterAll(async () => {
  await db.$client.close();
  vi.unstubAllEnvs();
});

async function open(platform?: 'ios') {
  const link = await createPreviewLink('notes-t', { userId: 'u1', platform });
  const response = await handlePreviewLink(new Request(`${HOST}${link.path}`));
  return { response, cookie: response.headers.get('set-cookie') ?? '' };
}

function request(path: string, cookie: string, init: RequestInit = {}) {
  return new Request(`${HOST}${path}`, {
    ...init,
    headers: { ...init.headers, cookie: cookie.split(';')[0] },
  });
}

describe('a preview link', () => {
  it('opens the test App as the user who asked for it', async () => {
    const { response, cookie } = await open('ios');
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(
      '/app/notes-test/embed/?platform=ios',
    );
    expect(cookie).toMatch(/; HttpOnly; SameSite=Strict; Max-Age=7\d{3}$/);
    expect(await appViewer(request('/', cookie), 'notes-t')).toEqual({
      userId: 'u1',
      preview: true,
    });
  });

  it('opens no other App, and none people use', async () => {
    await expect(createPreviewLink('notes', { userId: 'u1' })).rejects.toThrow(
      'test Apps only',
    );
    const { cookie } = await open();
    expect(await appViewer(request('/', cookie), 'notes')).toBeNull();
    expect(
      (
        await handleRpcRequest({
          request: request('/api/app/notes/rpc/a.B/C', cookie, {
            method: 'POST',
          }),
        })
      ).status,
    ).toBe(401);
    const altered = cookie.replace(/\.(.)/, (_, first) =>
      first === 'A' ? '.B' : '.A',
    );
    expect(await appViewer(request('/', altered), 'notes-t')).toBeNull();
  });

  it('takes the place of the one this browser opened before', async () => {
    await db.insert(schema.apps).values({
      id: 'notes-u',
      slug: 'notes-test-2',
      name: 'Notes (test)',
      status: 'deployed',
      currentDeploymentId: 'd2',
      testSourceAppId: 'notes',
      testExpiresAt: new Date(Date.now() + 86_400_000),
      capabilities: { frontend: true } as AppCapabilities,
    });
    const { cookie: first } = await open();
    const link = await createPreviewLink('notes-u', { userId: 'u1' });
    const again = await handlePreviewLink(new Request(`${HOST}${link.path}`));
    const name = (header: string | null) => header?.split('=')[0];
    expect(name(again.headers.get('set-cookie'))).toBe(name(first));
    expect(await appViewer(request('/', first), 'notes-u')).toBeNull();
  });

  it('ends after two hours, and with the test App', async () => {
    const { cookie } = await open();
    await db
      .update(schema.apps)
      .set({ status: 'archived' })
      .where(eq(schema.apps.id, 'notes-t'));
    expect(await appViewer(request('/', cookie), 'notes-t')).toBeNull();
    await db
      .update(schema.apps)
      .set({ status: 'deployed' })
      .where(eq(schema.apps.id, 'notes-t'));
    const link = await createPreviewLink('notes-t', { userId: null });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 7_201_000 });
    expect(await appViewer(request('/', cookie), 'notes-t')).toBeNull();
    expect(
      (await handlePreviewLink(new Request(`${HOST}${link.path}`))).status,
    ).toBe(404);
  });

  it('lets the page call the App, from its own address only', async () => {
    const { cookie } = await open();
    const rpc = (origin: string) =>
      handleRpcRequest({
        request: request('/api/app/notes-t/rpc/a.B/C', cookie, {
          method: 'POST',
          headers: { origin },
        }),
      });
    expect(await (await rpc(HOST)).text()).toBe('from the App');
    expect((await rpc('https://elsewhere.test')).status).toBe(403);
    expect(mocks.proxyAppRequest).toHaveBeenCalledOnce();

    const data = (origin: string) =>
      handleDataRequest({
        request: request('/api/app/notes-t/data/mutate', cookie, {
          method: 'POST',
          headers: {
            origin,
            'content-type': 'application/json',
            'x-hatch-data-deployment': 'd1',
          },
          body: '{}',
        }),
      });
    expect((await data(HOST)).status).not.toBe(401);
    expect((await data('https://elsewhere.test')).status).toBe(401);
  });
});
