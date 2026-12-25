import {
  createDecipheriv,
  createPublicKey,
  generateKeyPairSync,
  verify,
  type KeyObject,
} from 'node:crypto';
import http2 from 'node:http2';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('~/db', async () => {
  const { createTestDb } = await import('~/db/test-db');
  return createTestDb();
});

vi.stubEnv('APP_URL', 'https://hatch.example.test');
vi.stubEnv('SECRET', 'platform-secret');

const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
vi.stubEnv('HATCH_APNS_TEAM_ID', 'TEAM123456');
vi.stubEnv('HATCH_APNS_TOPIC', 'app.hatch.mobile');
vi.stubEnv('HATCH_APNS_SANDBOX_KEY_ID', 'KEY1234567');
vi.stubEnv('HATCH_APNS_SANDBOX_PRIVATE_KEY', pem.replaceAll('\n', '\\n'));

const { db, schema } = await import('~/db');
const service = await import('./service');
const { ingestNotification } = await import('./ingest');
const { claimDueDeliveries, pruneEndedDeviceDestinations, runClaimedDelivery } =
  await import('./dispatcher');
const { LOWEST_PRIORITY_RESULT, createDeviceAdapter } =
  await import('./adapters/device');
const { recallNotification, updateNotification } = await import('./lifecycle');
const credentials = await import('./apns/store');
const { parseApnsKey } = await import('./apns/credentials');
type DeliveryAdapter = import('./delivery').DeliveryAdapter;
const { closeApnsSessions, sendApnsRequest } = await import('./apns/client');
const { APNS_MAX_PAYLOAD_BYTES, pushAssociatedData } =
  await import('./apns/payload');

const DEVICE_KEY = Buffer.alloc(32, 9);
const KEY_ID = 'device-key-1';
const TOKEN = 'cd'.repeat(32);

