import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const adminUrl = process.env.HATCH_POSTGRES_TEST_DATABASE_URL;

vi.mock('~server/platform-events', () => ({ publishPlatformEvent: () => {} }));

/**
 * Concurrent renames of one App run on separate pooled connections; PGlite
 * serializes them and cannot show the race.
 */
describe.skipIf(!adminUrl)('App slug rename on PostgreSQL', () => {
  const database = `hatch_slug_rename_${process.pid}_${Date.now()}`;
  let admin: postgres.Sql;
  let platform: typeof import('~/db');
  let manage: typeof import('./manage');
  let access: typeof import('./access');

  beforeAll(async () => {
    admin = postgres(adminUrl!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database "${database}"`);
    const url = new URL(adminUrl!);
    url.pathname = `/${database}`;
    vi.stubEnv('DATABASE_URL', url.toString());
    const { runMigrations } = await import('~/db/migrate');
    await runMigrations();
    platform = await import('~/db');
    manage = await import('./manage');
    access = await import('./access');
  }, 60_000);

  afterAll(async () => {
    await platform?.db.$client.end({ timeout: 1 });
    await admin?.unsafe(`drop database if exists "${database}" with (force)`);
    await admin?.end();
    vi.unstubAllEnvs();
  }, 30_000);

  it('keeps every slug left by concurrent renames reaching the App', async () => {
    const { db, schema } = platform;
    await db.insert(schema.apps).values({ id: 'app-a', slug: 's0', name: 'A' });

    const targets = ['s1', 's2', 's3', 's4'];
    const results = await Promise.all(
      targets.map((slug) => manage.renameAppSlug('app-a', slug)),
    );

    // The renames applied one after another: each left the slug the one
    // before it took, so together they form a single chain from s0.
    const left = results.map((result) => result.previousSlug).sort();
    const final = (await db.query.apps.findFirst({ where: { id: 'app-a' } }))!
      .slug;
    expect(left).toEqual(['s0', ...targets.filter((s) => s !== final)].sort());
    for (const slug of ['s0', ...targets])
      await expect(access.appIdForSlug(slug)).resolves.toBe('app-a');
  });

  it('never loses a slug to a reader while an App is renamed back and forth', async () => {
    const { db, schema } = platform;
    await db.insert(schema.apps).values({ id: 'app-b', slug: 'b0', name: 'B' });
    await manage.renameAppSlug('app-b', 'b1');

    let renaming = true;
    const misses: string[] = [];
    const reader = (async () => {
      while (renaming)
        for (const slug of ['b0', 'b1'])
          if ((await access.appIdForSlug(slug)) !== 'app-b') misses.push(slug);
    })();
    // Each rename goes back to the slug the App just left.
    for (let i = 0; i < 60; i++)
      await manage.renameAppSlug('app-b', i % 2 ? 'b1' : 'b0');
    renaming = false;
    await reader;

    expect(misses).toEqual([]);
  });
});
