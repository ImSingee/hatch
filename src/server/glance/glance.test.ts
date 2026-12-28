/**
 * Widgets, menu bar items and Live Activities from an App backend: the grant gate, the
 * pushes as Apple receives them, token rotation and the payload bound.
 */
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http2 from 'node:http2';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ApnsSendRequest,
  ApnsSendResult,
} from '../notifications/apns/client';

vi.mock('~/db', async () => {
  const { createTestDb } = await import('~/db/test-db');
  return createTestDb();
});

// An instance with its own APNs key, so no shared credential is involved.
vi.stubEnv('SECRET', 'platform-secret');
vi.stubEnv('HATCH_APNS_TEAM_ID', 'TEAM123456');
vi.stubEnv('HATCH_APNS_TOPIC', 'app.hatch.mobile');
vi.stubEnv('HATCH_APNS_SANDBOX_KEY_ID', 'KEY1234567');
vi.stubEnv(
  'HATCH_APNS_SANDBOX_PRIVATE_KEY',
  generateKeyPairSync('ec', { namedCurve: 'P-256' })
    .privateKey.export({ format: 'pem', type: 'pkcs8' })
    .toString(),
);
vi.stubEnv('HATCH_APNS_PRODUCTION_KEY_ID', 'KEY7654321');
vi.stubEnv(
  'HATCH_APNS_PRODUCTION_PRIVATE_KEY',
  generateKeyPairSync('ec', { namedCurve: 'P-256' })
    .privateKey.export({ format: 'pem', type: 'pkcs8' })
    .toString(),
);

const { db, schema } = await import('~/db');
const { hatchSignature } = await import('~server/secrets');
const { handleGlanceRequest } = await import('../apps/runtime-api/glance');
const glance = await import('./service');
const { subscribePlatformEvents } = await import('../platform-events');
const { grantNativeCapability, revokeNativeCapability } =
  await import('../apps/native/grants');
const { liveActivityPayload } = await import('./payload');
const { closeApnsSessions } = await import('../notifications/apns/client');
const { createApnsCredential } = await import('../notifications/apns/store');

const APP = 'glance-app';
const SECRET = 'glance-signing-secret';
const FIXTURES = path.resolve(
  import.meta.dirname,
  '../../../clients/phone-core/fixtures/glance',
);
const fixture = (name: string) =>
  JSON.parse(readFileSync(path.join(FIXTURES, name), 'utf8'));
const DELIVERY = fixture('activity-delivery.json');

const TOKEN = {
  start1: '1a'.repeat(128),
  start2: '2b'.repeat(128),
  start3: '3c'.repeat(128),
  a: 'aa'.repeat(128),
  b: 'bb'.repeat(128),
  c: 'cc'.repeat(128),
};

/** A fake APNs: records each push; `refuse` maps a token to its answer. */
let pushes: ApnsSendRequest[] = [];
let refuse: Record<string, ApnsSendResult> = {};
const send = async (request: ApnsSendRequest): Promise<ApnsSendResult> => {
  pushes.push(request);
  return refuse[request.deviceToken] ?? { status: 200, reason: null };
};
const deps = { send };

async function seed(native: string[], grants: string[]) {
  await db.insert(schema.user).values([
    { id: 'user-1', name: 'Ada', email: 'ada@example.test' },
    { id: 'user-2', name: 'Bob', email: 'bob@example.test' },
  ]);
  const hour = 3600_000;
  await db.insert(schema.session).values(
    [
      ['s1', 'user-1', hour],
      ['s2', 'user-2', hour],
      ['s3', 'user-2', -hour],
    ].map(([id, userId, ttl]) => ({
      id: id as string,
      token: `${id}-token`,
      userId: userId as string,
      expiresAt: new Date(Date.now() + (ttl as number)),
      updatedAt: new Date(),
    })),
  );
  await db.insert(schema.notificationDestinations).values(
    (
      [
        ['d1', 's1', 'user-1', 'sandbox'],
        ['d2', 's2', 'user-2', 'production'],
        ['d3', 's3', 'user-2', 'sandbox'],
      ] as const
    ).map(([id, sessionId, userId, apnsEnvironment], index) => ({
      id,
      type: 'device' as const,
      name: id,
      sessionId,
      userId,
      platform: 'ios' as const,
      apnsToken: `${index}f`.repeat(32),
      apnsEnvironment,
      e2eKeyId: `key-${id}-0000`,
      e2eKeyCiphertext: 'ciphertext',
    })),
  );
  await seedApp(APP, SECRET, native, grants);
}

/** An App with a live deployment declaring `native`, holding `grants`. */
async function seedApp(
  app: string,
  secret: string,
  native: string[],
  grants: string[],
) {
  await db.insert(schema.apps).values({
    id: app,
    slug: app,
    name: 'Glance App',
    status: 'deployed',
    capabilities: {
      database: false,
      frontend: true,
      widgets: false,
      backend: true,
      cron: false,
      webhook: false,
      kv: false,
    },
    signingSecret: secret,
    currentDeploymentId: `${app}-deployment`,
  });
  await db.insert(schema.deployments).values({
    id: `${app}-deployment`,
    appId: app,
    version: 1,
    compatibilityVersion: 2,
    status: 'deployed',
    manifestNormalized: {
      id: app,
      name: 'Glance App',
      app: { runtime: 'native', native: native.map((id) => ({ id })) },
      backend: { entry: 'backend/main.ts' },
    },
  });
  for (const capability of grants) {
    await db
      .insert(schema.appNativeGrants)
      .values({ appId: app, capability, grantedBy: 'agent' });
  }
}

function call(action: string, payload: unknown, secret = SECRET, app = APP) {
  const body = JSON.stringify(payload);
  const timestamp = String(Date.now());
  return handleGlanceRequest({
    request: new Request(
      `https://hatch.example.test/api/app/${app}/glance/${action}`,
      {
        method: 'POST',
        headers: {
          'x-hatch-timestamp': timestamp,
          'x-hatch-signature': hatchSignature(secret, timestamp, body),
        },
        body,
      },
    ),
  });
}