type Seen = {
  headers: http2.IncomingHttpHeaders;
  body: string;
  /** The client's port: one for each HTTP/2 connection. */
  connection: number | undefined;
};
const seen: Seen[] = [];
let reply: { status: number; reason?: string; reset?: boolean } = {
  status: 200,
};
const apns = http2.createServer();
apns.on('stream', (stream: http2.ServerHttp2Stream, headers) => {
  let body = '';
  const connection = stream.session?.socket.remotePort;
  stream.on('data', (chunk) => (body += chunk));
  stream.on('end', () => {
    seen.push({ headers, body, connection });
    if (reply.reset) {
      stream.close(http2.constants.NGHTTP2_CANCEL);
      return;
    }
    stream.respond({ ':status': reply.status });
    stream.end(reply.reason ? JSON.stringify({ reason: reply.reason }) : '');
  });
});
await new Promise<void>((resolve) => apns.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${(apns.address() as AddressInfo).port}`;

const adapters = {
  device: createDeviceAdapter({
    origins: { sandbox: origin, production: origin },
  }),
  webhook: vi.fn<DeliveryAdapter>(),
  app: vi.fn<DeliveryAdapter>(),
};

function decrypt(payload: string) {
  const parsed = JSON.parse(payload) as {
    aps: { alert: { title: string; body: string } };
    h: { kid: string; c: string };
  };
  const sealed = Buffer.from(parsed.h.c, 'base64');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    DEVICE_KEY,
    sealed.subarray(0, 12),
  );
  decipher.setAAD(pushAssociatedData(parsed.h.kid));
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  const plain = Buffer.concat([
    decipher.update(sealed.subarray(12, sealed.length - 16)),
    decipher.final(),
  ]);
  return { alert: parsed.aps.alert, content: JSON.parse(plain.toString()) };
}

async function registerDevice() {
  await db
    .insert(schema.user)
    .values({ id: 'user-1', name: 'Owner', email: 'owner@example.test' });
  await db.insert(schema.session).values({
    id: 'session-1',
    token: 'session-token',
    userId: 'user-1',
    expiresAt: new Date(Date.now() + 3600_000),
    updatedAt: new Date(),
  });
  const device = await service.registerDevice({
    sessionId: 'session-1',
    userId: 'user-1',
    name: 'iPhone',
    platform: 'ios',
    apnsToken: TOKEN,
    apnsEnvironment: 'sandbox',
    e2eKeyId: KEY_ID,
    e2eKey: DEVICE_KEY.toString('base64url'),
  });
  await service.createRoute({
    sourceType: 'any',
    targetType: 'destination',
    targetId: device.id,
  });
  return device;
}

let channelId = '';

async function deliver(
  title: string,
  body: string | null,
  link: { url: string | null; autoOpenUrl: boolean } = {
    url: null,
    autoOpenUrl: false,
  },
  priority: -2 | -1 | 0 | 1 = 0,
) {
  const { id } = await ingestNotification({
    source: { type: 'channel', channelId, name: 'Monitoring' },
    kind: { kind: 'alert', name: 'Alert' },
    push: {
      kind: 'alert',
      format: 'text',
      title,
      body,
      summary: null,
      markdown: null,
      content: null,
      ...link,
      priority,
      data: null,
      reply: null,
      dedupeKey: null,
      occurredAt: null,
    },
  });
  for (const claimed of await claimDueDeliveries(5)) {
    await runClaimedDelivery(claimed, adapters);
  }
  return (await service.getNotification(id)).deliveryList[0];
}

beforeEach(async () => {
  await db.delete(schema.notifications);
  await db.delete(schema.notificationRoutes);
  await db.delete(schema.notificationDestinations);
  await db.delete(schema.notificationGroups);
  await db.delete(schema.notificationChannels);
  await db.delete(schema.apnsCredentials);
  await db.delete(schema.user);
  channelId = (
    await service.createChannel({
      name: 'Monitoring',
      kinds: [{ kind: 'alert', name: 'Alert' }],
    })
  ).channel.id;
  seen.length = 0;
  reply = { status: 200 };
});

afterAll(() => {
  closeApnsSessions();
  apns.close();
  vi.unstubAllEnvs();
});

describe('APNs delivery', () => {
  it('sends a token-authenticated push whose content only the device can read', async () => {
    await registerDevice();
    const delivery = await deliver('Disk full', 'db-1 is at 98%');
    expect(delivery.status).toBe('succeeded');

    const [request] = seen;
    expect(request.headers[':path']).toBe(`/3/device/${TOKEN}`);
    expect(request.headers['apns-topic']).toBe('app.hatch.mobile');
    expect(request.headers['apns-push-type']).toBe('alert');

    const [header, claims, signature] = String(request.headers.authorization)
      .replace(/^bearer /, '')
      .split('.');
    expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({
      alg: 'ES256',
      kid: 'KEY1234567',
    });
    expect(
      JSON.parse(Buffer.from(claims, 'base64url').toString()),
    ).toMatchObject({ iss: 'TEAM123456' });
    expect(
      verify(
        'sha256',
        Buffer.from(`${header}.${claims}`),
        { key: createPublicKey(privateKey), dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature, 'base64url'),
      ),
    ).toBe(true);

    expect(request.body).not.toContain('Disk full');
    const { alert, content } = decrypt(request.body);
    expect(alert).toEqual({ title: 'Hatch', body: 'New notification' });
    expect(content).toMatchObject({
      v: 1,
      o: 'https://hatch.example.test',
      t: 'Disk full',
      b: 'db-1 is at 98%',
      s: 'Monitoring',
      k: 'Alert',
    });
  });

  it('shortens long bodies to fit the APNs payload limit', async () => {
    await registerDevice();
    await deliver('Report', 'é'.repeat(4000));
    const [request] = seen;
    expect(Buffer.byteLength(request.body)).toBeLessThanOrEqual(
      APNS_MAX_PAYLOAD_BYTES,
    );
    expect(decrypt(request.body).content.b.endsWith('…')).toBe(true);
  });

  it('tells the phone to open the URL on tap only when asked', async () => {
    await registerDevice();
    const url = 'https://tracking.example.com/123';
    await deliver('Shipped', null, { url, autoOpenUrl: true });
    await deliver('Shipped', null, { url, autoOpenUrl: false });
    const [opens, shows] = seen.map((request) => decrypt(request.body).content);
    expect(opens).toMatchObject({ u: url, ao: true });
    expect(shows.u).toBe(url);
    expect(shows).not.toHaveProperty('ao');
  });

  it('keeps a URL that opens on tap over the full title', async () => {
    await registerDevice();
    const url = `https://tracking.example.com/${'x'.repeat(2000)}`;
    const title = 'é'.repeat(600);
    await deliver(title, null, { url, autoOpenUrl: true });
    await deliver(title, null, { url, autoOpenUrl: false });
    const [opens, shows] = seen.map((request) => {
      expect(Buffer.byteLength(request.body)).toBeLessThanOrEqual(
        APNS_MAX_PAYLOAD_BYTES,
      );
      return decrypt(request.body).content;
    });
    expect(opens).toMatchObject({ u: url, ao: true });
    expect(opens.t.endsWith('…')).toBe(true);
    expect(shows).toMatchObject({ u: null, t: title });
  });

  it('drops opening on tap together with a URL that cannot fit', async () => {
    await registerDevice();
    await deliver('Shipped', null, {
      url: `https://tracking.example.com/${'x'.repeat(3500)}`,
      autoOpenUrl: true,
    });
    const { content } = decrypt(seen[0].body);
    expect(content).toMatchObject({ u: null, t: 'Shipped' });
    expect(content).not.toHaveProperty('ao');
  });

  it('disables a device APNs no longer recognizes', async () => {
    const device = await registerDevice();
    reply = { status: 410, reason: 'Unregistered' };
    const delivery = await deliver('Hello', null);
    expect(delivery).toMatchObject({ status: 'failed', httpStatus: 410 });
    const [stored] = await service.listDestinations();
    expect(stored).toMatchObject({ id: device.id, enabled: false });
  });

  it('removes a device whose sign-in session ended without contacting APNs', async () => {
    await registerDevice();
    await db
      .update(schema.session)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.session.id, 'session-1'));
    const delivery = await deliver('Hello', null);
    expect(delivery.status).toBe('failed');
    expect(seen).toHaveLength(0);
    expect(await service.listDestinations()).toEqual([]);
    expect(await service.listRoutes()).toEqual([]);
  });

  it('prunes ended devices that receive nothing and keeps live ones', async () => {
    const live = await registerDevice();
    await db.insert(schema.session).values({
      id: 'session-2',
      token: 'session-token-2',
      userId: 'user-1',
      expiresAt: new Date(Date.now() - 1000),
      updatedAt: new Date(),
    });
    const ended = await service.registerDevice({
      sessionId: 'session-2',
      userId: 'user-1',
      name: 'Old iPhone',
      platform: 'ios',
      apnsToken: 'ef'.repeat(32),
      apnsEnvironment: 'sandbox',
      e2eKeyId: KEY_ID,
      e2eKey: DEVICE_KEY.toString('base64url'),
    });
    await service.updateDestination({ id: ended.id, enabled: false });
    const webhook = await service.createWebhook({
      name: 'Hook',
      url: 'https://hooks.example.test/in',
    });

    expect(await pruneEndedDeviceDestinations()).toBe(1);
    expect(
      (await service.listDestinations()).map((entry) => entry.id).sort(),
    ).toEqual([live.id, webhook.destination.id].sort());
  });

  it('keeps the device enabled when this instance credentials are rejected', async () => {
    const device = await registerDevice();
    reply = { status: 403, reason: 'InvalidProviderToken' };
    const delivery = await deliver('Hello', null);
    expect(delivery.status).toBe('failed');
    const [stored] = await service.listDestinations();
    expect(stored).toMatchObject({ id: device.id, enabled: true });
    expect(stored.lastError).toContain('InvalidProviderToken');
  });

  it('retries throttled pushes', async () => {
    await registerDevice();
    reply = { status: 429, reason: 'TooManyRequests' };
    expect((await deliver('Hello', null)).status).toBe('pending');
  });

  it('retries a push whose stream closes before APNs responds', async () => {
    await registerDevice();
    reply = { status: 200, reset: true };
    const delivery = await deliver('Hello', null);
    expect(delivery).toMatchObject({ status: 'pending', httpStatus: null });
    expect(delivery.lastError).toContain('without a response');
  });
  it('preserves default alerts across silent corrections and keeps recalls silent', async () => {
    await registerDevice();
    await deliver('Disk full', 'db-1 is at 98%');
    const id = decrypt(seen[0].body).content.id as string;
    const sender = { type: 'channel' as const, channelId };
    const runDue = async () => {
      for (const claimed of await claimDueDeliveries(5)) {
        await runClaimedDelivery(claimed, adapters);
      }
    };
    const expectAlert = (revision: number, title: string) => {
      const push = seen.at(-1)!;
      expect(push.headers['apns-collapse-id']).toBe(id);
      expect(JSON.parse(push.body).aps).toMatchObject({ sound: 'default' });
      expect(JSON.parse(push.body).aps).not.toHaveProperty(
        'interruption-level',
      );
      expect(decrypt(push.body).content).toMatchObject({
        id,
        t: title,
        r: revision,
        e: 'u',
        a: true,
      });
    };

    await updateNotification(sender, { id, title: 'Disk at 99%' });
    await runDue();
    expectAlert(2, 'Disk at 99%');
    const editedAt = (await service.getNotification(id)).editedAt;

    // Unchanged content still alerts without pretending the content was edited.
    expect(
      await updateNotification(sender, { id, title: 'Disk at 99%' }),
    ).toMatchObject({ changed: true, revision: 3 });
    await runDue();
    expectAlert(3, 'Disk at 99%');
    expect((await service.getNotification(id)).editedAt).toBe(editedAt);

    await updateNotification(sender, { id });
    await updateNotification(sender, { id, title: 'Corrected', silent: true });
    await runDue();
    expectAlert(5, 'Corrected');

    await updateNotification(sender, {
      id,
      body: 'Quiet correction',
      silent: true,
    });
    await runDue();
    expect(JSON.parse(seen.at(-1)!.body).aps).toMatchObject({
      'interruption-level': 'passive',
    });
    expect(JSON.parse(seen.at(-1)!.body).aps).not.toHaveProperty('sound');
    expect(decrypt(seen.at(-1)!.body).content).not.toHaveProperty('a');
    expect(
      await updateNotification(sender, {
        id,
        body: 'Quiet correction',
        silent: true,
      }),
    ).toMatchObject({ changed: false, revision: 6 });

    await updateNotification(sender, { id });
    await recallNotification(sender, id);
    await runDue();
    expect(JSON.parse(seen.at(-1)!.body).aps).not.toHaveProperty('sound');
    expect(decrypt(seen.at(-1)!.body).content).toMatchObject({ e: 'r', r: 8 });
    expect(decrypt(seen.at(-1)!.body).content).not.toHaveProperty('a');
    expect(seen).toHaveLength(6);
  });

  it('replaces an edited push silently and recalls without its content', async () => {
    await registerDevice();
    await deliver('Disk full', 'db-1 is at 98%', {
      url: 'https://status.example.com/db-1',
      autoOpenUrl: true,
    });
    const id = decrypt(seen[0].body).content.id as string;
    const sender = { type: 'channel' as const, channelId };
    const runDue = async () => {
      for (const claimed of await claimDueDeliveries(5)) {
        await runClaimedDelivery(claimed, adapters);
      }
    };

    await updateNotification(sender, {
      id,
      title: 'Disk at 99%',
      silent: true,
    });
    await runDue();
    const edit = JSON.parse(seen[1].body) as { aps: Record<string, unknown> };
    expect(seen[1].headers['apns-collapse-id']).toBe(id);
    expect(edit.aps).not.toHaveProperty('sound');
    expect(edit.aps['interruption-level']).toBe('passive');
    expect(decrypt(seen[1].body).content).toMatchObject({
      id,
      t: 'Disk at 99%',
      b: 'db-1 is at 98%',
      ao: true,
      r: 2,
      e: 'u',
    });

    await recallNotification(sender, id);
    await runDue();
    expect(seen).toHaveLength(3);
    expect(seen[2].headers['apns-collapse-id']).toBe(id);
    expect(seen[2].body).not.toContain('Disk');
    const { content } = decrypt(seen[2].body);
    expect(content).toMatchObject({ id, b: null, u: null, r: 3, e: 'r' });
    expect(content).not.toHaveProperty('ao');
    expect(content.t).not.toContain('Disk');
    expect(JSON.parse(seen[2].body).aps).not.toHaveProperty('sound');
  });
});

