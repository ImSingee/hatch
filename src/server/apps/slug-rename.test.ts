import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  publishPlatformEvent: vi.fn<(event: unknown) => void>(),
}));

vi.mock('~/db', async () => {
  const { createTestDb } = await import('~/db/test-db');
  return createTestDb();
});
// Creating a bare Git repository is the only filesystem mutation in createApp.
vi.mock('./git', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./git')>()),
  ensureAppRepo: async (id: string) => `/test/repos/${id}.git`,
}));
vi.mock('~server/platform-events', () => ({
  publishPlatformEvent: mocks.publishPlatformEvent,
}));

const { db, schema } = await import('~/db');
const { appIdForSlug } = await import('./access');
const { renameAppSlug } = await import('./manage');
const { createApp } = await import('./scaffold');

async function addApp(id: string, slug: string) {
  await db.insert(schema.apps).values({ id, slug, name: id });
}

beforeEach(async () => {
  vi.clearAllMocks();
  await db.delete(schema.apps);
});

describe('renameAppSlug', () => {
  it('renames, keeps the old slug reaching the App and reports both', async () => {
    await addApp('app-a', 'old-slug');

    await expect(renameAppSlug('app-a', ' new-slug ')).resolves.toEqual({
      slug: 'new-slug',
      previousSlug: 'old-slug',
    });

    await expect(appIdForSlug('new-slug')).resolves.toBe('app-a');
    await expect(appIdForSlug('old-slug')).resolves.toBe('app-a');
    // Open desks re-read every dashboard's widget addresses.
    expect(mocks.publishPlatformEvent).toHaveBeenCalledWith({
      type: 'dashboards.updated',
    });
    expect(mocks.publishPlatformEvent).toHaveBeenCalledWith({
      type: 'apps.updated',
    });
  });

  it('changes and publishes nothing when the slug stays the same', async () => {
    await addApp('app-a', 'same-slug');

    await expect(renameAppSlug('app-a', 'same-slug')).resolves.toEqual({
      slug: 'same-slug',
      previousSlug: 'same-slug',
    });

    expect(await db.query.appSlugHistory.findMany()).toEqual([]);
    expect(mocks.publishPlatformEvent).not.toHaveBeenCalled();
  });

  it('rejects a slug another App holds, and malformed or missing input', async () => {
    await addApp('app-a', 'first');
    await addApp('app-b', 'second');

    await expect(renameAppSlug('app-a', 'second')).rejects.toMatchObject({
      status: 409,
      code: 'app.slug.taken',
    });
    await expect(renameAppSlug('app-a', 'Not_Kebab')).rejects.toMatchObject({
      status: 400,
      code: 'app.slug.invalid',
    });
    await expect(renameAppSlug('app-a', 'a'.repeat(65))).rejects.toMatchObject({
      status: 400,
      code: 'app.slug.tooLong',
    });
    await expect(renameAppSlug('missing', 'third')).rejects.toMatchObject({
      status: 404,
    });
    // A deleted App (another tab) is not found, even for a slug in use.
    await expect(renameAppSlug('missing', 'second')).rejects.toMatchObject({
      status: 404,
    });

    await expect(appIdForSlug('first')).resolves.toBe('app-a');
    expect(mocks.publishPlatformEvent).not.toHaveBeenCalled();
  });

  it("accepts another App's id as a slug: ids and slugs are separate namespaces", async () => {
    await addApp('app-a', 'old-slug');
    await addApp('app-b', 'b-slug');

    await expect(renameAppSlug('app-a', 'app-b')).resolves.toMatchObject({
      slug: 'app-b',
    });
    await expect(appIdForSlug('app-b')).resolves.toBe('app-a');
  });
});

describe('old slugs', () => {
  it('belong to the App that takes them by rename, even after it moves on', async () => {
    await addApp('app-a', 'shared');
    await renameAppSlug('app-a', 'a-new');
    await addApp('app-b', 'b-old');

    // The old slug is free to take; the new owner wins.
    await renameAppSlug('app-b', 'shared');
    await expect(appIdForSlug('shared')).resolves.toBe('app-b');

    // When the new owner leaves it, the slug follows the new owner, never
    // falls back to the App that held it first.
    await renameAppSlug('app-b', 'b-newer');
    await expect(appIdForSlug('shared')).resolves.toBe('app-b');
    await expect(appIdForSlug('b-old')).resolves.toBe('app-b');
    await expect(appIdForSlug('a-new')).resolves.toBe('app-a');
  });

  it('belong to an App created with them', async () => {
    await addApp('app-a', 'shared');
    await renameAppSlug('app-a', 'a-new');

    const created = await createApp({ slug: 'shared', name: 'B', pin: false });
    await expect(appIdForSlug('shared')).resolves.toBe(created.id);

    await renameAppSlug(created.id, 'b-new');
    await expect(appIdForSlug('shared')).resolves.toBe(created.id);
  });

  it('return to an App renamed back to them', async () => {
    await addApp('app-a', 'first');
    await renameAppSlug('app-a', 'second');
    await renameAppSlug('app-a', 'first');

    await expect(appIdForSlug('first')).resolves.toBe('app-a');
    await expect(appIdForSlug('second')).resolves.toBe('app-a');
    expect(
      (await db.query.appSlugHistory.findMany()).map((row) => row.slug),
    ).toEqual(['second']);
  });

  it('go away with the App', async () => {
    await addApp('app-a', 'first');
    await renameAppSlug('app-a', 'second');

    await db.delete(schema.apps);

    await expect(appIdForSlug('first')).resolves.toBeNull();
    expect(await db.query.appSlugHistory.findMany()).toEqual([]);
  });
});
