import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';

vi.mock('~/db', async () => {
  const { createTestDb } = await import('~/db/test-db');
  return createTestDb();
});
vi.stubEnv('SECRET', 'platform-secret');
// pruneHistory also sweeps agent attachments under the workspace root.
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'hatch-retention-'));
vi.stubEnv('HATCH_DATA_DIR', dataDir);

const { db, schema } = await import('~/db');
const { pruneHistory } = await import('./retention');

afterAll(async () => {
  await db.$client.close();
  vi.unstubAllEnvs();
  rmSync(dataDir, { recursive: true, force: true });
});

it('deletes Live Activities 3 days after they ended, also when nobody ended them', async () => {
  const HOUR = 3600_000;
  const ago = (hours: number) => new Date(Date.now() - hours * HOUR);
  await db.insert(schema.apps).values({ id: 'a', slug: 'a', name: 'A' });
  const activity = (
    key: string,
    started: number,
    updated: number,
    ended?: number,
  ) => ({
    appId: 'a',
    key,
    document: {},
    startedAt: ago(started),
    updatedAt: ago(updated),
    ...(ended === undefined
      ? {}
      : { state: 'ended' as const, endedAt: ago(ended) }),
  });
  await db.insert(schema.appLiveActivities).values([
    activity('ended-long-ago', 90, 73, 73),
    activity('ended-recently', 90, 71, 71),
    activity('running', 1, 1),
    // iOS ended these 8 hours after their start; no request recorded it.
    activity('expired-long-ago', 81, 81),
    activity('expired-recently', 79, 79),
    // Written after the 8 hours: that change is its end.
    activity('changed-late', 81, 71),
  ]);

  await pruneHistory();

  const left = await db.query.appLiveActivities.findMany();
  expect(left.map((row) => row.key).sort()).toEqual([
    'changed-late',
    'ended-recently',
    'expired-recently',
    'running',
  ]);
});