describe('APNs priority', () => {
  const noLink = { url: null, autoOpenUrl: false };
  const sender = () => ({ type: 'channel' as const, channelId });
  const runDue = async () => {
    for (const claimed of await claimDueDeliveries(5)) {
      await runClaimedDelivery(claimed, adapters);
    }
  };
  const apsOf = (request: Seen) =>
    (JSON.parse(request.body) as { aps: Record<string, unknown> }).aps;

  it('arrives quietly when low, normally at 0 and time-sensitive when high', async () => {
    await registerDevice();
    await deliver('Low', null, noLink, -1);
    await deliver('Normal', null, noLink, 0);
    await deliver('High', null, noLink, 1);
    const [low, normal, high] = seen.map(apsOf);

    expect(low).not.toHaveProperty('sound');
    expect(low['interruption-level']).toBe('passive');
    expect(normal.sound).toBe('default');
    expect(normal).not.toHaveProperty('interruption-level');
    expect(high.sound).toBe('default');
    expect(high['interruption-level']).toBe('time-sensitive');
    for (const aps of [low, normal, high]) {
      expect(aps['mutable-content']).toBe(1);
      expect(aps.alert).toEqual({ title: 'Hatch', body: 'New notification' });
    }
  });

  it('preserves high priority for default edits and lets silent edits suppress it', async () => {
    await registerDevice();
    await deliver('Outage', null, noLink, 1);
    const id = decrypt(seen[0].body).content.id as string;
    await updateNotification(sender(), {
      id,
      title: 'Outage resolved',
      silent: true,
    });
    await runDue();
    expect(seen).toHaveLength(2);
    expect(apsOf(seen[1])).not.toHaveProperty('sound');
    expect(apsOf(seen[1])['interruption-level']).toBe('passive');
    await updateNotification(sender(), { id });
    await runDue();
    expect(apsOf(seen[2])).toMatchObject({
      sound: 'default',
      'interruption-level': 'time-sensitive',
    });
    expect(decrypt(seen[2].body).content).toMatchObject({ e: 'u', a: true });
  });

  it('keeps low-priority edits passive even with the default alert request', async () => {
    await registerDevice();
    await deliver('Low', null, noLink, -1);
    const id = decrypt(seen[0].body).content.id as string;
    await updateNotification(sender(), { id, title: 'Corrected' });
    await runDue();
    expect(apsOf(seen[1])['interruption-level']).toBe('passive');
    expect(apsOf(seen[1])).not.toHaveProperty('sound');
    expect(decrypt(seen[1].body).content).not.toHaveProperty('a');
  });

  it('never pushes lowest priority, nor its edits and recalls', async () => {
    await registerDevice();
    const delivery = await deliver('Nightly report', 'All green', noLink, -2);
    expect(seen).toHaveLength(0);
    expect(delivery).toMatchObject({
      status: 'succeeded',
      result: LOWEST_PRIORITY_RESULT,
    });

    const [{ id }] = (await service.listNotifications({})).items;
    await updateNotification(sender(), { id, title: 'Nightly report (late)' });
    await runDue();
    await recallNotification(sender(), id);
    await runDue();
    expect(seen).toHaveLength(0);
    const detail = await service.getNotification(id);
    expect(detail.priority).toBe(-2);
    expect(detail.deliveryList[0]).toMatchObject({
      status: 'succeeded',
      result: LOWEST_PRIORITY_RESULT,
    });
  });
});

