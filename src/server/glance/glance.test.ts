/**
 * Widgets and Live Activities from an App backend: the grant gate, the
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
const { liveActivityPayload } = await import('./payload');
const { closeApnsSessions } = await import('../notifications/apns/client');

const APP = 'glance-app';
const SECRET = 'glance-signing-secret';
const FIXTURES = path.resolve(
  import.meta.dirname,
  '../../../mobile/native/fixtures/glance',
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
  await db.insert(schema.apps).values({
    id: APP,
    slug: APP,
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
    signingSecret: SECRET,
    currentDeploymentId: `${APP}-deployment`,
  });
  await db.insert(schema.deployments).values({
    id: `${APP}-deployment`,
    appId: APP,
    version: 1,
    compatibilityVersion: 2,
    status: 'deployed',
    manifestNormalized: {
      id: APP,
      name: 'Glance App',
      app: { runtime: 'native', native: native.map((id) => ({ id })) },
      backend: { entry: 'backend/main.ts' },
    },
  });
  for (const capability of grants) {
    await db
      .insert(schema.appNativeGrants)
      .values({ appId: APP, capability, grantedBy: 'agent' });
  }
}

function call(action: string, payload: unknown, secret = SECRET) {
  const body = JSON.stringify(payload);
  const timestamp = String(Date.now());
  return handleGlanceRequest({
    request: new Request(
      `https://hatch.example.test/api/app/${APP}/glance/${action}`,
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
  await db.delete(schema.appNativeGrants);
  await db.delete(schema.deployments);
  await db.delete(schema.apps);
  await db.delete(schema.notificationDestinations);
  await db.delete(schema.session);
  await db.delete(schema.user);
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
    const body = JSON.stringify(widgetInput);
    const timestamp = String(Date.now());
    // The App is redeployed without the capability while its request's
    // body is still in flight.
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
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
        controller.enqueue(new TextEncoder().encode(body));
        controller.close();
      },
    });
    const response = await handleGlanceRequest({
      request: new Request(
        `https://hatch.example.test/api/app/${APP}/glance/widgets/update`,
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
    expect(response.status).toBe(403);
    expect(await errorOf(response)).toBe('GLANCE_NOT_GRANTED');
    expect(await db.query.appGlanceWidgets.findMany()).toEqual([]);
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

  it('stamp pushes in the order the changes were written', async () => {
    await seed(['live-activity'], ['live-activity']);
    const start = new Date('2026-12-07T10:00:00Z');
    const { activity } = await glance.startLiveActivity(APP, startInput(), {
      ...deps,
      now: () => start,
    });
    await glance.registerLiveActivityToken('s1', {
      activityId: activity.id,
      token: TOKEN.a,
    });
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
    const stamps = pushes.map((push) => JSON.parse(push.payload).aps.timestamp);
    expect(stamps).toHaveLength(2);
    expect(stamps[1]).toBeGreaterThanOrEqual(stamps[0]);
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
