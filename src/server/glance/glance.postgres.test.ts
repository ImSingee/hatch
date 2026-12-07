import { generateKeyPairSync } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const adminUrl = process.env.HATCH_POSTGRES_TEST_DATABASE_URL;

const APP = 'glance-pg-app';
const layouts = (text: string) => ({
  lock: { type: 'text', text },
});
const alert = { title: 'Order', body: 'On its way.' };

/**
 * Live Activity writes race over the production driver's pool: one active
 * activity per key comes from a partial unique index, and concurrent
 * updates and ends are serialized by a row lock. PGlite runs one
 * connection, so it shows neither.
 */
describe.skipIf(!adminUrl)('Live Activities on PostgreSQL', () => {
  const database = `hatch_glance_${process.pid}_${Date.now()}`;
  let admin: postgres.Sql;
  let platform: typeof import('~/db');
  let glance: typeof import('./service');

  beforeAll(async () => {
    admin = postgres(adminUrl!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database "${database}"`);
    const url = new URL(adminUrl!);
    url.pathname = `/${database}`;
    vi.stubEnv('DATABASE_URL', url.toString());
    // Keys of its own, so the instance's APNs settings cannot change which
    // environments a push may use; the sender is injected anyway.
    for (const environment of ['SANDBOX', 'PRODUCTION']) {
      vi.stubEnv(`HATCH_APNS_${environment}_KEY_ID`, 'KEY1234567');
      vi.stubEnv(
        `HATCH_APNS_${environment}_PRIVATE_KEY`,
        generateKeyPairSync('ec', { namedCurve: 'P-256' })
          .privateKey.export({ format: 'pem', type: 'pkcs8' })
          .toString(),
      );
    }
    vi.stubEnv('HATCH_APNS_TEAM_ID', 'TEAM123456');
    vi.stubEnv('HATCH_APNS_TOPIC', 'app.hatch.mobile');
    const { runMigrations } = await import('~/db/migrate');
    await runMigrations();
    platform = await import('~/db');
    glance = await import('./service');
    await platform.db.insert(platform.schema.apps).values({
      id: APP,
      slug: APP,
      name: 'Glance',
      status: 'deployed',
    });
    const { schema, db } = platform;
    await db
      .insert(schema.user)
      .values({ id: 'u1', name: 'Ada', email: 'ada@glance.test' });
    await db.insert(schema.session).values({
      id: 's1',
      token: 's1-token',
      userId: 'u1',
      expiresAt: new Date(Date.now() + 3600_000),
      updatedAt: new Date(),
    });
    await db.insert(schema.notificationDestinations).values({
      id: 'd1',
      type: 'device',
      name: 'Phone',
      sessionId: 's1',
      userId: 'u1',
      platform: 'ios',
      apnsToken: 'ab'.repeat(32),
      apnsEnvironment: 'sandbox',
      e2eKeyId: 'key-d1-0000',
      e2eKeyCiphertext: 'ciphertext',
    });
  }, 60_000);

  afterAll(async () => {
    await platform?.db.$client.end({ timeout: 1 });
    await admin?.unsafe(`drop database if exists "${database}" with (force)`);
    await admin?.end();
    vi.unstubAllEnvs();
  }, 30_000);

  const codeOf = (outcome: PromiseSettledResult<unknown>) =>
    outcome.status === 'rejected'
      ? (outcome.reason as { code?: string }).code
      : 'ok';

  it('starts one active activity for concurrent starts with one key', async () => {
    const outcomes = await Promise.allSettled(
      Array.from({ length: 8 }, (_, index) =>
        glance.startLiveActivity(APP, {
          key: 'order-1',
          layouts: layouts(`start ${index}`),
          alert,
          staleAt: '2026-12-07T12:00:00.000Z',
          relevance: 0.75,
        }),
      ),
    );
    expect(outcomes.map(codeOf).sort()).toEqual([
      ...Array(7).fill('GLANCE_ACTIVITY_KEY_IN_USE'),
      'ok',
    ]);
    const rows = await platform.db.query.appLiveActivities.findMany({
      where: { appId: APP, key: 'order-1' },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      state: 'active',
      relevance: 0.75,
      staleAt: new Date('2026-12-07T12:00:00.000Z'),
    });
  });

  it('applies every concurrent update and refuses updates after the end', async () => {
    const { activity } = await glance.startLiveActivity(APP, {
      key: 'order-2',
      layouts: layouts('start'),
      alert,
    });
    // Each update replaces a different part; none may be lost.
    await Promise.all([
      glance.updateLiveActivity(APP, {
        key: 'order-2',
        data: { status: 'cooking' },
      }),
      glance.updateLiveActivity(APP, { key: 'order-2', route: '/orders/2' }),
      glance.updateLiveActivity(APP, { key: 'order-2', relevance: 10 }),
    ]);
    const updated = await platform.db.query.appLiveActivities.findFirst({
      where: { id: activity.id },
    });
    expect(updated).toMatchObject({
      relevance: 10,
      document: {
        layouts: layouts('start'),
        data: { status: 'cooking' },
        route: '/orders/2',
      },
    });

    const outcomes = await Promise.allSettled([
      glance.endLiveActivity(APP, { id: activity.id }),
      glance.endLiveActivity(APP, { id: activity.id }),
      glance.updateLiveActivity(APP, {
        id: activity.id,
        data: { status: 'late' },
      }),
    ]);
    const codes = outcomes.map(codeOf);
    expect(codes.slice(0, 2).sort()).toEqual(['GLANCE_ACTIVITY_ENDED', 'ok']);
    const ended = await platform.db.query.appLiveActivities.findFirst({
      where: { id: activity.id },
    });
    // An update either ran before the end (and the end kept its data) or
    // was refused after it.
    expect(['ok', 'GLANCE_ACTIVITY_ENDED']).toContain(codes[2]);
    expect(ended).toMatchObject({
      state: 'ended',
      document: {
        data: codes[2] === 'ok' ? { status: 'late' } : { status: 'cooking' },
      },
    });

    // The key is free again once the activity ended.
    await expect(
      glance.startLiveActivity(APP, {
        key: 'order-2',
        layouts: layouts('x'),
        alert,
      }),
    ).resolves.toMatchObject({ activity: { key: 'order-2', state: 'active' } });
  });

  it('gives a token registered during an update that update', async () => {
    // A device's first update token races the App's update: the device must
    // get the new state, from the update itself or as a catch-up.
    for (let round = 0; round < 20; round += 1) {
      const pushed: string[] = [];
      const deps = {
        send: async (request: { deviceToken: string; payload: string }) => {
          const state = JSON.parse(request.payload).aps['content-state'];
          pushed.push(`${request.deviceToken}:${state.data?.round ?? ''}`);
          return { status: 200, reason: null };
        },
      };
      const { activity } = await glance.startLiveActivity(APP, {
        layouts: layouts('race'),
        alert,
      });
      const token = round.toString(16).padStart(2, '0').repeat(32);
      await Promise.all([
        glance.registerLiveActivityToken(
          's1',
          { activityId: activity.id, token },
          deps,
        ),
        glance.updateLiveActivity(
          APP,
          { id: activity.id, data: { round: String(round) } },
          deps,
        ),
      ]);
      expect(pushed).toContain(`${token}:${round}`);
    }
  });
});