describe('device refresh', () => {
  const refresh = (apnsToken: string, apnsTopic?: string) =>
    service.registerDevice({
      sessionId: 'session-1',
      userId: 'user-1',
      name: 'iPhone',
      platform: 'ios',
      apnsToken,
      apnsTopic,
      apnsEnvironment: 'sandbox',
      e2eKeyId: KEY_ID,
      e2eKey: DEVICE_KEY.toString('base64url'),
    });

  /** Deliver a push that APNs calls dead; `meanwhile` runs while it is out. */
  const failDuring = async (meanwhile: () => Promise<unknown>) => {
    const failing = {
      ...adapters,
      device: createDeviceAdapter({
        send: async () => {
          await meanwhile();
          return { status: 410, reason: 'Unregistered' };
        },
      }),
    };
    await ingestNotification({
      source: { type: 'channel', channelId, name: 'Monitoring' },
      kind: { kind: 'alert', name: 'Alert' },
      push: {
        kind: 'alert',
        format: 'text',
        title: 'Hello',
        body: null,
        summary: null,
        markdown: null,
        content: null,
        url: null,
        reply: null,
        autoOpenUrl: false,
        priority: 0,
        data: null,
        dedupeKey: null,
        occurredAt: null,
      },
    });
    for (const claimed of await claimDueDeliveries(5)) {
      await runClaimedDelivery(claimed, failing);
    }
    const [stored] = await service.listDestinations();
    return stored;
  };

  it('does not disable a token the phone registered while the old one failed', async () => {
    const device = await registerDevice();
    expect(await failDuring(() => refresh('ab'.repeat(32)))).toMatchObject({
      id: device.id,
      enabled: true,
    });
  });

  it('does not disable a device that named another app while the push failed', async () => {
    await registerDevice();
    expect(
      await failDuring(() => refresh(TOKEN, 'com.example.todo')),
    ).toMatchObject({ enabled: true });
    // Naming the default app changes nothing about what the push was for.
    await refresh(TOKEN);
    expect(
      await failDuring(() => refresh(TOKEN, 'app.hatch.mobile')),
    ).toMatchObject({ enabled: false });
  });

  it('keeps a renamed device name when the phone registers again', async () => {
    const device = await registerDevice();
    await service.updateDestination({ id: device.id, name: 'Work phone' });
    await refresh(TOKEN);
    const [stored] = await service.listDestinations();
    expect(stored).toMatchObject({ id: device.id, name: 'Work phone' });
  });

  it('keeps routes and groups when push is turned off and on in the app', async () => {
    const device = await registerDevice();
    const group = await service.createGroup({
      name: 'Phones',
      destinationIds: [device.id],
    });
    await service.unregisterDevice('session-1');
    expect((await service.listDestinations())[0]).toMatchObject({
      id: device.id,
      enabled: false,
    });
    await expect(
      service.updateDestination({ id: device.id, enabled: true }),
    ).rejects.toThrow('turned off on this device');

    expect(await refresh(TOKEN)).toMatchObject({
      id: device.id,
      enabled: true,
      groupIds: [group.id],
    });
    expect(await service.listRoutes()).toHaveLength(1);
  });

  it('keeps a device the user disabled disabled when the app re-registers', async () => {
    const device = await registerDevice();
    await service.updateDestination({ id: device.id, enabled: false });
    expect(await refresh(TOKEN)).toMatchObject({ enabled: false });
    expect(await refresh('ab'.repeat(32))).toMatchObject({ enabled: false });
  });

  it('revives a device APNs disabled only once it presents a new token', async () => {
    await registerDevice();
    reply = { status: 410, reason: 'Unregistered' };
    await deliver('Hello', null);
    expect(await refresh(TOKEN)).toMatchObject({ enabled: false });
    expect(await refresh('ab'.repeat(32))).toMatchObject({
      enabled: true,
      lastError: null,
    });
  });

  it('is the same device whether or not it names the default app', async () => {
    const device = await registerDevice();
    const group = await service.createGroup({
      name: 'Phones',
      destinationIds: [device.id],
    });
    for (const topic of ['app.hatch.mobile', undefined, 'app.hatch.mobile']) {
      expect(await refresh(TOKEN, topic)).toMatchObject({
        id: device.id,
        enabled: true,
        groupIds: [group.id],
        device: { topic: 'app.hatch.mobile', pushCredential: 'ready' },
      });
      seen.length = 0;
      await deliver('Hello', null);
      expect(seen.map((request) => request.headers['apns-topic'])).toEqual([
        'app.hatch.mobile',
      ]);
    }
    expect(await service.listDestinations()).toHaveLength(1);
    expect(await service.listRoutes()).toHaveLength(1);
  });

  it('revives a refused token once the device names another app', async () => {
    await registerDevice();
    reply = { status: 400, reason: 'DeviceTokenNotForTopic' };
    await deliver('Hello', null);
    // The default app by name is what it was refused for.
    expect(await refresh(TOKEN, 'app.hatch.mobile')).toMatchObject({
      enabled: false,
    });
    expect(await refresh(TOKEN, 'com.example.todo')).toMatchObject({
      enabled: true,
      lastError: null,
    });
  });
});

