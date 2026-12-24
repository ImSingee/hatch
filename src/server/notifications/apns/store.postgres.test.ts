import { generateKeyPairSync } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ApnsSendRequest } from './client';

const adminUrl = process.env.HATCH_POSTGRES_TEST_DATABASE_URL;
const MIGRATIONS = path.resolve(import.meta.dirname, '../../../../migrations');
const MIGRATION = readdirSync(MIGRATIONS).find((name) =>
  name.endsWith('_apns_credentials'),
)!;

const p8 = () =>
  generateKeyPairSync('ec', { namedCurve: 'P-256' })
    .privateKey.export({ format: 'pem', type: 'pkcs8' })
    .toString();

/**
 * An instance from before stored APNs keys, upgraded over the production
 * driver: its devices keep getting pushes from the key it had. Two writers
 * adding a key for one app race on the partial unique indexes, which PGlite's
 * single connection cannot show.
 */
describe.skipIf(!adminUrl)('APNs credentials on PostgreSQL', () => {
  const database = `hatch_apns_${process.pid}_${Date.now()}`;
  const before = mkdtempSync(path.join(tmpdir(), 'hatch-migrations-'));
  let admin: postgres.Sql;
  let platform: typeof import('~/db');
  let store: typeof import('./store');

  beforeAll(async () => {
    admin = postgres(adminUrl!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database "${database}"`);
    const url = new URL(adminUrl!);
    url.pathname = `/${database}`;
    vi.stubEnv('DATABASE_URL', url.toString());
    vi.stubEnv('SECRET', 'platform-secret');
    vi.stubEnv('APP_URL', 'https://hatch.example.test');
    vi.stubEnv('HATCH_APNS_TEAM_ID', 'TEAMOWN001');
    vi.stubEnv('HATCH_APNS_TOPIC', 'com.example.hatch');
    vi.stubEnv('HATCH_APNS_PRODUCTION_KEY_ID', 'OWNKEY0001');
    vi.stubEnv('HATCH_APNS_PRODUCTION_PRIVATE_KEY', p8());

    for (const name of readdirSync(MIGRATIONS)) {
      if (name < MIGRATION) {
        cpSync(path.join(MIGRATIONS, name), path.join(before, name), {
          recursive: true,
        });
      }
    }
    const { runMigrations } = await import('~/db/migrate');
    vi.stubEnv('HATCH_MIGRATIONS_DIR', before);
    await runMigrations();
    const old = postgres(url.toString(), { max: 1, onnotice: () => {} });
    await old`insert into "user" (id, name, email) values ('u1', 'Ada', 'ada@apns.test')`;
    await old`insert into session (id, token, user_id, expires_at, updated_at)
      values ('s1', 's1-token', 'u1', now() + interval '1 day', now())`;
    await old`insert into notification_destinations
      (id, type, name, session_id, user_id, platform, apns_token,
       apns_environment, e2e_key_id, e2e_key_ciphertext)
      values ('d1', 'device', 'iPhone', 's1', 'u1', 'ios', ${'ab'.repeat(32)},
        'production', 'device-key-1', 'ciphertext')`;
    await old.end();
    vi.stubEnv('HATCH_MIGRATIONS_DIR', MIGRATIONS);
    await runMigrations();

    platform = await import('~/db');
    store = await import('./store');
  }, 60_000);

  afterAll(async () => {
    await platform?.db.$client.end();
    await admin.unsafe(`drop database if exists "${database}" with (force)`);
    await admin.end();
    rmSync(before, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  it('keeps pushing to devices registered before the upgrade', async () => {
    const device = await platform.db.query.notificationDestinations.findFirst({
      where: { id: 'd1' },
    });
    expect(device).toMatchObject({ enabled: true, apnsTopic: null });
    const { sendLiveActivityPushes } = await import('../../glance/apns');
    const sent: ApnsSendRequest[] = [];
    const outcomes = await sendLiveActivityPushes(
      [{ token: 'ab', environment: 'production', topic: device!.apnsTopic }],
      '{}',
      {
        send: async (request) => {
          sent.push(request);
          return { status: 200, reason: null };
        },
      },
    );
    expect(outcomes).toEqual(['sent']);
    expect(sent[0]).toMatchObject({
      teamId: 'TEAMOWN001',
      topic: 'com.example.hatch.push-type.liveactivity',
    });
    expect(await store.listApnsCredentials()).toMatchObject({
      defaultCredential: {
        source: 'environment',
        topic: 'com.example.hatch',
        deviceCount: 1,
      },
      credentials: [],
    });
  });

  it('lets one of several writers add the key of an app', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        store.createApnsCredential({
          topic: 'com.example.todo',
          teamId: 'TEAMTODO01',
          keyId: 'TODOKEY001',
          privateKey: p8(),
          production: true,
          sandbox: true,
        }),
      ),
    );
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(rejected).toHaveLength(3);
    expect(rejected.map((result) => result.reason)).toEqual(
      Array.from({ length: 3 }, () =>
        expect.objectContaining({
          code: 'notifications.apnsCredentialExists',
        }),
      ),
    );
  });

  it('keeps an app to one Apple team when its keys are added at once', async () => {
    const add = (teamId: string, environment: 'production' | 'sandbox') =>
      store.createApnsCredential({
        topic: 'com.example.notes',
        teamId,
        keyId: 'NOTESKEY01',
        privateKey: p8(),
        production: environment === 'production',
        sandbox: environment === 'sandbox',
      });
    const results = await Promise.allSettled([
      add('TEAMNOTES1', 'production'),
      add('TEAMNOTES2', 'sandbox'),
    ]);
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(rejected.map((result) => result.reason)).toEqual([
      expect.objectContaining({ code: 'notifications.apnsTeamMismatch' }),
    ]);
  });
});