/** A signed call whose body arrives only after `meanwhile` ran. */
function callSlowly(
  action: string,
  payload: unknown,
  meanwhile: () => Promise<void>,
) {
  const body = JSON.stringify(payload);
  const timestamp = String(Date.now());
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      await meanwhile();
      controller.enqueue(new TextEncoder().encode(body));
      controller.close();
    },
  });
  return handleGlanceRequest({
    request: new Request(
      `https://hatch.example.test/api/app/${APP}/glance/${action}`,
      {
        method: 'POST',
        headers: {
          'x-hatch-timestamp': timestamp,
          'x-hatch-signature': hatchSignature(SECRET, timestamp, body),
        },
        body: stream,
        duplex: 'half',
      } as RequestInit,
    ),
  });
}

const archive = (app: string) =>
  db
    .update(schema.apps)
    .set({ status: 'archived' })
    .where(eq(schema.apps.id, app));

async function errorOf(response: Response) {
  return ((await response.json()) as { error: { code: string } }).error.code;
}

const startInput = (extra: Record<string, unknown> = {}) => ({
  layouts: DELIVERY.layouts,
  data: DELIVERY.data,
  alert: { title: 'Order #1042', body: 'Your order is on its way.' },
  ...extra,
});

const widgetInput = {
  id: 'water',
  layouts: fixture('widget-small.json').layouts,
};

beforeEach(async () => {
  await db.delete(schema.appLiveActivities);
  await db.delete(schema.appGlanceWidgets);
  await db.delete(schema.appMenuBarItems);
  await db.delete(schema.appNativeGrants);
  await db.delete(schema.deployments);
  await db.delete(schema.apps);
  await db.delete(schema.notificationDestinations);
  await db.delete(schema.session);
  await db.delete(schema.user);
  await db.delete(schema.apnsCredentials);
  pushes = [];
  refuse = {};
});

describe('glance pushes', () => {
  it('build the shared fixtures byte for byte', () => {
    const start = fixture('activity-push-start.json');
    const update = fixture('activity-push-update.json');
    const end = fixture('activity-push-end.json');
    const { appId, activityId } = start.aps.attributes;
    const at = (seconds: number) => new Date(seconds * 1000);
    const state = {
      appId,
      activityId,
      document: start.aps['content-state'],
      staleAt: at(start.aps['stale-date']),
      relevance: 50,
      dismissAt: null,
    };
    expect(
      JSON.stringify(
        liveActivityPayload('start', state, {
          now: at(start.aps.timestamp),
          alert: start.aps.alert,
        }),
      ),
    ).toBe(JSON.stringify(start));
    expect(
      JSON.stringify(
        liveActivityPayload(
          'update',
          {
            ...state,
            document: update.aps['content-state'],
            staleAt: at(update.aps['stale-date']),
          },
          { now: at(update.aps.timestamp) },
        ),
      ),
    ).toBe(JSON.stringify(update));
    expect(
      JSON.stringify(
        liveActivityPayload(
          'end',
          {
            ...state,
            document: end.aps['content-state'],
            dismissAt: at(end.aps['dismissal-date']),
          },
          { now: at(end.aps.timestamp) },
        ),
      ),
    ).toBe(JSON.stringify(end));
  });
});

describe('an app with its own APNs key', () => {
  const TODO = 'com.example.todo';
  const topics = () =>
    pushes.map(({ deviceToken, topic, teamId }) => [
      deviceToken,
      topic,
      teamId,
    ]);

  it('gets its Live Activities on its own topic; one without a key fails alone', async () => {
    await seed(['live-activity'], ['live-activity']);
    await db
      .update(schema.notificationDestinations)
      .set({ apnsTopic: TODO })
      .where(eq(schema.notificationDestinations.id, 'd2'));
    await glance.registerGlanceTokens('s1', { pushToStartToken: TOKEN.start1 });
    await glance.registerGlanceTokens('s2', { pushToStartToken: TOKEN.start2 });

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const without = await glance.startLiveActivity(APP, startInput(), deps);
    expect(without.delivery.ios).toEqual({ devices: 2, sent: 1, failed: 1 });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(`No APNs key for ${TODO}.`),
    );
    warn.mockRestore();

    await createApnsCredential({
      topic: TODO,
      teamId: 'TEAMTODO01',
      keyId: 'TODOKEY001',
      privateKey: process.env.HATCH_APNS_SANDBOX_PRIVATE_KEY!,
      production: true,
      sandbox: false,
    });
    pushes = [];
    const { activity } = await glance.startLiveActivity(
      APP,
      startInput(),
      deps,
    );
    const own = `${TODO}.push-type.liveactivity`;
    const official = 'app.hatch.mobile.push-type.liveactivity';
    expect(topics().sort()).toEqual([
      [TOKEN.start1, official, 'TEAM123456'],
      [TOKEN.start2, own, 'TEAMTODO01'],
    ]);

    // Updates, and the catch-up of a token registered after one.
    await glance.updateLiveActivity(
      APP,
      { id: activity.id, data: DELIVERY.data },
      deps,
    );
    pushes = [];
    await glance.registerLiveActivityToken(
      's2',
      { activityId: activity.id, token: TOKEN.b },
      deps,
    );
    expect(topics()).toEqual([[TOKEN.b, own, 'TEAMTODO01']]);
    pushes = [];
    refuse = { [TOKEN.b]: { status: 410, reason: 'Unregistered' } };
    await glance.endLiveActivity(APP, { id: activity.id }, deps);
    expect(topics()).toEqual([[TOKEN.b, own, 'TEAMTODO01']]);
    expect(await db.query.appLiveActivityTokens.findMany()).toEqual([]);
  });
});