describe('groups that auto-add devices', () => {
  it('add newly registered devices, but not webhooks', async () => {
    const auto = await service.createGroup({
      name: 'All phones',
      autoAddDevices: true,
    });
    const manual = await service.createGroup({ name: 'Manual' });
    expect(auto.destinationIds).toEqual([]);

    const device = await registerDevice();
    const webhook = await service.createWebhook({
      name: 'Later',
      url: 'https://hooks.example.test/later',
    });
    const groups = await service.listGroups();
    expect(groups.find((group) => group.id === auto.id)).toMatchObject({
      autoAddDevices: true,
      destinationIds: [device.id],
    });
    expect(groups.find((group) => group.id === manual.id)).toMatchObject({
      autoAddDevices: false,
      destinationIds: [],
    });
    expect(webhook.destination.groupIds).toEqual([]);
  });

  it('keep a removed device out when the phone registers again', async () => {
    const group = await service.createGroup({
      name: 'All phones',
      autoAddDevices: true,
    });
    const device = await registerDevice();
    expect(device.groupIds).toEqual([group.id]);
    await service.updateGroup({ id: group.id, destinationIds: [] });

    const again = await service.registerDevice({
      sessionId: 'session-1',
      userId: 'user-1',
      name: 'iPhone',
      platform: 'ios',
      apnsToken: TOKEN,
      apnsEnvironment: 'sandbox',
      e2eKeyId: KEY_ID,
      e2eKey: DEVICE_KEY.toString('base64url'),
    });
    expect(again).toMatchObject({ id: device.id, groupIds: [] });
  });
});

