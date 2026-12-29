import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const adminUrl = process.env.HATCH_POSTGRES_TEST_DATABASE_URL;

/**
 * People who edit one group at the same time wait for each other on its row;
 * PGlite's single connection cannot show that.
 */
describe.skipIf(!adminUrl)('Notification groups on PostgreSQL', () => {
  const database = `hatch_groups_${process.pid}_${Date.now()}`;
  let admin: postgres.Sql;
  let platform: typeof import('~/db');
  let service: typeof import('./service');

  beforeAll(async () => {
    admin = postgres(adminUrl!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database "${database}"`);
    const url = new URL(adminUrl!);
    url.pathname = `/${database}`;
    vi.stubEnv('DATABASE_URL', url.toString());
    vi.stubEnv('SECRET', 'platform-secret');
    vi.stubEnv('APP_URL', 'https://hatch.example.test');
    const { runMigrations } = await import('~/db/migrate');
    await runMigrations();
    platform = await import('~/db');
    service = await import('./service');
  }, 60_000);

  afterAll(async () => {
    await platform?.db.$client.end({ timeout: 1 });
    await admin?.unsafe(`drop database if exists "${database}" with (force)`);
    await admin?.end();
    vi.unstubAllEnvs();
  }, 30_000);

  it('keeps every change made at the same time, up to the limit', async () => {
    const ids = await Promise.all(
      Array.from({ length: 204 }, async (_, index) => {
        const { destination } = await service.createWebhook({
          name: `Hook ${index}`,
          url: 'https://hooks.example.test',
        });
        return destination.id;
      }),
    );
    const before = ids.slice(0, 196);
    const { id } = await service.createGroup({
      name: 'All',
      destinationIds: before,
    });

    const saves = await Promise.allSettled([
      service.updateGroup({ id, removeDestinationIds: [ids[0]] }),
      service.updateGroup({ id, removeDestinationIds: [ids[1]] }),
      ...ids
        .slice(196)
        .map((added) =>
          service.updateGroup({ id, addDestinationIds: [added] }),
        ),
    ]);

    // The first two only make room, so four to six of the others fit.
    const joined = ids
      .slice(196)
      .filter((_, index) => saves[index + 2].status === 'fulfilled');
    expect(joined.length).toBeGreaterThanOrEqual(4);
    const [group] = await service.listGroups();
    expect([...group.destinationIds].sort()).toEqual(
      [...before.slice(2), ...joined].sort(),
    );
    expect(group.destinationIds.length).toBeLessThanOrEqual(200);
  });
});