describe('the APNs request', () => {
  const received: http2.IncomingHttpHeaders[] = [];
  const apns = http2.createServer();
  apns.on('stream', (stream: http2.ServerHttp2Stream, headers) => {
    received.push(headers);
    stream.resume();
    stream.on('end', () => {
      stream.respond({ ':status': 200 });
      stream.end();
    });
  });
  afterAll(() => {
    closeApnsSessions();
    apns.close();
  });

  it('is a liveactivity push to the activity topic, replacing nothing', async () => {
    await new Promise<void>((resolve) => apns.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(apns.address() as AddressInfo).port}`;
    await seed(['live-activity'], ['live-activity']);
    await glance.registerGlanceTokens('s1', { pushToStartToken: TOKEN.start1 });
    const result = await glance.startLiveActivity(APP, startInput(), {
      origins: { sandbox: origin, production: origin },
    });
    expect(result.delivery.ios.sent).toBe(1);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      ':path': `/3/device/${TOKEN.start1}`,
      'apns-push-type': 'liveactivity',
      'apns-topic': 'app.hatch.mobile.push-type.liveactivity',
      'apns-priority': '10',
    });
    expect(received[0]['apns-collapse-id']).toBeUndefined();
  });
});

describe('the App glance endpoints', () => {
  it('decide on the live deployment after the body arrived', async () => {
    await seed(['widget'], ['widget']);
    // The App is redeployed without the capability while its request's
    // body is still in flight.
    const response = await callSlowly(
      'widgets/update',
      widgetInput,
      async () => {
        await db.insert(schema.deployments).values({
          id: `${APP}-deployment-2`,
          appId: APP,
          version: 2,
          compatibilityVersion: 2,
          status: 'deployed',
          manifestNormalized: {
            id: APP,
            name: 'Glance App',
            app: { runtime: 'native', native: [] },
            backend: { entry: 'backend/main.ts' },
          },
        });
        await db
          .update(schema.apps)
          .set({ currentDeploymentId: `${APP}-deployment-2` })
          .where(eq(schema.apps.id, APP));
      },
    );
    expect(response.status).toBe(403);
    expect(await errorOf(response)).toBe('GLANCE_NOT_GRANTED');
    expect(await db.query.appGlanceWidgets.findMany()).toEqual([]);
  });

  it('refuse an archived App, also one archived while its body arrived', async () => {
    await seed(['widget'], ['widget']);
    const late = await callSlowly('widgets/update', widgetInput, async () => {
      await archive(APP);
    });
    expect(late.status).toBe(404);
    expect(await db.query.appGlanceWidgets.findMany()).toEqual([]);
    const archived = await call('widgets/update', widgetInput);
    expect(archived.status).toBe(404);
    expect(await errorOf(archived)).toBe('NOT_FOUND');
    expect(await db.query.appGlanceWidgets.findMany()).toEqual([]);
  });

  it('keep each App to its own widgets and activities', async () => {
    const both = ['widget', 'live-activity'];
    await seed(both, both);
    const OTHER = 'other-app';
    const OTHER_SECRET = 'other-signing-secret';
    await seedApp(OTHER, OTHER_SECRET, both, both);
    expect(
      (await call('widgets/update', widgetInput, OTHER_SECRET, OTHER)).status,
    ).toBe(200);
    const started = await call(
      'live-activities/start',
      startInput({ key: 'shared' }),
      OTHER_SECRET,
      OTHER,
    );
    const { activity } = (await started.json()) as { activity: { id: string } };

    // The first App, signing correctly, names the other App's records.
    const late = { data: { ...DELIVERY.data, eta: 'never' } };
    for (const [action, payload] of [
      ['live-activities/update', { id: activity.id, ...late }],
      ['live-activities/update', { key: 'shared', ...late }],
      ['live-activities/end', { id: activity.id }],
      ['live-activities/end', { key: 'shared' }],
    ] as const) {
      const response = await call(action, payload);
      expect(response.status).toBe(404);
      expect(await errorOf(response)).toBe('GLANCE_ACTIVITY_NOT_FOUND');
    }
    const removed = await call('widgets/remove', { id: widgetInput.id });
    expect(await removed.json()).toEqual({ removed: false });
    expect((await glance.listGlanceWidgets(APP)).widgets).toEqual([]);
    expect((await glance.listLiveActivities(APP, {})).activities).toEqual([]);

    // The other App's are untouched.
    expect(
      (await glance.listGlanceWidgets(OTHER)).widgets.map((w) => w.widgetId),
    ).toEqual([widgetInput.id]);
    const [theirs] = (await glance.listLiveActivities(OTHER, {})).activities;
    expect(theirs).toMatchObject({
      id: activity.id,
      state: 'active',
      document: { data: DELIVERY.data },
    });
  });

  it('list widget layouts only while the App may use widgets', async () => {
    await seed(['widget'], ['widget']);
    expect((await call('widgets/update', widgetInput)).status).toBe(200);
    const listed = async () =>
      (await glance.listGlanceWidgets(APP)).widgets.map((w) => w.widgetId);
    expect(await listed()).toEqual(['water']);

    await db.delete(schema.appNativeGrants);
    expect(await listed()).toEqual([]);
    // Granted again: the layouts the App stored come back.
    await db
      .insert(schema.appNativeGrants)
      .values({ appId: APP, capability: 'widget', grantedBy: 'agent' });
    expect(await listed()).toEqual(['water']);

    await archive(APP);
    expect(await listed()).toEqual([]);
  });

  it('need the capability declared and granted, checked on every call', async () => {
    await seed(['widget'], []);
    expect(await errorOf(await call('widgets/update', widgetInput))).toBe(
      'GLANCE_NOT_GRANTED',
    );
    await db
      .insert(schema.appNativeGrants)
      .values({ appId: APP, capability: 'widget', grantedBy: 'agent' });
    const stored = await call('widgets/update', widgetInput);
    expect(stored.status).toBe(200);
    expect((await glance.listGlanceWidgets(APP)).widgets).toEqual([
      expect.objectContaining({ widgetId: 'water' }),
    ]);
    // Operators read them a page at a time, by widget id.
    expect(
      (await call('widgets/update', { ...widgetInput, id: 'steps' })).status,
    ).toBe(200);
    const first = await glance.listGlanceWidgets(APP, { limit: 1 });
    expect(first.widgets.map((widget) => widget.widgetId)).toEqual(['steps']);
    const next = await glance.listGlanceWidgets(APP, {
      limit: 1,
      cursor: first.nextCursor!,
    });
    expect(next.widgets.map((widget) => widget.widgetId)).toEqual(['water']);
    expect(next.nextCursor).toBeNull();
    // A wrong signature is refused while the same call would succeed.
    const forged = await call('widgets/update', widgetInput, 'another-secret');
    expect(forged.status).toBe(403);
    expect(await errorOf(forged)).toBe('FORBIDDEN');

    // Granted but not declared by the live deployment: not in effect.
    await db
      .insert(schema.appNativeGrants)
      .values({ appId: APP, capability: 'live-activity', grantedBy: 'agent' });
    const start = await call('live-activities/start', startInput());
    expect(start.status).toBe(403);
    expect(await errorOf(start)).toBe('GLANCE_NOT_GRANTED');

    // Revoking stops the App at once.
    await db.delete(schema.appNativeGrants);
    expect(await errorOf(await call('widgets/remove', { id: 'water' }))).toBe(
      'GLANCE_NOT_GRANTED',
    );
    expect(pushes).toEqual([]);
  });

  it('refuse a document the format does not allow, naming the place', async () => {
    await seed(['widget'], ['widget']);
    const response = await call('widgets/update', {
      id: 'water',
      layouts: { small: { type: 'map' } },
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      error: { code: string; message: string };
    };
    expect(body.error.code).toBe('GLANCE_INVALID_DOCUMENT');
    expect(body.error.message).toContain('layouts.small.type');
  });
});

describe('the menu bar item', () => {
  const document = fixture(
    '../../../../packages/hatch-platform-api/fixtures/menu-bar.json',
  );
  const { v: _v, ...input } = document;
  const listed = async () =>
    (await glance.listMenuBarItems()).map((item) => item.appId);

  it('is one per App, replaced whole, and told of only when it changed', async () => {
    await seed(['menu-bar'], ['menu-bar']);
    const events: unknown[] = [];
    const unsubscribe = subscribePlatformEvents((event) => events.push(event));
    try {
      const stored = await call('menu-bar/update', input);
      expect(stored.status).toBe(200);
      const [item] = await glance.listMenuBarItems({ appId: APP });
      expect(item).toMatchObject({
        appId: APP,
        slug: APP,
        name: 'Glance App',
        document,
      });
      expect(await stored.json()).toEqual({
        item: { updatedAt: item.updatedAt },
      });
      expect(events).toEqual([{ type: 'menu-bar.updated', appId: APP }]);

      // The same item again: no host reads anything.
      const again = await call('menu-bar/update', input);
      expect(await again.json()).toEqual({
        item: { updatedAt: item.updatedAt },
      });
      expect(events).toHaveLength(1);

      const next = { layouts: { bar: { type: 'text', text: '6' } } };
      expect((await call('menu-bar/update', next)).status).toBe(200);
      expect(events).toHaveLength(2);
      const [changed] = await glance.listMenuBarItems();
      expect(changed.document).toEqual({ v: 1, ...next });

      const removed = await call('menu-bar/remove', {});
      expect(await removed.json()).toEqual({ removed: true });
      expect(events).toHaveLength(3);
      const none = await call('menu-bar/remove', {});
      expect(await none.json()).toEqual({ removed: false });
      expect(events).toHaveLength(3);
      expect(await listed()).toEqual([]);
    } finally {
      unsubscribe();
    }
  });

  it('is listed only while its App may have one, first granted first', async () => {
    await seed(['menu-bar'], ['menu-bar']);
    const OTHER = 'a-later-app';
    await seedApp(OTHER, 'other-secret', ['menu-bar'], []);
    await db.insert(schema.appNativeGrants).values({
      appId: OTHER,
      capability: 'menu-bar',
      grantedBy: 'agent',
      grantedAt: new Date(Date.now() + 60_000),
    });
    await call('menu-bar/update', input);
    await call('menu-bar/update', input, 'other-secret', OTHER);
    expect(await listed()).toEqual([APP, OTHER]);

    // Revoked, told of, and back with its document once granted again.
    const events: unknown[] = [];
    const unsubscribe = subscribePlatformEvents((event) => events.push(event));
    await revokeNativeCapability(APP, 'menu-bar');
    expect(await listed()).toEqual([OTHER]);
    await revokeNativeCapability(APP, 'menu-bar');
    expect(events).toEqual([{ type: 'apps.updated' }]);
    await grantNativeCapability(APP, 'menu-bar', undefined, { kind: 'agent' });
    unsubscribe();
    expect(events).toEqual([
      { type: 'apps.updated' },
      { type: 'apps.updated' },
    ]);
    expect((await listed()).sort()).toEqual([OTHER, APP]);

    await archive(OTHER);
    expect(await listed()).toEqual([APP]);
    // A redeploy that no longer declares it.
    await db.update(schema.deployments).set({
      manifestNormalized: {
        id: APP,
        name: 'Glance App',
        app: { runtime: 'native', native: [] },
        backend: { entry: 'backend/main.ts' },
      },
    });
    expect(await listed()).toEqual([]);
    expect(await errorOf(await call('menu-bar/update', input))).toBe(
      'GLANCE_NOT_GRANTED',
    );
  });
});

describe('Live Activities', () => {
  it('start on every live device, and forget only a token APNs calls dead', async () => {
    await seed(['live-activity'], ['live-activity']);
    await glance.registerGlanceTokens('s1', { pushToStartToken: TOKEN.start1 });
    await glance.registerGlanceTokens('s2', { pushToStartToken: TOKEN.start2 });
    // s3's session has ended: its device is not addressed.
    await glance.registerGlanceTokens('s3', { pushToStartToken: TOKEN.start3 });
    refuse[TOKEN.start2] = { status: 410, reason: 'Unregistered' };

    const result = await glance.startLiveActivity(APP, startInput(), deps);
    expect(result.delivery).toEqual({
      ios: { devices: 2, sent: 1, failed: 1 },
      android: 'unsupported',
    });
    expect(pushes.map((push) => push.deviceToken).sort()).toEqual(
      [TOKEN.start1, TOKEN.start2].sort(),
    );
    for (const push of pushes) {
      expect(push.pushType).toBe('liveactivity');
      expect(push.topic).toBe('app.hatch.mobile.push-type.liveactivity');
      expect(push.collapseId).toBeUndefined();
      const payload = JSON.parse(push.payload);
      expect(payload.aps.event).toBe('start');
      expect(payload.aps['input-push-token']).toBe(1);
      expect(payload.aps.attributes).toEqual({
        appId: APP,
        activityId: result.activity.id,
      });
    }
    expect(
      pushes.find((push) => push.deviceToken === TOKEN.start1)?.origin,
    ).toContain('sandbox');

    const tokens = await db.query.notificationGlanceTokens.findMany({
      orderBy: { destinationId: 'asc' },
    });
    expect(
      tokens.map((row) => [row.destinationId, row.pushToStartToken]),
    ).toEqual([
      ['d1', TOKEN.start1],
      ['d2', null],
      ['d3', TOKEN.start3],
    ]);
    const d2 = await db.query.notificationDestinations.findFirst({
      where: { id: 'd2' },
    });
    expect(d2?.enabled).toBe(true);
  });

  it('send updates to rotating per-activity tokens and catch up a late token', async () => {
    await seed(['live-activity'], ['live-activity']);
    const { activity } = await glance.startLiveActivity(
      APP,
      startInput({ key: 'order-1042' }),
      deps,
    );
    // Rotation on one device, then the token moves to another device.
    await glance.registerLiveActivityToken('s1', {
      activityId: activity.id,
      token: TOKEN.a,
    });
    await glance.registerLiveActivityToken('s1', {
      activityId: activity.id,
      token: TOKEN.b,
    });
    await glance.registerLiveActivityToken('s2', {
      activityId: activity.id,
      token: TOKEN.b,
    });
    expect(
      (await db.query.appLiveActivityTokens.findMany()).map((row) => [
        row.destinationId,
        row.token,
      ]),
    ).toEqual([['d2', TOKEN.b]]);
    expect(pushes).toEqual([]);

    const updated = await glance.updateLiveActivity(
      APP,
      { key: 'order-1042', data: { ...DELIVERY.data, eta: '3 min' } },
      deps,
    );
    expect(updated.delivery.ios).toEqual({ devices: 1, sent: 1, failed: 0 });
    expect(pushes.map((push) => push.deviceToken)).toEqual([TOKEN.b]);
    const sent = JSON.parse(pushes[0].payload);
    expect(sent.aps.event).toBe('update');
    expect(sent.aps['content-state'].data.eta).toBe('3 min');
    // Layouts the update left out are kept.
    expect(sent.aps['content-state'].layouts).toEqual(DELIVERY.layouts);

    // A token registered after the update gets the current state at once.
    pushes = [];
    await glance.registerLiveActivityToken(
      's1',
      { activityId: activity.id, token: TOKEN.c },
      deps,
    );
    expect(pushes.map((push) => push.deviceToken)).toEqual([TOKEN.c]);
    expect(JSON.parse(pushes[0].payload).aps['content-state'].data.eta).toBe(
      '3 min',
    );

    // A dead update token goes; the device and its other tokens stay.
    pushes = [];
    refuse[TOKEN.b] = { status: 400, reason: 'BadDeviceToken' };
    await glance.endLiveActivity(APP, { id: activity.id }, deps);
    expect(
      (await db.query.appLiveActivityTokens.findMany()).map((row) => row.token),
    ).toEqual([TOKEN.c]);
    expect(
      (await db.query.notificationDestinations.findMany()).every(
        (row) => row.enabled,
      ),
    ).toBe(true);

    // A device whose notifications are off gets no catch-up either.
    pushes = [];
    await db
      .update(schema.notificationDestinations)
      .set({ enabled: false })
      .where(eq(schema.notificationDestinations.id, 'd1'));
    await glance.registerLiveActivityToken(
      's1',
      { activityId: activity.id, token: TOKEN.a },
      deps,
    );
    expect(pushes).toEqual([]);
  });

  it('skip devices whose notifications are off', async () => {
    await seed(['live-activity'], ['live-activity']);
    await glance.registerGlanceTokens('s1', { pushToStartToken: TOKEN.start1 });
    await glance.registerGlanceTokens('s2', { pushToStartToken: TOKEN.start2 });
    const first = await glance.startLiveActivity(APP, startInput(), deps);
    for (const [session, token] of [
      ['s1', TOKEN.a],
      ['s2', TOKEN.b],
    ] as const) {
      await glance.registerLiveActivityToken(session, {
        activityId: first.activity.id,
        token,
      });
    }
    await db
      .update(schema.notificationDestinations)
      .set({ enabled: false })
      .where(eq(schema.notificationDestinations.id, 'd2'));
    pushes = [];

    const second = await glance.startLiveActivity(APP, startInput(), deps);
    expect(second.delivery.ios).toEqual({ devices: 1, sent: 1, failed: 0 });
    expect(pushes.map((push) => push.deviceToken)).toEqual([TOKEN.start1]);
    pushes = [];
    const updated = await glance.updateLiveActivity(
      APP,
      { id: first.activity.id, data: { ...DELIVERY.data, eta: '1 min' } },
      deps,
    );
    expect(updated.delivery.ios).toEqual({ devices: 1, sent: 1, failed: 0 });
    expect(pushes.map((push) => push.deviceToken)).toEqual([TOKEN.a]);
  });

  it("keep to a device's own App when it is made for one", async () => {
    await seed(['live-activity'], ['live-activity']);
    await seedApp('other', SECRET, ['live-activity'], ['live-activity']);
    // `d1` is Hatch, `d2` an app made for `other`.
    await db
      .update(schema.notificationDestinations)
      .set({ onlyAppId: 'other' })
      .where(eq(schema.notificationDestinations.id, 'd2'));
    await glance.registerGlanceTokens('s1', { pushToStartToken: TOKEN.start1 });
    await glance.registerGlanceTokens('s2', { pushToStartToken: TOKEN.start2 });
    const tokens = () => pushes.splice(0).map((push) => push.deviceToken);
    const mine = await glance.startLiveActivity(APP, startInput(), deps);
    expect(tokens()).toEqual([TOKEN.start1]);
    const theirs = await glance.startLiveActivity('other', startInput(), deps);
    expect(tokens().sort()).toEqual([TOKEN.start1, TOKEN.start2]);

    // Update tokens it holds, and ones it registers late, follow the same rule.
    for (const [app, id, token, reached] of [
      [APP, mine.activity.id, TOKEN.a, []],
      ['other', theirs.activity.id, TOKEN.b, [TOKEN.b]],
    ] as const) {
      const activityId = id;
      await glance.registerLiveActivityToken('s2', { activityId, token }, deps);
      expect(tokens()).toEqual([]);
      await glance.updateLiveActivity(app, { id, data: { eta: '1' } }, deps);
      expect(tokens()).toEqual(reached);
      await glance.registerLiveActivityToken('s2', { activityId, token }, deps);
      expect(tokens()).toEqual(reached);
    }
  });

  it('catch up a late token only while the App may still update it', async () => {
    await seed(['live-activity'], ['live-activity']);
    const started = async () => {
      const { activity } = await glance.startLiveActivity(
        APP,
        startInput(),
        deps,
      );
      await glance.updateLiveActivity(
        APP,
        { id: activity.id, data: { ...DELIVERY.data, eta: '1 min' } },
        deps,
      );
      pushes = [];
      return activity.id;
    };
    const register = (activityId: string, token: string) =>
      glance.registerLiveActivityToken('s1', { activityId, token }, deps);

    // Revoked: the token is kept for an operator's end, but gets nothing.
    const revoked = await started();
    await db.delete(schema.appNativeGrants);
    await register(revoked, TOKEN.a);
    expect(pushes).toEqual([]);
    expect(
      (await db.query.appLiveActivityTokens.findMany()).map((row) => row.token),
    ).toEqual([TOKEN.a]);
    await db
      .insert(schema.appNativeGrants)
      .values({ appId: APP, capability: 'live-activity', grantedBy: 'agent' });

    // Archived: nothing either.
    const archived = await started();
    await archive(APP);
    await register(archived, TOKEN.b);
    expect(pushes).toEqual([]);

    // An end still reaches a late token, revoked or not: it only takes the
    // activity down, as an operator's end does.
    await db.delete(schema.appNativeGrants);
    await glance.endLiveActivityAsOperator(APP, revoked, deps);
    pushes = [];
    await register(revoked, TOKEN.c);
    expect(pushes.map((push) => push.deviceToken)).toEqual([TOKEN.c]);
    expect(JSON.parse(pushes[0].payload).aps.event).toBe('end');
  });

  it('end an activity past 8 hours before catching a late token up', async () => {
    await seed(['live-activity'], ['live-activity']);
    const start = new Date('2026-12-07T10:00:00Z');
    const { activity } = await glance.startLiveActivity(APP, startInput(), {
      ...deps,
      now: () => start,
    });
    pushes = [];
    const later = new Date(start.getTime() + 9 * 3600_000);
    await glance.registerLiveActivityToken(
      's1',
      { activityId: activity.id, token: TOKEN.a },
      { ...deps, now: () => later },
    );
    const row = await db.query.appLiveActivities.findFirst({
      where: { id: activity.id },
    });
    expect(row?.state).toBe('ended');
    expect(pushes.map((push) => push.deviceToken)).toEqual([TOKEN.a]);
    expect(JSON.parse(pushes[0].payload).aps.event).toBe('end');
  });

  it('stamp pushes in the order the changes were written', async () => {
    await seed(['live-activity'], ['live-activity']);
    const start = new Date('2026-12-07T10:00:00Z');
    const { activity } = await glance.startLiveActivity(APP, startInput(), {
      ...deps,
      now: () => start,
    });
    await glance.registerLiveActivityToken(
      's1',
      { activityId: activity.id, token: TOKEN.a },
      { ...deps, now: () => start },
    );
    pushes = [];
    // The second change began earlier but took the lock later.
    for (const [eta, at] of [
      ['5 min', 20_000],
      ['4 min', 10_000],
    ] as const) {
      await glance.updateLiveActivity(
        APP,
        { id: activity.id, data: { ...DELIVERY.data, eta } },
        { ...deps, now: () => new Date(start.getTime() + at) },
      );
    }
    // Two more changes within one second of the clock.
    for (const eta of ['3 min', '2 min']) {
      await glance.updateLiveActivity(
        APP,
        { id: activity.id, data: { ...DELIVERY.data, eta } },
        { ...deps, now: () => new Date(start.getTime() + 20_100) },
      );
    }
    const stamps = pushes.map((push) => JSON.parse(push.payload).aps.timestamp);
    expect(stamps).toHaveLength(4);
    // Each later than the one before: iOS keeps the newest timestamp.
    for (let index = 1; index < stamps.length; index += 1) {
      expect(stamps[index]).toBeGreaterThan(stamps[index - 1]);
    }
  });

  it("keep an activity's times on the clock while its pushes step ahead", async () => {
    await seed(['live-activity'], ['live-activity']);
    const start = new Date('2026-12-07T10:00:00Z');
    const { activity } = await glance.startLiveActivity(APP, startInput(), {
      ...deps,
      now: () => start,
    });
    await glance.registerLiveActivityToken(
      's1',
      { activityId: activity.id, token: TOKEN.a },
      { ...deps, now: () => start },
    );
    pushes = [];
    // Three updates and the end within the same second.
    const changedAt = new Date(start.getTime() + 100);
    const fixed = { ...deps, now: () => changedAt };
    const results = [];
    for (const eta of ['3 min', '2 min', '1 min']) {
      results.push(
        await glance.updateLiveActivity(
          APP,
          { id: activity.id, data: { ...DELIVERY.data, eta } },
          fixed,
        ),
      );
    }
    results.push(await glance.endLiveActivity(APP, { id: activity.id }, fixed));
    const stamps = pushes.map((push) => JSON.parse(push.payload).aps.timestamp);
    expect(stamps).toEqual([1, 2, 3, 4].map((s) => start.getTime() / 1000 + s));
    for (const result of results) {
      expect(result.activity.updatedAt).toBe(changedAt.toISOString());
    }
    expect(results.at(-1)!.activity.endedAt).toBe(changedAt.toISOString());
    const [listed] = (await glance.listLiveActivities(APP, {}, changedAt))
      .activities;
    expect(listed.updatedAt).toBe(changedAt.toISOString());
    expect(listed.endedAt).toBe(changedAt.toISOString());
  });

  it('list an activity with the time its last push carried', async () => {
    await seed(['live-activity'], ['live-activity']);
    const start = new Date('2026-12-07T10:00:00Z');
    const fixed = { ...deps, now: () => start };
    const { activity } = await glance.startLiveActivity(
      APP,
      startInput(),
      fixed,
    );
    const register = (at: Date) =>
      glance.registerLiveActivityToken(
        's1',
        { activityId: activity.id, token: TOKEN.a },
        { ...deps, now: () => at },
      );
    const pushed = () => JSON.parse(pushes.at(-1)!.payload).aps.timestamp;
    const listed = async (at: Date) => {
      const { activities } = await glance.listLiveActivities(APP, {}, at);
      return new Date(activities[0].pushAt).getTime() / 1000;
    };
    await register(start);
    // Several changes within one second run ahead of the clock.
    for (const eta of ['3 min', '2 min', '1 min']) {
      await glance.updateLiveActivity(
        APP,
        { id: activity.id, data: { ...DELIVERY.data, eta } },
        fixed,
      );
      expect(await listed(start)).toBe(pushed());
    }
    expect(await listed(start)).toBe(start.getTime() / 1000 + 3);
    await glance.endLiveActivity(APP, { id: activity.id }, fixed);
    expect(await listed(start)).toBe(pushed());
    // A token that comes late gets the end as of then.
    const late = new Date(start.getTime() + 3600_000);
    await register(late);
    expect(pushed()).toBe(late.getTime() / 1000);
    expect(await listed(late)).toBe(pushed());
  });

  it('catch up a token after an update in the same millisecond as the start', async () => {
    await seed(['live-activity'], ['live-activity']);
    const at = new Date('2026-12-07T10:00:00Z');
    const fixed = { ...deps, now: () => at };
    const { activity } = await glance.startLiveActivity(
      APP,
      startInput(),
      fixed,
    );
    await glance.updateLiveActivity(
      APP,
      { id: activity.id, data: { ...DELIVERY.data, eta: '1 min' } },
      fixed,
    );
    pushes = [];
    await glance.registerLiveActivityToken(
      's1',
      { activityId: activity.id, token: TOKEN.a },
      fixed,
    );
    expect(pushes.map((push) => push.deviceToken)).toEqual([TOKEN.a]);
    expect(JSON.parse(pushes[0].payload).aps['content-state'].data.eta).toBe(
      '1 min',
    );
  });

  it('forget a dead token only for the device it was sent to', async () => {
    await seed(['live-activity'], ['live-activity']);
    const { activity } = await glance.startLiveActivity(
      APP,
      startInput(),
      deps,
    );
    await glance.registerLiveActivityToken('s1', {
      activityId: activity.id,
      token: TOKEN.a,
    });
    // While the sandbox push is out, the token moves to another device;
    // the sandbox answer is about the old registration only.
    const moving = async (request: ApnsSendRequest) => {
      await glance.registerLiveActivityToken(
        's2',
        { activityId: activity.id, token: TOKEN.a },
        deps,
      );
      pushes.push(request);
      return { status: 410, reason: 'Unregistered' } as ApnsSendResult;
    };
    await glance.updateLiveActivity(
      APP,
      { id: activity.id, data: { ...DELIVERY.data, eta: '2 min' } },
      { send: moving },
    );
    expect(
      (await db.query.appLiveActivityTokens.findMany()).map((row) => [
        row.destinationId,
        row.token,
      ]),
    ).toEqual([['d2', TOKEN.a]]);
  });

  it('forget a dead token only while its device stays in the environment it was sent to', async () => {
    await seed(['live-activity'], ['live-activity']);
    await glance.registerGlanceTokens('s1', { pushToStartToken: TOKEN.start1 });
    // While each sandbox push is out, the device moves to production.
    const moving = async (request: ApnsSendRequest) => {
      await db
        .update(schema.notificationDestinations)
        .set({ apnsEnvironment: 'production' })
        .where(eq(schema.notificationDestinations.id, 'd1'));
      pushes.push(request);
      return { status: 410, reason: 'Unregistered' } as ApnsSendResult;
    };
    const { activity } = await glance.startLiveActivity(APP, startInput(), {
      send: moving,
    });
    const startTokens = await db.query.notificationGlanceTokens.findMany();
    expect(startTokens.map((row) => row.pushToStartToken)).toEqual([
      TOKEN.start1,
    ]);

    await db
      .update(schema.notificationDestinations)
      .set({ apnsEnvironment: 'sandbox' })
      .where(eq(schema.notificationDestinations.id, 'd1'));
    await glance.registerLiveActivityToken('s1', {
      activityId: activity.id,
      token: TOKEN.a,
    });
    await glance.updateLiveActivity(
      APP,
      { id: activity.id, data: { ...DELIVERY.data, eta: '2 min' } },
      { send: moving },
    );
    const updateTokens = await db.query.appLiveActivityTokens.findMany();
    expect(updateTokens.map((row) => row.token)).toEqual([TOKEN.a]);
  });

  it('forget a dead token when its device starts to name the default app meanwhile', async () => {
    await seed(['live-activity'], ['live-activity']);
    await glance.registerGlanceTokens('s1', { pushToStartToken: TOKEN.start1 });
    await glance.startLiveActivity(APP, startInput(), {
      send: async () => {
        await db
          .update(schema.notificationDestinations)
          .set({ apnsTopic: 'app.hatch.mobile' })
          .where(eq(schema.notificationDestinations.id, 'd1'));
        return { status: 410, reason: 'Unregistered' };
      },
    });
    const [row] = await db.query.notificationGlanceTokens.findMany();
    expect(row.pushToStartToken).toBeNull();
  });

  it('report the delivery when forgetting a dead token fails', async () => {
    await seed(['live-activity'], ['live-activity']);
    const { activity } = await glance.startLiveActivity(
      APP,
      startInput(),
      deps,
    );
    await glance.registerLiveActivityToken('s1', {
      activityId: activity.id,
      token: TOKEN.a,
    });
    refuse[TOKEN.a] = { status: 410, reason: 'Unregistered' };
    const failing = vi.spyOn(db, 'delete').mockImplementationOnce(() => {
      throw new Error('database unavailable');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const result = await glance.endLiveActivity(
        APP,
        { id: activity.id },
        deps,
      );
      expect(result.activity.state).toBe('ended');
      expect(result.delivery.ios).toEqual({ devices: 1, sent: 0, failed: 1 });
    } finally {
      failing.mockRestore();
      warn.mockRestore();
    }
  });

  it('pick push targets by the clock after the activity is written', async () => {
    await seed(['live-activity'], ['live-activity']);
    await glance.registerGlanceTokens('s1', { pushToStartToken: TOKEN.start1 });
    // s1 and s2 sign out an hour from now; the request began before then
    // and picks its devices after.
    const began = new Date();
    const after = new Date(began.getTime() + 2 * 3600_000);
    const advancing = () => {
      let calls = 0;
      return () => (calls++ === 0 ? began : after);
    };
    const started = await glance.startLiveActivity(APP, startInput(), {
      ...deps,
      now: advancing(),
    });
    expect(started.delivery.ios.devices).toBe(0);

    await glance.registerLiveActivityToken(
      's1',
      { activityId: started.activity.id, token: TOKEN.a },
      { ...deps, now: () => began },
    );
    pushes = [];
    const updated = await glance.updateLiveActivity(
      APP,
      { id: started.activity.id, data: { ...DELIVERY.data, eta: '2 min' } },
      { ...deps, now: advancing() },
    );
    expect(updated.delivery.ios.devices).toBe(0);
    expect(pushes).toEqual([]);
  });

  it('end an expired activity a second after its last update at least', async () => {
    await seed(['live-activity'], ['live-activity']);
    // Devices stay signed in for an hour: the cutoff falls within it.
    const lifetime = 8 * 3600_000;
    const start = new Date(Date.now() - lifetime + 600_000);
    const at = (ms: number) => ({
      ...deps,
      now: () => new Date(start.getTime() + ms),
    });
    const { activity } = await glance.startLiveActivity(
      APP,
      startInput(),
      at(0),
    );
    await glance.registerLiveActivityToken(
      's1',
      { activityId: activity.id, token: TOKEN.a },
      at(0),
    );
    pushes = [];
    // Three updates just before iOS ends it run past the 8 hours.
    for (const eta of ['3 min', '2 min', '1 min']) {
      await glance.updateLiveActivity(
        APP,
        { id: activity.id, data: { ...DELIVERY.data, eta } },
        at(lifetime - 1),
      );
    }
    const lastUpdate = JSON.parse(pushes.at(-1)!.payload).aps.timestamp;
    pushes = [];
    // A late token right after the cutoff gets the end.
    await glance.registerLiveActivityToken(
      's2',
      { activityId: activity.id, token: TOKEN.b },
      at(lifetime + 1),
    );
    const end = JSON.parse(pushes[0].payload).aps;
    expect(end.event).toBe('end');
    expect(end.timestamp).toBeGreaterThan(lastUpdate);
    const after = new Date(start.getTime() + lifetime + 1);
    const [listed] = (await glance.listLiveActivities(APP, {}, after))
      .activities;
    // Its times are when iOS ended it, not its push timestamp.
    const ended = new Date(start.getTime() + lifetime).toISOString();
    expect(listed.endedAt).toBe(ended);
    expect(listed.updatedAt).toBe(ended);
  });

  it('refuse a push over 4096 bytes before storing anything', async () => {
    await seed(['live-activity'], ['live-activity']);
    const bulky = Object.fromEntries(
      Array.from({ length: 24 }, (_, i) => [`k${i}`, 'x'.repeat(200)]),
    );
    const response = await call(
      'live-activities/start',
      startInput({ data: bulky }),
    );
    expect(response.status).toBe(413);
    expect(await errorOf(response)).toBe('GLANCE_PUSH_TOO_LARGE');
    expect(await db.query.appLiveActivities.findMany()).toEqual([]);

    const { activity } = await glance.startLiveActivity(
      APP,
      startInput(),
      deps,
    );
    await expect(
      glance.updateLiveActivity(APP, { id: activity.id, data: bulky }, deps),
    ).rejects.toMatchObject({ code: 'GLANCE_PUSH_TOO_LARGE' });
    const row = await db.query.appLiveActivities.findFirst({
      where: { id: activity.id },
    });
    expect(row?.document).toMatchObject({ data: DELIVERY.data });
  });

  it('keep one active activity per key and end them, also after 8 hours', async () => {
    await seed(['live-activity'], ['live-activity']);
    const first = await glance.startLiveActivity(
      APP,
      startInput({ key: 'trip' }),
      deps,
    );
    await expect(
      glance.startLiveActivity(APP, startInput({ key: 'trip' }), deps),
    ).rejects.toMatchObject({ code: 'GLANCE_ACTIVITY_KEY_IN_USE' });

    const ended = await glance.endLiveActivityAsOperator(
      APP,
      first.activity.id,
    );
    expect(ended.activity.state).toBe('ended');
    await expect(
      glance.updateLiveActivity(APP, { id: first.activity.id, data: {} }, deps),
    ).rejects.toMatchObject({ code: 'GLANCE_ACTIVITY_ENDED' });

    const second = await glance.startLiveActivity(
      APP,
      startInput({ key: 'trip' }),
      deps,
    );
    const later = new Date(Date.now() + 9 * 3600_000);
    const page = await glance.listLiveActivities(
      APP,
      { state: 'active' },
      later,
    );
    expect(page.activities).toEqual([]);
    const all = await glance.listLiveActivities(APP, { limit: 1 }, later);
    expect(all.activities.map((activity) => activity.id)).toEqual([
      second.activity.id,
    ]);
    expect(all.activities[0].state).toBe('ended');
    const rest = await glance.listLiveActivities(
      APP,
      { limit: 1, cursor: all.nextCursor! },
      later,
    );
    expect(rest.activities.map((activity) => activity.id)).toEqual([
      first.activity.id,
    ]);
    expect(rest.nextCursor).toBeNull();
    // The key is free again once iOS has ended the activity.
    await glance.startLiveActivity(APP, startInput({ key: 'trip' }), {
      ...deps,
      now: () => later,
    });
  });
});

describe('device glance tokens', () => {
  it('need the device registration and move with the phone', async () => {
    await seed([], []);
    await expect(
      glance.registerGlanceTokens('no-such-session', {
        pushToStartToken: TOKEN.a,
      }),
    ).rejects.toMatchObject({ code: 'DEVICE_NOT_REGISTERED' });
    await glance.registerGlanceTokens('s1', {
      pushToStartToken: TOKEN.a,
      widgetPushToken: TOKEN.b,
    });
    // The same phone, signed in again: its tokens move to the new session.
    await glance.registerGlanceTokens('s2', { pushToStartToken: TOKEN.a });
    // Omitted keeps a token; empty clears it.
    await glance.registerGlanceTokens('s1', { pushToStartToken: TOKEN.c });
    await glance.registerGlanceTokens('s1', { widgetPushToken: '' });
    const rows = await db.query.notificationGlanceTokens.findMany({
      orderBy: { destinationId: 'asc' },
    });
    expect(
      rows.map((row) => [
        row.destinationId,
        row.pushToStartToken,
        row.widgetPushToken,
      ]),
    ).toEqual([
      ['d1', TOKEN.c, null],
      ['d2', TOKEN.a, null],
    ]);
    // Removing the device removes its tokens.
    await db
      .delete(schema.notificationDestinations)
      .where(eq(schema.notificationDestinations.id, 'd2'));
    expect(await db.query.notificationGlanceTokens.findMany()).toHaveLength(1);
  });
});