describe('apps with their own APNs key', () => {
  const TODO = 'com.example.todo';
  const newKey = () => {
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    return {
      publicKey: pair.publicKey,
      p8: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    };
  };
  const todoKey = newKey();
  const addTodoKey = (extra = {}) =>
    credentials.createApnsCredential({
      topic: TODO,
      teamId: 'TEAMTODO01',
      keyId: 'TODOKEY001',
      privateKey: todoKey.p8,
      production: false,
      sandbox: true,
      ...extra,
    });

  /** Another signed-in phone running the app `topic`, routed to as well. */
  async function registerApp(
    n: number,
    apnsTopic: string,
    apnsEnvironment: 'sandbox' | 'production' = 'sandbox',
  ) {
    await db.insert(schema.session).values({
      id: `session-${n}`,
      token: `session-token-${n}`,
      userId: 'user-1',
      expiresAt: new Date(Date.now() + 3600_000),
      updatedAt: new Date(),
    });
    const device = await service.registerDevice({
      sessionId: `session-${n}`,
      userId: 'user-1',
      name: `Phone ${n}`,
      platform: 'ios',
      apnsToken: String(n).repeat(64),
      apnsEnvironment,
      apnsTopic,
      e2eKeyId: KEY_ID,
      e2eKey: DEVICE_KEY.toString('base64url'),
    });
    await service.createRoute({
      sourceType: 'any',
      targetType: 'destination',
      targetId: device.id,
    });
    return device.id;
  }

  const signer = (request: Seen) => {
    const [header, claims, signature] = String(request.headers.authorization)
      .replace(/^bearer /, '')
      .split('.');
    return {
      keyId: JSON.parse(Buffer.from(header, 'base64url').toString()).kid,
      teamId: JSON.parse(Buffer.from(claims, 'base64url').toString()).iss,
      signedBy: (publicKey: KeyObject) =>
        verify(
          'sha256',
          Buffer.from(`${header}.${claims}`),
          { key: publicKey, dsaEncoding: 'ieee-p1363' },
          Buffer.from(signature, 'base64url'),
        ),
    };
  };
  const byTopic = (topic: string) =>
    seen.find((request) => request.headers['apns-topic'] === topic)!;
  const deliveriesOf = async () => {
    const { items } = await service.listNotifications({ limit: 1 });
    const { deliveryList } = await service.getNotification(items[0].id);
    return new Map(deliveryList.map((entry) => [entry.destinationId, entry]));
  };
  const destination = async (id: string) =>
    (await service.listDestinations()).find((entry) => entry.id === id)!;

  it('signs each push with the key of its device’s app, on its own connection', async () => {
    const official = await registerDevice();
    const todo = await registerApp(2, TODO);
    const unknown = await registerApp(3, 'com.example.other');
    await addTodoKey();
    await deliver('Hello', null);

    expect(seen).toHaveLength(2);
    const mine = byTopic('app.hatch.mobile');
    const theirs = byTopic(TODO);
    expect(signer(mine)).toMatchObject({
      keyId: 'KEY1234567',
      teamId: 'TEAM123456',
    });
    expect(signer(theirs)).toMatchObject({
      keyId: 'TODOKEY001',
      teamId: 'TEAMTODO01',
    });
    expect(signer(theirs).signedBy(todoKey.publicKey)).toBe(true);
    // APNs refuses a second team or key on a connection.
    expect(mine.connection).not.toBe(theirs.connection);

    // The app without a key fails alone, saying so; its device stays on.
    const deliveries = await deliveriesOf();
    expect(deliveries.get(official.id)?.status).toBe('succeeded');
    expect(deliveries.get(todo)?.status).toBe('succeeded');
    expect(deliveries.get(unknown)).toMatchObject({
      status: 'failed',
      lastError: expect.stringContaining('No APNs key for com.example.other.'),
    });
    expect(await destination(unknown)).toMatchObject({
      enabled: true,
      device: { topic: 'com.example.other', pushCredential: 'no_credential' },
    });
    expect((await destination(todo)).device).toMatchObject({
      topic: TODO,
      pushCredential: 'ready',
    });
    expect((await destination(official.id)).device).toMatchObject({
      topic: 'app.hatch.mobile',
      pushCredential: 'ready',
    });
  });

  it('tells a missing environment from a missing key', async () => {
    await registerDevice();
    const phone = await registerApp(2, TODO, 'production');
    await addTodoKey();
    await deliver('Hello', null);
    expect((await deliveriesOf()).get(phone)?.lastError).toContain(
      `No APNs production key for ${TODO}.`,
    );
    expect((await destination(phone)).device?.pushCredential).toBe(
      'no_environment_key',
    );
  });

  it('uses a replaced key at once, also under the same key id', async () => {
    await registerDevice();
    const phone = await registerApp(2, TODO);
    const { id } = await addTodoKey();
    await deliver('Before', null);
    const before = byTopic(TODO);
    await db
      .update(schema.notificationDestinations)
      .set({ lastError: 'APNs rejected the push (403 InvalidProviderToken).' })
      .where(eq(schema.notificationDestinations.id, phone));

    const next = newKey();
    await credentials.replaceApnsCredential({
      id,
      keyId: 'TODOKEY001',
      privateKey: next.p8,
    });
    expect((await destination(phone)).lastError).toBeNull();
    seen.length = 0;
    await deliver('After', null);
    const after = byTopic(TODO);
    expect(signer(after)).toMatchObject({
      keyId: 'TODOKEY001',
      teamId: 'TEAMTODO01',
    });
    expect(signer(after).signedBy(next.publicKey)).toBe(true);
    expect(after.connection).not.toBe(before.connection);
  });

  it('keeps the devices of a deleted key until their app has one again', async () => {
    await registerDevice();
    const phone = await registerApp(2, TODO);
    const { id } = await addTodoKey();
    expect((await credentials.listApnsCredentials()).credentials).toMatchObject(
      [{ id, deviceCount: 1 }],
    );
    expect(await credentials.deleteApnsCredential(id)).toEqual({
      devicesWithoutKey: 1,
    });
    await deliver('Without', null);
    expect((await deliveriesOf()).get(phone)?.status).toBe('failed');
    expect(await destination(phone)).toMatchObject({ enabled: true });

    await addTodoKey();
    await deliver('Again', null);
    expect((await deliveriesOf()).get(phone)?.status).toBe('succeeded');
  });

  it('puts a stored key for the default app before the default, where it serves', async () => {
    const unnamed = await registerDevice();
    const named = await registerApp(2, 'app.hatch.mobile');
    const { id } = await addTodoKey({
      topic: 'app.hatch.mobile',
      teamId: 'TEAM123456',
    });
    expect(await credentials.listApnsCredentials()).toMatchObject({
      defaultCredential: {
        deviceCount: 0,
        overriddenProduction: false,
        overriddenSandbox: true,
      },
      credentials: [{ id, deviceCount: 2 }],
    });
    await deliver('Stored', null);
    expect(seen.map((request) => signer(request).keyId)).toEqual([
      'TODOKEY001',
      'TODOKEY001',
    ]);

    // Without it, both devices are back on the default key.
    expect(await credentials.deleteApnsCredential(id)).toEqual({
      devicesWithoutKey: 0,
    });
    seen.length = 0;
    await deliver('Default', null);
    expect(seen.map((request) => signer(request).keyId)).toEqual([
      'KEY1234567',
      'KEY1234567',
    ]);
    const deliveries = await deliveriesOf();
    for (const device of [unnamed.id, named])
      expect(deliveries.get(device)?.status).toBe('succeeded');
  });

  it('counts the devices only a stored key serves', async () => {
    // The default key has no production environment here.
    await registerDevice();
    await registerApp(2, 'app.hatch.mobile', 'production');
    await registerApp(3, 'app.hatch.mobile', 'production');
    const { id } = await addTodoKey({
      topic: 'app.hatch.mobile',
      teamId: 'TEAM123456',
      production: true,
    });
    expect((await credentials.listApnsCredentials()).credentials).toMatchObject(
      [{ id, deviceCount: 3, devicesWithoutKey: 2 }],
    );
    expect(await credentials.deleteApnsCredential(id)).toEqual({
      devicesWithoutKey: 2,
    });
  });

  it('changes the team and environments of a replaced key', async () => {
    await registerDevice();
    await registerApp(2, TODO);
    const sandbox = await addTodoKey();
    const production = await addTodoKey({ production: true, sandbox: false });
    const replace = (id: string, extra: object) =>
      credentials.replaceApnsCredential({
        id,
        keyId: 'TODOKEY002',
        privateKey: todoKey.p8,
        ...extra,
      });
    const rejected = (code: string) => ({ code: `notifications.${code}` });

    await expect(
      replace(sandbox.id, { production: false, sandbox: false }),
    ).rejects.toMatchObject(rejected('apnsEnvironmentRequired'));
    // Leaving one out keeps it, so this asks for none as well.
    await expect(replace(sandbox.id, { sandbox: false })).rejects.toMatchObject(
      rejected('apnsEnvironmentRequired'),
    );
    await expect(
      replace(sandbox.id, { production: true, sandbox: true }),
    ).rejects.toMatchObject(rejected('apnsCredentialExists'));
    const { credentials: kept } = await credentials.listApnsCredentials();
    expect(kept.find((entry) => entry.id === sandbox.id)).toEqual(sandbox);

    // An app moves to another team one key at a time.
    for (const { id } of [sandbox, production])
      expect(await replace(id, { teamId: 'TEAMMOVED1' })).toMatchObject({
        teamId: 'TEAMMOVED1',
        keyId: 'TODOKEY002',
      });
    await deliver('Moved', null);
    expect(signer(byTopic(TODO)).teamId).toBe('TEAMMOVED1');

    // Once the other key is gone, this one can take over its environment.
    await credentials.deleteApnsCredential(production.id);
    expect(
      await replace(sandbox.id, { production: true, sandbox: true }),
    ).toMatchObject({ production: true, sandbox: true });
  });

  it('keeps a replaced key of the default app in the default team', async () => {
    const { id } = await addTodoKey({
      topic: 'app.hatch.mobile',
      teamId: 'TEAM123456',
    });
    await expect(
      credentials.replaceApnsCredential({
        id,
        keyId: 'TODOKEY002',
        privateKey: todoKey.p8,
        teamId: 'TEAMMOVED1',
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'notifications.apnsTeamMismatch',
    });
  });

  it('stores the private key encrypted and never shows it', async () => {
    const created = await addTodoKey();
    const [row] = await db.query.apnsCredentials.findMany();
    const secret = todoKey.p8.split('\n')[1];
    const shown = JSON.stringify([
      created,
      await credentials.listApnsCredentials(),
      row,
    ]);
    expect(shown).not.toContain(secret);
    expect(shown).not.toContain('PRIVATE KEY');

    // Moved to another row, the ciphertext does not open.
    await db.insert(schema.apnsCredentials).values({
      ...row,
      id: 'other',
      topic: 'com.example.moved',
    });
    await registerDevice();
    const phone = await registerApp(2, 'com.example.moved');
    await deliver('Hello', null);
    expect((await deliveriesOf()).get(phone)?.lastError).toContain(
      'cannot be read. Replace it.',
    );
  });

  it('refuses keys that could not work, without quoting them', async () => {
    const wrongCurve = generateKeyPairSync('ec', { namedCurve: 'P-384' })
      .privateKey.export({ type: 'pkcs8', format: 'pem' })
      .toString();
    for (const [extra, code] of [
      [{ privateKey: 'not a key' }, 'apnsPrivateKeyInvalid'],
      [{ privateKey: wrongCurve }, 'apnsPrivateKeyInvalid'],
      [{ keyId: 'short' }, 'apnsKeyIdInvalid'],
      [{ teamId: 'short' }, 'apnsTeamIdInvalid'],
      [{ topic: `${TODO}.push-type.liveactivity` }, 'apnsTopicInvalid'],
      [{ sandbox: false }, 'apnsEnvironmentRequired'],
      // The default key's app belongs to the default key's team.
      [{ topic: 'app.hatch.mobile' }, 'apnsTeamMismatch'],
    ] as const) {
      await expect(addTodoKey(extra)).rejects.toMatchObject({
        code: `notifications.${code}`,
        message: expect.not.stringContaining('BEGIN'),
      });
    }
    await addTodoKey();
    await expect(addTodoKey()).rejects.toMatchObject({
      status: 409,
      code: 'notifications.apnsCredentialExists',
    });
    await expect(
      addTodoKey({ production: true, sandbox: false, teamId: 'TEAMOTHER1' }),
    ).rejects.toMatchObject({ code: 'notifications.apnsTeamMismatch' });
    await addTodoKey({ production: true, sandbox: false });
  });
});

describe('APNs client', () => {
  const push = (keyId: string) =>
    sendApnsRequest({
      origin,
      teamId: 'TEAM123456',
      key: parseApnsKey(keyId, pem)!,
      topic: 'app.hatch.mobile',
      deviceToken: TOKEN,
      payload: '{}',
      collapseId: 'n1',
      expiresAt: new Date(Date.now() + 60_000),
    });

  it('reports Apple rejection reasons', async () => {
    reply = { status: 400, reason: 'BadDeviceToken' };
    expect(await push('KEY1234567')).toEqual({
      status: 400,
      reason: 'BadDeviceToken',
    });
  });

  it('finishes the pushes of a connection it closes, also one still opening', async () => {
    const closed: (number | undefined)[] = [];
    const watch = (session: http2.ServerHttp2Session) => {
      const port = session.socket.remotePort;
      session.on('close', () => closed.push(port));
    };
    apns.on('session', watch);
    // Nothing is connected yet when the keys change.
    const waiting = [push('CLOSEKEY01'), push('CLOSEKEY01')];
    closeApnsSessions();
    const later = push('CLOSEKEY01');
    expect(await Promise.all([...waiting, later])).toEqual(
      Array(3).fill({ status: 200, reason: null }),
    );
    const old = seen[0].connection;
    expect(new Set(seen.map((request) => request.connection)).size).toBe(2);
    await vi.waitFor(() => expect(closed).toEqual([old]));
    apns.off('session', watch);
  });
});
