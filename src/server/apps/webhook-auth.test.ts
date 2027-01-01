import { beforeAll, expect, it, vi } from 'vitest';

vi.mock('~/db', async () => {
  const { createTestDb } = await import('~/db/test-db');
  return createTestDb();
});
vi.mock('~server/tailscale-manager', () => ({
  getTailscaleManager: () => ({ trustedOrigin: () => null }),
}));
vi.mock('~server/auth/credentials', () => ({
  authenticateCredential: async () => ({ run: null }),
}));
vi.stubEnv('APP_URL', 'https://hatch.test');
vi.stubEnv('SECRET', 'webhook-auth-test-secret-at-least-32-characters');

const { db, schema } = await import('~/db');
const { authenticateAppWebhook } = await import('./webhook-auth');

beforeAll(async () => {
  await db.insert(schema.apps).values([
    { id: 'a1', slug: 'notes', name: 'Notes' },
    { id: 'a2', slug: 'mail', name: 'Mail' },
  ]);
  await db
    .insert(schema.appSlugHistory)
    .values({ slug: 'old-notes', appId: 'a1' });
});

/** What a request with a session cookie and these headers gets. */
async function status(
  headers: Record<string, string>,
  { method = 'GET', origin = 'https://hatch.test' } = {},
) {
  const result = await authenticateAppWebhook(
    new Request(`${origin}/api/app/a1/hook/file`, {
      method,
      headers: { cookie: 'session', ...headers },
    }),
    'a1',
    'secret',
  );
  return result.ok ? 200 : result.response.status;
}
const page = (path: string, origin = 'https://hatch.test') => ({
  referer: `${origin}${path}`,
});

it('takes a download WebKit starts from a page of the same App', async () => {
  expect(await status(page('/app/notes/embed/'))).toBe(200);
  expect(await status(page('/app/notes/embed/beds/?day=1'))).toBe(200);
  // A page still open under the name the App had.
  expect(await status(page('/app/old-notes/embed/'))).toBe(200);
});

it('refuses a download that no page of the same App started', async () => {
  for (const headers of [
    {},
    page('/app/mail/embed/'),
    page('/app/gone/embed/'),
    // What a redirect from elsewhere leaves of a platform page.
    page('/'),
    page('/agent'),
    page('/app/notes/embed/', 'https://evil.test'),
    page('/app/notes/embed/', 'http://hatch.test'),
  ] as Record<string, string>[])
    expect({ headers, status: await status(headers) }).toEqual({
      headers,
      status: 403,
    });
});

it('lets Referer say nothing where the browser says more, or for a write', async () => {
  const own = page('/app/notes/embed/');
  for (const more of [
    { 'sec-fetch-site': 'cross-site' },
    { 'sec-fetch-site': 'none' },
    { 'sec-fetch-mode': 'navigate' },
    { origin: 'null' },
  ] as Record<string, string>[])
    expect(await status({ ...own, ...more })).toBe(403);
  expect(await status(own, { method: 'POST' })).toBe(403);
  // The request itself has to reach an address the platform has.
  const rebound = 'https://rebound.test';
  expect(
    await status(page('/app/notes/embed/', rebound), { origin: rebound }),
  ).toBe(403);
});
