import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

vi.mock('~/db', async () => {
  const { createTestDb } = await import('~/db/test-db');
  return createTestDb();
});
vi.mock('~server/apps/runtime', () => ({
  callAppBackend: vi.fn<typeof import('~server/apps/runtime').callAppBackend>(),
}));

vi.stubEnv('APP_URL', 'https://hatch.example.test');
vi.stubEnv('SECRET', 'platform-secret');

const { db, schema } = await import('~/db');
const { callAppBackend } = await import('~server/apps/runtime');
const { hatchSignature, verifyHatchSignature } =
  await import('~server/secrets');
const service = await import('./service');
const { ingestNotification } = await import('./ingest');
const { claimDueDeliveries, runClaimedDelivery, RETRY_BACKOFF_MS } =
  await import('./dispatcher');
const { deliverToWebhook } = await import('./adapters/webhook');
const { deliverToApp } = await import('./adapters/app');
const { handleNotificationRequest } =
  await import('~server/apps/runtime-api/notifications');
const { handleChannelPush } = await import('./channel-ingress');
const { syncAppNotificationDestination } = await import('./app-destinations');

const SOURCE_APP = 'source-app';
const DEST_APP = 'dest-app';
const SIGNING_SECRET = 'source-signing-secret';
const KINDS = [
  { kind: 'order.shipped', name: 'Order shipped' },
  { kind: 'order.failed', name: 'Order failed' },
];

async function seedApp(
  id: string,
  notifications: Record<string, unknown>,
  signingSecret: string,
) {
  const deploymentId = `${id}-deployment`;
  await db.insert(schema.apps).values({
    id,
    slug: id,
    name: `App ${id}`,
    status: 'deployed',
    capabilities: {
      database: false,
      frontend: false,
      widgets: false,
      backend: true,
      cron: false,
      webhook: false,
      kv: false,
      notifications: true,
    },
    signingSecret,
    currentDeploymentId: deploymentId,
  });
  await db.insert(schema.deployments).values({
    id: deploymentId,
    appId: id,
    version: 1,
    compatibilityVersion: 2,
    status: 'deployed',
    manifestNormalized: {
      id,
      name: `App ${id}`,
      backend: { entry: 'backend/main.ts' },
      notifications: {
        url: `/api/app/${id}/notifications`,
        ...notifications,
      },
    },
  });
}

const adapters = {
  webhook: deliverToWebhook,
  app: deliverToApp,
  device: vi.fn<import('./delivery').DeliveryAdapter>(async () => ({
    kind: 'success',
  })),
};

async function runAllDue() {
  const claimed = await claimDueDeliveries(20);
  for (const delivery of claimed) await runClaimedDelivery(delivery, adapters);
  return claimed.length;
}

function push(kind = 'order.shipped', extra: Record<string, unknown> = {}) {
  return {
    kind,
    title: 'Order #1 shipped',
    body: null,
    url: null,
    autoOpenUrl: false,
    priority: 0,
    data: null,
    dedupeKey: null,
    occurredAt: null,
    ...extra,
  } as Parameters<typeof ingestNotification>[0]['push'];
}

const appSource = { type: 'app' as const, appId: SOURCE_APP, name: 'Source' };

type Received = { headers: http.IncomingHttpHeaders; body: string };
let webhookStatus = 200;
const received: Received[] = [];
const server = http.createServer((request, response) => {
  let body = '';
  request.on('data', (chunk) => (body += chunk));
  request.on('end', () => {
    received.push({ headers: request.headers, body });
    response.statusCode = webhookStatus;
    response.end(webhookStatus === 200 ? 'ok' : 'boom');
  });
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const webhookUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;

beforeEach(async () => {
  await db.delete(schema.notifications);
  await db.delete(schema.notificationRoutes);
  await db.delete(schema.notificationGroups);
  await db.delete(schema.notificationDestinations);
  await db.delete(schema.notificationChannels);
  await db.delete(schema.apps);
  await seedApp(SOURCE_APP, { kinds: KINDS }, SIGNING_SECRET);
  await seedApp(DEST_APP, { kinds: [], destination: {} }, 'dest-secret');
  await db.insert(schema.notificationDestinations).values({
    id: 'dest-app-destination',
    type: 'app',
    name: 'Destination App',
    appId: DEST_APP,
  });
  received.length = 0;
  webhookStatus = 200;
  vi.mocked(callAppBackend).mockReset();
});

afterAll(() => {
  server.close();
  vi.unstubAllEnvs();
});

describe('routing', () => {
  it('fans out matching routes once per destination and skips disabled ones', async () => {
    const { destination: hook } = await service.createWebhook({
      name: 'Ops hook',
      url: webhookUrl,
    });
    const { destination: muted } = await service.createWebhook({
      name: 'Muted',
      url: webhookUrl,
    });
    await service.updateDestination({ id: muted.id, enabled: false });
    const group = await service.createGroup({
      name: 'Everyone',
      destinationIds: [hook.id, muted.id, 'dest-app-destination'],
    });
    // Three overlapping routes all select `hook`; it must get one delivery.
    await service.createRoute({
      sourceType: 'any',
      targetType: 'group',
      targetId: group.id,
    });
    await service.createRoute({
      sourceType: 'app',
      sourceId: SOURCE_APP,
      kind: 'order.shipped',
      targetType: 'destination',
      targetId: hook.id,
    });
    await service.createRoute({
      sourceType: 'channel',
      targetType: 'destination',
      targetId: hook.id,
    });

    const { id } = await ingestNotification({
      source: appSource,
      kind: KINDS[0],
      push: push(),
    });
    const detail = await service.getNotification(id);
    expect(
      detail.deliveryList.map((d) => [d.destinationName, d.routeIds.length]),
    ).toEqual(
      expect.arrayContaining([
        ['Ops hook', 2],
        ['Destination App', 1],
      ]),
    );
    expect(detail.deliveryList).toHaveLength(2);
  });

  it('never routes an App notification back to the same App', async () => {
    await seedApp('loop-app', { kinds: KINDS, destination: {} }, 'loop');
    await db.insert(schema.notificationDestinations).values({
      id: 'loop-destination',
      type: 'app',
      name: 'Loop',
      appId: 'loop-app',
    });
    await service.createRoute({
      sourceType: 'any',
      targetType: 'destination',
      targetId: 'loop-destination',
    });
    const { id } = await ingestNotification({
      source: { type: 'app', appId: 'loop-app', name: 'Loop' },
      kind: KINDS[0],
      push: push(),
    });
    expect((await service.getNotification(id)).status).toBe('unrouted');
  });

  it('stores a repeated dedupe key once per source', async () => {
    const first = await ingestNotification({
      source: appSource,
      kind: KINDS[0],
      push: push('order.shipped', { dedupeKey: 'order-1' }),
    });
    const second = await ingestNotification({
      source: appSource,
      kind: KINDS[0],
      push: push('order.shipped', { dedupeKey: 'order-1' }),
    });
    expect(second).toEqual({
      id: first.id,
      deduplicated: true,
      deliveries: 0,
    });
  });

  it('can still disable a route after its source stops declaring the kind', async () => {
    const { destination } = await service.createWebhook({
      name: 'Hook',
      url: webhookUrl,
    });
    const { channel } = await service.createChannel({
      name: 'Monitoring',
      kinds: [
        { kind: 'alert', name: 'Alert' },
        { kind: 'recovery', name: 'Recovery' },
      ],
    });
    const route = await service.createRoute({
      sourceType: 'channel',
      sourceId: channel.id,
      kind: 'recovery',
      targetType: 'destination',
      targetId: destination.id,
    });
    await service.updateChannel({
      id: channel.id,
      kinds: [{ kind: 'alert', name: 'Alert' }],
    });

    expect(
      await service.updateRoute({ id: route.id, enabled: false }),
    ).toMatchObject({ enabled: false, kind: 'recovery' });
    await expect(
      service.updateRoute({ id: route.id, kind: 'missing' }),
    ).rejects.toThrow('does not declare kind');
  });

  it('rejects routes for kinds the source does not declare', async () => {
    const { destination } = await service.createWebhook({
      name: 'Hook',
      url: webhookUrl,
    });
    await expect(
      service.createRoute({
        sourceType: 'app',
        sourceId: SOURCE_APP,
        kind: 'order.unknown',
        targetType: 'destination',
        targetId: destination.id,
      }),
    ).rejects.toThrow('does not declare kind');
  });
});

describe('delivery', () => {
  it('signs webhook deliveries and retries server errors with backoff', async () => {
    const { destination, secret } = await service.createWebhook({
      name: 'Hook',
      url: webhookUrl,
    });
    await service.createRoute({
      sourceType: 'any',
      targetType: 'destination',
      targetId: destination.id,
    });
    const { id } = await ingestNotification({
      source: appSource,
      kind: KINDS[0],
      push: push(),
    });

    webhookStatus = 503;
    const before = Date.now();
    await runAllDue();
    let [delivery] = (await service.getNotification(id)).deliveryList;
    expect(delivery).toMatchObject({
      status: 'pending',
      attempts: 1,
      httpStatus: 503,
    });
    expect(Date.parse(delivery.nextAttemptAt!)).toBeGreaterThanOrEqual(
      before + RETRY_BACKOFF_MS[0],
    );

    // Make the retry due now and let it succeed.
    await db
      .update(schema.notificationDeliveries)
      .set({ nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(schema.notificationDeliveries.id, delivery.id));
    webhookStatus = 200;
    await runAllDue();
    [delivery] = (await service.getNotification(id)).deliveryList;
    expect(delivery).toMatchObject({ status: 'succeeded', attempts: 2 });

    const last = received.at(-1)!;
    expect(
      verifyHatchSignature({
        secret,
        timestamp: last.headers['x-hatch-timestamp'] as string,
        signature: last.headers['x-hatch-signature'] as string,
        payload: last.body,
      }),
    ).toBe(true);
    expect(JSON.parse(last.body)).toMatchObject({
      type: 'hatch.notification',
      attempt: 2,
      notification: {
        id,
        kind: 'order.shipped',
        source: { type: 'app', id: SOURCE_APP, slug: SOURCE_APP },
      },
    });
  });

  it('fails client errors permanently and allows a manual retry', async () => {
    const { destination } = await service.createWebhook({
      name: 'Hook',
      url: webhookUrl,
    });
    await service.createRoute({
      sourceType: 'any',
      targetType: 'destination',
      targetId: destination.id,
    });
    const { id } = await ingestNotification({
      source: appSource,
      kind: KINDS[0],
      push: push(),
    });
    webhookStatus = 404;
    await runAllDue();
    let [delivery] = (await service.getNotification(id)).deliveryList;
    expect(delivery).toMatchObject({ status: 'failed', httpStatus: 404 });

    await service.retryDelivery(delivery.id);
    webhookStatus = 200;
    expect(await runAllDue()).toBe(1);
    [delivery] = (await service.getNotification(id)).deliveryList;
    expect(delivery.status).toBe('succeeded');
  });

  it('records the free-form result string an App destination returns', async () => {
    await service.createRoute({
      sourceType: 'app',
      targetType: 'destination',
      targetId: 'dest-app-destination',
    });
    vi.mocked(callAppBackend).mockResolvedValue({
      status: 200,
      body: JSON.stringify({ result: `forwarded ${'x'.repeat(3000)}` }),
      contentType: 'application/json; charset=utf-8',
    });
    const { id } = await ingestNotification({
      source: appSource,
      kind: KINDS[0],
      push: push(),
    });
    await runAllDue();

    const [delivery] = (await service.getNotification(id)).deliveryList;
    expect(delivery.status).toBe('succeeded');
    expect(delivery.result?.startsWith('forwarded x')).toBe(true);
    expect(delivery.result).toHaveLength(2000);

    const [appId, path, init] = vi.mocked(callAppBackend).mock.calls[0];
    expect([appId, path]).toEqual([DEST_APP, '/__notification']);
    const headers = init!.headers as Record<string, string>;
    expect(
      verifyHatchSignature({
        secret: 'dest-secret',
        timestamp: headers['x-hatch-timestamp'],
        signature: headers['x-hatch-signature'],
        payload: init!.body as string,
      }),
    ).toBe(true);
  });

  it('never claims the same delivery twice while its lease is live', async () => {
    const { destination } = await service.createWebhook({
      name: 'Hook',
      url: webhookUrl,
    });
    await service.createRoute({
      sourceType: 'any',
      targetType: 'destination',
      targetId: destination.id,
    });
    await ingestNotification({
      source: appSource,
      kind: KINDS[0],
      push: push(),
    });

    const [first, second] = await Promise.all([
      claimDueDeliveries(5),
      claimDueDeliveries(5),
    ]);
    expect(first.length + second.length).toBe(1);
    expect(await claimDueDeliveries(5)).toEqual([]);

    // A crashed worker's lease expires and the delivery becomes claimable.
    await db
      .update(schema.notificationDeliveries)
      .set({ leaseExpiresAt: new Date(Date.now() - 1000) });
    const reclaimed = await claimDueDeliveries(5);
    expect(reclaimed).toHaveLength(1);
    expect(reclaimed[0].attempts).toBe(2);
  });
});

describe('ingress authentication', () => {
  function signedAppPush(body: string, secret = SIGNING_SECRET) {
    const timestamp = String(Date.now());
    return new Request(
      `https://hatch.example.test/api/app/${SOURCE_APP}/notifications`,
      {
        method: 'POST',
        headers: {
          'x-hatch-timestamp': timestamp,
          'x-hatch-signature': hatchSignature(secret, timestamp, body),
        },
        body,
      },
    );
  }

  it('accepts App pushes signed with that App secret for declared kinds only', async () => {
    const body = JSON.stringify({ kind: 'order.shipped', title: 'Shipped' });
    const ok = await handleNotificationRequest({
      request: signedAppPush(body),
    });
    expect(ok.status).toBe(202);

    const forged = await handleNotificationRequest({
      request: signedAppPush(body, 'dest-secret'),
    });
    expect(forged.status).toBe(403);

    const undeclared = await handleNotificationRequest({
      request: signedAppPush(
        JSON.stringify({ kind: 'order.refunded', title: 'Refund' }),
      ),
    });
    expect(undeclared.status).toBe(422);
  });

  it('requires the current channel token', async () => {
    const { channel, token } = await service.createChannel({
      name: 'Monitoring',
      kinds: [{ kind: 'alert', name: 'Alert' }],
    });
    const send = (secret: string) =>
      handleChannelPush(
        new Request(
          `https://hatch.example.test${new URL(channel.pushUrl).pathname}`,
          {
            method: 'POST',
            headers: { 'x-hatch-secret': secret },
            body: JSON.stringify({ kind: 'alert', title: 'Disk full' }),
          },
        ),
        channel.id,
      );

    expect((await send(token)).status).toBe(202);
    expect((await send(`${token}x`)).status).toBe(401);

    const rotated = await service.rotateChannelToken(channel.id);
    expect((await send(token)).status).toBe(401);
    expect((await send(rotated)).status).toBe(202);
  });

  it('opens the link on tap unless the sender keeps the notification', async () => {
    const { channel, token } = await service.createChannel({
      name: 'Monitoring',
      kinds: [{ kind: 'alert', name: 'Alert' }],
    });
    const { destination } = await service.createWebhook({
      name: 'Hook',
      url: webhookUrl,
    });
    await service.createRoute({
      sourceType: 'any',
      targetType: 'destination',
      targetId: destination.id,
    });
    const send = (body: Record<string, unknown>) =>
      handleChannelPush(
        new Request(
          `https://hatch.example.test${new URL(channel.pushUrl).pathname}`,
          {
            method: 'POST',
            headers: { 'x-hatch-secret': token },
            body: JSON.stringify({
              kind: 'alert',
              title: 'Disk full',
              ...body,
            }),
          },
        ),
        channel.id,
      );

    const missing = await send({ autoOpenUrl: true });
    expect(missing.status).toBe(400);
    expect(await missing.text()).toContain('autoOpenUrl requires url');
    expect((await send({ autoOpenUrl: true, url: '' })).status).toBe(400);

    const stored = async (body: Record<string, unknown>) => {
      const response = await send(body);
      expect(response.status).toBe(202);
      const { id } = (await response.json()) as { id: string };
      return (await service.getNotification(id)).autoOpenUrl;
    };
    const url = 'https://status.example.com/db-1';
    // A link opens on tap unless the sender keeps the notification page.
    expect(await stored({ url })).toBe(true);
    expect(await stored({ url, autoOpenUrl: null })).toBe(true);
    expect(await stored({ url, autoOpenUrl: true })).toBe(true);
    expect(await stored({ url, autoOpenUrl: false })).toBe(false);
    expect(await stored({})).toBe(false);
    expect(await stored({ autoOpenUrl: false })).toBe(false);

    const accepted = await send({ url });
    const { id } = (await accepted.json()) as { id: string };
    await runAllDue();
    const envelope = received
      .map((request) => JSON.parse(request.body))
      .find((body) => body.notification.id === id);
    expect(envelope).toMatchObject({
      notification: { id, url, autoOpenUrl: true },
    });

    // A deep link to a Hatch page is a URL too, forwarded as written.
    const link = 'hatch://app/status#/db/1?instance=hatch.example.test';
    const deep = await send({ url: link });
    expect(deep.status).toBe(202);
    const deepId = ((await deep.json()) as { id: string }).id;
    await runAllDue();
    expect(
      received
        .map((request) => JSON.parse(request.body))
        .find((body) => body.notification.id === deepId),
    ).toMatchObject({ notification: { url: link, autoOpenUrl: true } });
    // Any scheme another app opens is a URL too, so a tap can leave for it.
    for (const other of [
      'mailto:ops@example.com',
      'tel:+15550100',
      'slack://channel?team=T1&id=C1',
      'ftp://files.example.com/report.csv',
    ]) {
      const response = await send({ url: other });
      expect(response.status).toBe(202);
      const otherId = ((await response.json()) as { id: string }).id;
      expect(await service.getNotification(otherId)).toMatchObject({
        url: other,
        autoOpenUrl: true,
      });
    }
    for (const unsafe of [
      'hatch://api/rpc',
      'hatch://app/%2e%2e/api',
      'hatch://app/x?instance=http://evil.example',
      'javascript:alert(1)',
      ' JavaScript:alert(1)',
      'java\tscript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'blob:https://hatch.example.test/1',
      'file:///etc/passwd',
      'about:blank',
      '/relative/path',
      'not a url',
    ])
      expect((await send({ url: unsafe })).status).toBe(400);
  });

  it('accepts priorities -2 to 1, defaults to 0 and hands them to webhooks', async () => {
    const { channel, token } = await service.createChannel({
      name: 'Monitoring',
      kinds: [{ kind: 'alert', name: 'Alert' }],
    });
    const { destination } = await service.createWebhook({
      name: 'Hook',
      url: webhookUrl,
    });
    await service.createRoute({
      sourceType: 'any',
      targetType: 'destination',
      targetId: destination.id,
    });
    const send = (body: Record<string, unknown>) =>
      handleChannelPush(
        new Request(
          `https://hatch.example.test${new URL(channel.pushUrl).pathname}`,
          {
            method: 'POST',
            headers: { 'x-hatch-secret': token },
            body: JSON.stringify({
              kind: 'alert',
              title: 'Disk full',
              ...body,
            }),
          },
        ),
        channel.id,
      );
    const stored = async (body: Record<string, unknown>) => {
      const response = await send(body);
      expect(response.status).toBe(202);
      const { id } = (await response.json()) as { id: string };
      return (await service.getNotification(id)).priority;
    };

    expect(await stored({})).toBe(0);
    expect(await stored({ priority: null })).toBe(0);
    for (const priority of [-2, -1, 0, 1]) {
      expect(await stored({ priority })).toBe(priority);
    }
    for (const priority of [2, -3, 0.5, '1', true]) {
      const response = await send({ priority });
      expect(response.status).toBe(400);
      expect(await response.text()).toContain('priority');
    }

    // Lowest priority skips phones only; other destinations still get it.
    await runAllDue();
    const priorities = received
      .map((request): number => JSON.parse(request.body).notification.priority)
      .sort((a, b) => a - b);
    expect(priorities).toEqual([-2, -1, 0, 0, 0, 1]);
  });
});

describe('user sends', () => {
  const CI_KIND = { kind: 'build.failed', name: 'Build failed' };
  const red = (extra: Record<string, unknown> = {}) => ({
    kind: CI_KIND.kind,
    title: 'master is red',
    ...extra,
  });
  const sender = { type: 'user' as const, userId: 'user-1', name: 'Owner' };
  const send = (
    to: Parameters<typeof service.sendNotification>[0]['to'],
    body: Record<string, unknown>,
    from = sender,
  ) => service.sendNotification({ to, sender: from, body });
  const toChannel = (id: string) => ({ type: 'channel' as const, id });

  beforeEach(async () => {
    await db.delete(schema.user);
    await db.insert(schema.user).values([
      { id: 'user-1', name: 'Owner', email: 'owner@example.test' },
      { id: 'user-2', name: 'Other', email: 'other@example.test' },
    ]);
  });
  afterEach(async () => {
    await db.delete(schema.user);
  });

  it('route like a token push and enforce channel state and kinds', async () => {
    const { channel } = await service.createChannel({
      name: 'CI',
      kinds: [CI_KIND],
    });
    const { destination: hook } = await service.createWebhook({
      name: 'Ops hook',
      url: webhookUrl,
    });

    const unrouted = await send(toChannel(channel.id), red());
    expect(unrouted).toMatchObject({ deduplicated: false, deliveries: 0 });
    expect((await service.getNotification(unrouted.id)).status).toBe(
      'unrouted',
    );

    await service.createRoute({
      sourceType: 'channel',
      sourceId: channel.id,
      targetType: 'destination',
      targetId: hook.id,
    });
    const sent = await send(
      toChannel(channel.id),
      red({ dedupeKey: 'build-42', data: { build: 42 } }),
    );
    expect(sent).toMatchObject({ deduplicated: false, deliveries: 1 });
    expect(await service.getNotification(sent.id)).toMatchObject({
      sourceType: 'channel',
      sourceId: channel.id,
      sourceName: 'CI',
      kindName: 'Build failed',
      data: { build: 42 },
    });
    expect(await runAllDue()).toBe(1);
    expect(received).toHaveLength(1);

    // The dedupe key is shared with token pushes from the same channel.
    const token = await service.rotateChannelToken(channel.id);
    const tokenPush = await handleChannelPush(
      new Request(channel.pushUrl, {
        method: 'POST',
        headers: { 'x-hatch-secret': token },
        body: JSON.stringify(red({ dedupeKey: 'build-42' })),
      }),
      channel.id,
    );
    expect(await tokenPush.json()).toEqual({ id: sent.id, deduplicated: true });

    await expect(
      send(toChannel(channel.id), red({ kind: 'deploy.done' })),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      send(toChannel(channel.id), red({ url: 'javascript:alert(1)' })),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      send(toChannel(channel.id), red({ autoOpenUrl: true })),
    ).rejects.toMatchObject({ status: 400 });
    const opening = await send(
      toChannel(channel.id),
      red({ url: 'https://ci.example/42', autoOpenUrl: true }),
    );
    expect(await service.getNotification(opening.id)).toMatchObject({
      url: 'https://ci.example/42',
      autoOpenUrl: true,
    });
    await service.updateChannel({ id: channel.id, enabled: false });
    await expect(send(toChannel(channel.id), red())).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      send(toChannel('missing-channel'), red()),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('change only the group members they name, or replace the list', async () => {
    const [a, b, c] = await Promise.all(
      ['A', 'B', 'C'].map(async (name) => {
        const made = await service.createWebhook({ name, url: webhookUrl });
        return made.destination.id;
      }),
    );
    const { id } = await service.createGroup({
      name: 'All',
      destinationIds: [a],
    });
    // Two people who both saw only A.
    await service.updateGroup({ id, addDestinationIds: [b, a] });
    const both = await service.updateGroup({
      id,
      addDestinationIds: [c],
      removeDestinationIds: [a, 'gone'],
    });
    expect([...both.destinationIds].sort()).toEqual([b, c].sort());

    await expect(
      service.updateGroup({ id, name: 'No', addDestinationIds: ['gone'] }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.updateGroup({ id, addDestinationIds: [a], destinationIds: [] }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.updateGroup({
        id,
        addDestinationIds: [a],
        removeDestinationIds: [a],
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect((await service.listGroups())[0]).toEqual(both);

    // As clients from before do.
    expect(
      (await service.updateGroup({ id, destinationIds: [a] })).destinationIds,
    ).toEqual([a]);
  });

  it('deliver straight to a group or destination from the user, never routed', async () => {
    const { channel } = await service.createChannel({
      name: 'CI',
      kinds: [CI_KIND],
    });
    const hook = async (name: string) =>
      (await service.createWebhook({ name, url: webhookUrl })).destination;
    const routed = await hook('Routed');
    const direct = await hook('Direct');
    const member = await hook('Member');
    const muted = await hook('Muted');
    await service.updateDestination({ id: muted.id, enabled: false });
    // A catch-all route must not pick up user sends.
    await service.createRoute({
      sourceType: 'any',
      targetType: 'destination',
      targetId: routed.id,
    });
    const group = await service.createGroup({
      name: 'On call',
      destinationIds: [member.id, muted.id],
    });
    const deliveredTo = async (id: string) =>
      (await service.getNotification(id)).deliveryList.map((delivery) => ({
        destinationId: delivery.destinationId,
        routeIds: delivery.routeIds,
      }));

    const toDestination = await send(
      { type: 'destination', id: direct.id },
      { title: 'Deploy done' },
    );
    expect(toDestination.deliveries).toBe(1);
    expect(await deliveredTo(toDestination.id)).toEqual([
      { destinationId: direct.id, routeIds: [] },
    ]);
    // The sender is the user; kind defaults to a plain message.
    expect(await service.getNotification(toDestination.id)).toMatchObject({
      sourceType: 'user',
      sourceId: 'user-1',
      sourceName: 'Owner',
      kind: 'message',
      kindName: 'Message',
    });

    // A group reaches its enabled members only; any kind is a free label.
    const toGroup = await send(
      { type: 'group', id: group.id },
      { kind: 'deploy.done', title: 'Deploy done' },
    );
    expect(toGroup.deliveries).toBe(1);
    expect(await deliveredTo(toGroup.id)).toEqual([
      { destinationId: member.id, routeIds: [] },
    ]);
    expect(await service.getNotification(toGroup.id)).toMatchObject({
      kind: 'deploy.done',
      kindName: 'deploy.done',
    });
    // Free-label kinds are only known from history; the filter lists them.
    expect((await service.listNotificationSources()).userKinds).toEqual([
      { kind: 'deploy.done', name: 'deploy.done' },
      { kind: 'message', name: 'Message' },
    ]);
    expect(await runAllDue()).toBe(2);
    expect(
      received.map((request) => JSON.parse(request.body).notification.source),
    ).toEqual([
      { type: 'user', id: 'user-1', slug: null, name: 'Owner' },
      { type: 'user', id: 'user-1', slug: null, name: 'Owner' },
    ]);

    // Dedupe keys are scoped to the sending user, apart from Channels.
    const first = await send(
      { type: 'destination', id: direct.id },
      { title: 'Once', dedupeKey: 'k' },
    );
    expect(
      await send(
        { type: 'group', id: group.id },
        { title: 'Once', dedupeKey: 'k' },
      ),
    ).toEqual({ id: first.id, deduplicated: true, deliveries: 0 });
    const otherUser = await send(
      { type: 'destination', id: direct.id },
      { title: 'Once', dedupeKey: 'k' },
      { type: 'user' as const, userId: 'user-2', name: 'Other' },
    );
    expect(otherUser.deduplicated).toBe(false);
    const fromChannel = await send(
      toChannel(channel.id),
      red({ dedupeKey: 'k' }),
    );
    expect(fromChannel.deduplicated).toBe(false);
    expect(
      (
        await service.listNotifications({
          sourceType: 'user',
          sourceId: 'user-1',
        })
      ).items.length,
    ).toBe(3);

    await expect(
      send({ type: 'destination', id: direct.id }, { title: 'x', kind: 'Bad' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      send({ type: 'destination', id: muted.id }, { title: 'x' }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      send({ type: 'destination', id: 'missing-destination' }, { title: 'x' }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      send({ type: 'group', id: 'missing-group' }, { title: 'x' }),
    ).rejects.toMatchObject({ status: 404 });

    // History outlives the sender.
    await db.delete(schema.user).where(eq(schema.user.id, 'user-1'));
    expect(await service.getNotification(toDestination.id)).toMatchObject({
      sourceType: 'user',
      sourceId: null,
      sourceName: 'Owner',
    });
  });
});

describe('devices', () => {
  it('binds a device to its session and removes it when the session ends', async () => {
    await db.insert(schema.user).values({
      id: 'user-1',
      name: 'Owner',
      email: 'owner@example.test',
    });
    await db.insert(schema.session).values({
      id: 'session-1',
      token: 'token-1',
      userId: 'user-1',
      expiresAt: new Date(Date.now() + 3600_000),
      updatedAt: new Date(),
    });
    const device = await service.registerDevice({
      sessionId: 'session-1',
      userId: 'user-1',
      name: 'iPhone',
      platform: 'ios',
      apnsToken: 'ab'.repeat(32),
      apnsEnvironment: 'sandbox',
      e2eKeyId: 'key-00001',
      e2eKey: Buffer.alloc(32, 7).toString('base64url'),
    });
    expect(device.device).toMatchObject({ sessionId: 'session-1' });

    await db.delete(schema.session).where(eq(schema.session.id, 'session-1'));
    expect(await service.listDestinations()).not.toContainEqual(
      expect.objectContaining({ id: device.id }),
    );
    await db.delete(schema.user);
  });
});

describe('a device made for one App', () => {
  const HATCH_TOKEN = 'ab'.repeat(32);
  const APP_TOKEN = 'cd'.repeat(32);
  const otherSource = { type: 'app' as const, appId: 'other', name: 'Other' };
  const register = (session: string, apnsToken: string, appId?: string) =>
    service.registerDevice({
      sessionId: session,
      userId: 'user-1',
      name: `iPhone ${session}`,
      platform: 'ios',
      apnsToken,
      apnsEnvironment: 'sandbox',
      appId,
      e2eKeyId: 'key-00001',
      e2eKey: Buffer.alloc(32, 7).toString('base64url'),
    });
  const send = (source: Parameters<typeof ingestNotification>[0]['source']) =>
    ingestNotification({ source, kind: KINDS[0], push: push() });
  const deliveredTo = async (id: string) =>
    (await service.getNotification(id)).deliveryList
      .map((delivery) => delivery.destinationId)
      .sort();

  beforeEach(async () => {
    await db.delete(schema.user);
    await db.insert(schema.user).values({
      id: 'user-1',
      name: 'Owner',
      email: 'owner@example.test',
    });
    await db.insert(schema.session).values(
      ['hatch', 'made'].map((id) => ({
        id,
        token: id,
        userId: 'user-1',
        expiresAt: new Date(Date.now() + 3600_000),
        updatedAt: new Date(),
      })),
    );
    await seedApp('other', { kinds: KINDS }, 'other-secret');
    adapters.device.mockClear();
  });
  afterEach(async () => {
    await db.delete(schema.user);
  });

  it('gets its App without a route, and nothing else through old choices', async () => {
    const everyone = await service.createGroup({
      name: 'Phones',
      autoAddDevices: true,
    });
    const hatch = await register('hatch', HATCH_TOKEN);
    const made = await register('made', APP_TOKEN, SOURCE_APP);
    expect(hatch.device?.onlyApp).toBeNull();
    expect(made.device?.onlyApp).toEqual({
      appId: SOURCE_APP,
      slug: SOURCE_APP,
      name: `App ${SOURCE_APP}`,
    });
    // It joins no group on its own; no route exists yet either.
    expect(made.groupIds).toEqual([]);
    expect(await deliveredTo((await send(appSource)).id)).toEqual([made.id]);
    expect(await deliveredTo((await send(otherSource)).id)).toEqual([]);

    const refusal = { status: 409, code: 'notifications.deviceOnlyOneApp' };
    const route = {
      sourceType: 'any' as const,
      targetType: 'destination' as const,
    };
    const hatchRoute = await service.createRoute({
      ...route,
      targetId: hatch.id,
    });
    for (const refused of [
      service.createRoute({ ...route, targetId: made.id }),
      service.updateRoute({ id: hatchRoute.id, targetId: made.id }),
      service.createGroup({ name: 'Mixed', destinationIds: [made.id] }),
      service.updateGroup({ id: everyone.id, destinationIds: [made.id] }),
      service.sendNotification({
        to: { type: 'destination', id: made.id },
        sender: service.AGENT_SENDER,
        body: { kind: 'test', title: 'Hello' },
      }),
    ]) {
      await expect(refused).rejects.toMatchObject(refusal);
    }

    // Groups and routes that name it all the same do not matter.
    await db
      .insert(schema.notificationGroupMembers)
      .values({ groupId: everyone.id, destinationId: made.id });
    await db.insert(schema.notificationRoutes).values([
      { id: 'direct', sourceType: 'any', targetDestinationId: made.id },
      { id: 'group', sourceType: 'any', targetGroupId: everyone.id },
    ]);
    expect(await deliveredTo((await send(otherSource)).id)).toEqual([hatch.id]);
    expect(await deliveredTo((await send(appSource)).id)).toEqual(
      [hatch.id, made.id].sort(),
    );
    const toGroup = await service.sendNotification({
      to: { type: 'group', id: everyone.id },
      sender: service.AGENT_SENDER,
      body: { kind: 'test', title: 'Hello' },
    });
    expect(await deliveredTo(toGroup.id)).toEqual([hatch.id]);

    // A test send may name it; switched off, it gets nothing.
    const test = await service.sendTestNotification(made.id);
    expect(await deliveredTo(test.id)).toEqual([made.id]);
    await service.updateDestination({ id: made.id, enabled: false });
    expect(await deliveredTo((await send(appSource)).id)).toEqual([hatch.id]);
  });

  it('starts over when its App changes, and ends with its App', async () => {
    const group = await service.createGroup({
      name: 'Phones',
      autoAddDevices: true,
    });
    const first = await register('made', APP_TOKEN);
    expect(first.groupIds).toEqual([group.id]);
    await service.updateDestination({
      id: first.id,
      name: 'Kitchen',
      enabled: false,
    });
    await service.createRoute({
      sourceType: 'any',
      targetType: 'destination',
      targetId: first.id,
    });

    // Its groups and routes go; the name and the off switch stay.
    const made = await register('made', APP_TOKEN, SOURCE_APP);
    expect(made).toMatchObject({
      name: 'Kitchen',
      enabled: false,
      groupIds: [],
    });
    expect(made.id).not.toBe(first.id);
    expect(await service.listRoutes()).toEqual([]);
    await service.updateDestination({ id: made.id, enabled: true });
    expect((await register('made', APP_TOKEN, SOURCE_APP)).id).toBe(made.id);

    // What the old App sent, or edits later, no longer reaches the device.
    const { id } = await send(appSource);
    await runAllDue();
    expect(adapters.device).toHaveBeenCalledTimes(1);
    const queued = await send(appSource);
    await register('made', APP_TOKEN, 'other');
    await service.updateNotificationAsMember({ id, title: 'Changed' });
    await runAllDue();
    expect(adapters.device).toHaveBeenCalledTimes(1);
    expect(
      (await service.getNotification(queued.id)).deliveryList,
    ).toMatchObject([{ destinationId: null, status: 'failed' }]);

    // Hatch itself again: a new device like any other.
    const again = await register('made', APP_TOKEN);
    expect(again).toMatchObject({ name: 'Kitchen', groupIds: [group.id] });
    await register('made', APP_TOKEN, 'other');

    // An archived App keeps its devices; a deleted one takes them along.
    await db
      .update(schema.apps)
      .set({ status: 'archived' })
      .where(eq(schema.apps.id, 'other'));
    await register('made', APP_TOKEN, 'other');
    await db.delete(schema.apps).where(eq(schema.apps.id, 'other'));
    expect(await service.currentDevice('made')).toBeNull();
    await expect(register('made', APP_TOKEN, 'other')).rejects.toMatchObject({
      status: 404,
      message: 'App not found.',
    });
  });
});

describe('App destinations', () => {
  it('appear when declared and survive a redeploy that drops the declaration', async () => {
    await seedApp('relay-app', { kinds: [] }, 'relay');
    const declared = {
      notifications: { url: '', kinds: [], destination: {} },
    } as never;
    const sync = (name: string, manifest: never) =>
      db.transaction((tx) =>
        syncAppNotificationDestination(tx, 'relay-app', name, manifest),
      );

    await sync('Relay', {} as never);
    const find = () =>
      db.query.notificationDestinations.findFirst({
        where: { appId: 'relay-app' },
      });
    expect(await find()).toBeUndefined();

    await sync('Relay', declared);
    const created = await find();
    expect(created).toMatchObject({ type: 'app', name: 'Relay' });
    await service.createRoute({
      sourceType: 'any',
      targetType: 'destination',
      targetId: created!.id,
    });

    await sync('Relay v2', {} as never);
    expect(await find()).toMatchObject({ id: created!.id, name: 'Relay v2' });
    expect(await service.listRoutes()).toHaveLength(1);
  });
});

describe('edits and recalls', () => {
  function signedApp(
    action: 'update' | 'recall',
    payload: Record<string, unknown>,
    app = SOURCE_APP,
    secret = SIGNING_SECRET,
  ) {
    const body = JSON.stringify(payload);
    const timestamp = String(Date.now());
    return handleNotificationRequest({
      request: new Request(
        `https://hatch.example.test/api/app/${app}/notifications/${action}`,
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

  async function routeAll(...destinationIds: string[]) {
    const group = await service.createGroup({ name: 'All', destinationIds });
    await service.createRoute({
      sourceType: 'any',
      targetType: 'group',
      targetId: group.id,
    });
  }

  const envelopes = () =>
    received.map((entry) => ({
      event: entry.headers['x-hatch-event'],
      ...(JSON.parse(entry.body) as {
        type: string;
        revision: number;
        silent: boolean;
        notification: { title: string; body: string | null };
      }),
    }));

  it('sends subscribers one event for the latest state and leaves others alone', async () => {
    const { destination: subscribed } = await service.createWebhook({
      name: 'Subscribed',
      url: webhookUrl,
      lifecycleEvents: true,
    });
    const { destination: plain } = await service.createWebhook({
      name: 'Plain',
      url: webhookUrl,
    });
    await db.transaction((tx) =>
      syncAppNotificationDestination(tx, DEST_APP, 'Destination App', {
        notifications: { kinds: [], destination: { lifecycleEvents: true } },
      } as never),
    );
    vi.mocked(callAppBackend).mockResolvedValue({
      status: 200,
      body: '{}',
      contentType: 'application/json',
    });
    await routeAll(subscribed.id, plain.id, 'dest-app-destination');
    const { id } = await ingestNotification({
      source: appSource,
      kind: KINDS[0],
      push: push(),
    });
    await runAllDue();
    expect(received).toHaveLength(2);
    expect(callAppBackend).toHaveBeenCalledTimes(1);

    // Two edits before the dispatcher runs collapse into one event.
    expect((await signedApp('update', { id, title: 'First' })).status).toBe(
      200,
    );
    const second = await signedApp('update', { id, body: 'Now with body' });
    expect(await second.json()).toEqual({
      id,
      revision: 3,
      recalled: false,
      changed: true,
    });
    received.length = 0;
    await runAllDue();
    expect(envelopes()).toEqual([
      expect.objectContaining({
        event: 'hatch.notification.updated',
        type: 'hatch.notification.updated',
        revision: 3,
        notification: expect.objectContaining({
          title: 'First',
          body: 'Now with body',
          revision: 3,
        }),
      }),
    ]);
    const appCall = vi.mocked(callAppBackend).mock.calls.at(-1)!;
    expect(JSON.parse(String(appCall[2]!.body))).toMatchObject({
      type: 'hatch.notification.updated',
      revision: 3,
    });

    // A silent update with unchanged content is not an edit.
    const same = await signedApp('update', {
      id,
      title: 'First',
      silent: true,
    });
    expect(await same.json()).toMatchObject({ revision: 3, changed: false });

    const recalled = await signedApp('recall', { id });
    expect(await recalled.json()).toEqual({
      id,
      revision: 4,
      recalled: true,
      changed: true,
    });
    received.length = 0;
    await runAllDue();
    expect(envelopes()).toEqual([
      expect.objectContaining({
        type: 'hatch.notification.recalled',
        revision: 4,
      }),
    ]);
    expect(callAppBackend).toHaveBeenCalledTimes(3);

    const detail = await service.getNotification(id);
    expect(detail).toMatchObject({ revision: 4, title: 'First' });
    expect(detail.recalledAt).not.toBeNull();
    expect(
      Object.fromEntries(
        detail.deliveryList.map((d) => [
          d.destinationName,
          [d.status, d.deliveredRevision],
        ]),
      ),
    ).toEqual({
      Subscribed: ['succeeded', 4],
      Plain: ['succeeded', 1],
      'Destination App': ['succeeded', 4],
    });
  });

  it('keeps an outstanding alert independently for each destination', async () => {
    const fast = await service.createWebhook({
      name: 'Fast',
      url: webhookUrl,
      lifecycleEvents: true,
    });
    const slow = await service.createWebhook({
      name: 'Slow',
      url: webhookUrl,
      lifecycleEvents: true,
    });
    await routeAll(fast.destination.id, slow.destination.id);
    const { id } = await ingestNotification({
      source: appSource,
      kind: KINDS[0],
      push: push(),
    });
    await runAllDue();
    await signedApp('update', { id, title: 'Alert' });
    const claimed = await claimDueDeliveries(5);
    // Only one destination receives this alert before the quiet correction.
    await runClaimedDelivery(claimed[0], adapters);
    await signedApp('update', { id, body: 'Correction', silent: true });
    await runClaimedDelivery(claimed[1], adapters);
    await runAllDue();
    expect(
      envelopes()
        .filter((entry) => entry.revision === 3)
        .map((entry) => entry.silent)
        .sort(),
    ).toEqual([false, true]);
  });

  it('never sends a recalled notification where it had not arrived yet', async () => {
    const { destination } = await service.createWebhook({
      name: 'Flaky',
      url: webhookUrl,
      lifecycleEvents: true,
    });
    await routeAll(destination.id);
    const { id } = await ingestNotification({
      source: appSource,
      kind: KINDS[0],
      push: push(),
    });
    webhookStatus = 503;
    await runAllDue();
    expect(received).toHaveLength(1);

    expect((await signedApp('recall', { id })).status).toBe(200);
    const [delivery] = (await service.getNotification(id)).deliveryList;
    expect(delivery).toMatchObject({
      status: 'canceled',
      deliveredRevision: null,
    });
    expect((await service.getNotification(id)).status).toBe('delivered');
    webhookStatus = 200;
    await db
      .update(schema.notificationDeliveries)
      .set({ nextAttemptAt: new Date(Date.now() - 1000) });
    expect(await runAllDue()).toBe(0);
    expect(received).toHaveLength(1);
  });

  it('catches up a delivery that was in flight when the edit landed', async () => {
    const { destination } = await service.createWebhook({
      name: 'Hook',
      url: webhookUrl,
      lifecycleEvents: true,
    });
    await routeAll(destination.id);
    const { id } = await ingestNotification({
      source: appSource,
      kind: KINDS[0],
      push: push(),
    });
    let editStatus = 0;
    const racing = {
      ...adapters,
      webhook: async (context: Parameters<typeof deliverToWebhook>[0]) => {
        const outcome = await deliverToWebhook(context);
        editStatus ||= (await signedApp('update', { id, title: 'Edited' }))
          .status;
        return outcome;
      },
    };
    for (const claimed of await claimDueDeliveries(5)) {
      await runClaimedDelivery(claimed, racing);
    }
    expect(editStatus).toBe(200);
    let [delivery] = (await service.getNotification(id)).deliveryList;
    expect(delivery).toMatchObject({
      status: 'pending',
      deliveredRevision: 1,
    });

    await runAllDue();
    [delivery] = (await service.getNotification(id)).deliveryList;
    expect(delivery).toMatchObject({
      status: 'succeeded',
      deliveredRevision: 2,
    });
    expect(envelopes().map((entry) => [entry.type, entry.revision])).toEqual([
      ['hatch.notification', 1],
      ['hatch.notification.updated', 2],
    ]);
  });

  it('gives a change that lands during a failing attempt a fresh series', async () => {
    const { destination } = await service.createWebhook({
      name: 'Hook',
      url: webhookUrl,
      lifecycleEvents: true,
    });
    await routeAll(destination.id);
    const { id } = await ingestNotification({
      source: appSource,
      kind: KINDS[0],
      push: push(),
    });
    webhookStatus = 503;
    let editStatus = 0;
    const racing = {
      ...adapters,
      webhook: async (context: Parameters<typeof deliverToWebhook>[0]) => {
        const outcome = await deliverToWebhook(context);
        editStatus ||= (await signedApp('update', { id, title: 'Edited' }))
          .status;
        return outcome;
      },
    };
    for (const claimed of await claimDueDeliveries(5)) {
      await runClaimedDelivery(claimed, racing);
    }
    expect(editStatus).toBe(200);
    // Not the 30 s backoff of the outdated attempt: due now, full budget.
    const [delivery] = (await service.getNotification(id)).deliveryList;
    expect(delivery).toMatchObject({ status: 'pending', attempts: 0 });
    expect(Date.parse(delivery.nextAttemptAt!)).toBeLessThanOrEqual(Date.now());

    webhookStatus = 200;
    await runAllDue();
    expect(envelopes().at(-1)).toMatchObject({
      type: 'hatch.notification',
      revision: 2,
      notification: { title: 'Edited' },
    });
  });

  it('keeps an App result when an edit lands during its delivery', async () => {
    await routeAll('dest-app-destination');
    vi.mocked(callAppBackend).mockResolvedValue({
      status: 200,
      body: JSON.stringify({ result: 'forwarded to #ops' }),
      contentType: 'application/json',
    });
    const { id } = await ingestNotification({
      source: appSource,
      kind: KINDS[0],
      push: push(),
    });
    const racing = {
      ...adapters,
      app: async (context: Parameters<typeof deliverToApp>[0]) => {
        const outcome = await deliverToApp(context);
        await signedApp('update', { id, title: 'Edited' });
        return outcome;
      },
    };
    for (const claimed of await claimDueDeliveries(5)) {
      await runClaimedDelivery(claimed, racing);
    }
    // The App takes no lifecycle events: the follow-up is skipped.
    await runAllDue();
    const [delivery] = (await service.getNotification(id)).deliveryList;
    expect(delivery).toMatchObject({
      status: 'succeeded',
      result: 'forwarded to #ops',
      deliveredRevision: 2,
    });
    expect(callAppBackend).toHaveBeenCalledTimes(1);
  });

  it('treats the same data in another key order as unchanged', async () => {
    const { id } = await ingestNotification({
      source: appSource,
      kind: KINDS[0],
      push: push('order.shipped', {
        data: { order: { id: 7, items: [1, 2] }, carrier: 'ups' },
      }),
    });
    const same = await signedApp('update', {
      id,
      silent: true,
      data: { carrier: 'ups', order: { items: [1, 2], id: 7 } },
    });
    expect(await same.json()).toMatchObject({ revision: 1, changed: false });
    const reordered = await signedApp('update', {
      id,
      data: { carrier: 'ups', order: { items: [2, 1], id: 7 } },
    });
    expect(await reordered.json()).toMatchObject({
      revision: 2,
      changed: true,
    });
  });

  it('lets a source change only its own notifications', async () => {
    const { id } = await ingestNotification({
      source: appSource,
      kind: KINDS[0],
      push: push(),
    });
    const forged = await signedApp(
      'update',
      { id, title: 'x' },
      SOURCE_APP,
      'dest-secret',
    );
    expect(forged.status).toBe(403);
    const otherApp = await signedApp('recall', { id }, DEST_APP, 'dest-secret');
    expect(otherApp.status).toBe(404);

    const { channel, token } = await service.createChannel({
      name: 'Monitoring',
      kinds: [{ kind: 'alert', name: 'Alert' }],
    });
    const channelRecall = (notificationId: string, secret = token) =>
      handleChannelPush(
        new Request(
          `https://hatch.example.test${new URL(channel.pushUrl).pathname}/recall`,
          {
            method: 'POST',
            headers: { 'x-hatch-secret': secret },
            body: JSON.stringify({ id: notificationId }),
          },
        ),
        channel.id,
        'recall',
      );
    expect((await channelRecall(id)).status).toBe(404);
    expect((await service.getNotification(id)).recalledAt).toBeNull();

    const own = await ingestNotification({
      source: { type: 'channel', channelId: channel.id, name: 'Monitoring' },
      kind: { kind: 'alert', name: 'Alert' },
      push: push('alert'),
    });
    expect((await channelRecall(own.id, `${token}x`)).status).toBe(401);
    expect((await channelRecall(own.id)).status).toBe(200);
    expect((await channelRecall(own.id)).status).toBe(200);
    expect((await service.getNotification(own.id)).revision).toBe(2);
  });

  it('edits and recalls through the App SDK, which accepts the events', async () => {
    const sdk = await import('../../../sdk-internal/app/src/notifications');
    const options = {
      url: `https://hatch.example.test/api/app/${SOURCE_APP}/notifications`,
      signingSecret: SIGNING_SECRET,
    };
    await db.transaction((tx) =>
      syncAppNotificationDestination(tx, DEST_APP, 'Destination App', {
        notifications: { kinds: [], destination: { lifecycleEvents: true } },
      } as never),
    );
    await routeAll('dest-app-destination');
    vi.mocked(callAppBackend).mockResolvedValue({
      status: 200,
      body: '{}',
      contentType: 'application/json',
    });
    vi.stubGlobal('fetch', (input: string, init: RequestInit) =>
      handleNotificationRequest({ request: new Request(input, init) }),
    );
    try {
      const { id } = await sdk.notify(
        { kind: 'order.shipped', title: 'Shipped' },
        options,
      );
      await runAllDue();
      expect(
        await sdk.updateNotification(id, { title: 'Delivered' }, options),
      ).toEqual({ id, revision: 2, recalled: false, changed: true });
      await runAllDue();
      const [, , init] = vi.mocked(callAppBackend).mock.calls.at(-1)!;
      const envelope = await sdk.verifyNotificationRequest(
        new Request('https://dest.example.test/__notification', {
          method: 'POST',
          headers: init!.headers,
          body: init!.body,
        }),
        { signingSecret: 'dest-secret' },
      );
      expect(envelope).toMatchObject({
        type: 'hatch.notification.updated',
        revision: 2,
        silent: false,
        notification: { id, title: 'Delivered' },
      });
      expect(
        await sdk.updateNotification(
          id,
          { body: 'Correction', silent: true },
          options,
        ),
      ).toMatchObject({ revision: 3, changed: true });
      await runAllDue();
      expect(
        JSON.parse(
          String(vi.mocked(callAppBackend).mock.calls.at(-1)![2]!.body),
        ),
      ).toMatchObject({ revision: 3, silent: true });
      expect(await sdk.updateNotification(id, {}, options)).toMatchObject({
        revision: 4,
        changed: true,
      });
      await runAllDue();
      expect(
        JSON.parse(
          String(vi.mocked(callAppBackend).mock.calls.at(-1)![2]!.body),
        ),
      ).toMatchObject({ revision: 4, silent: false });
      expect(await sdk.recallNotification(id, options)).toEqual({
        id,
        revision: 5,
        recalled: true,
        changed: true,
      });
      await expect(
        sdk.updateNotification(id, { title: 'Again' }, options),
      ).rejects.toMatchObject({ status: 409 });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('lets members edit and recall any notification by id', async () => {
    await db.insert(schema.user).values([
      { id: 'user-1', name: 'Owner', email: 'owner@example.test' },
      { id: 'user-2', name: 'Other', email: 'other@example.test' },
    ]);
    try {
      const { destination: hook } = await service.createWebhook({
        name: 'Ops hook',
        url: webhookUrl,
      });
      const { channel } = await service.createChannel({
        name: 'Monitoring',
        kinds: [{ kind: 'alert', name: 'Alert' }],
      });
      const fromChannel = await service.sendNotification({
        to: { type: 'channel', id: channel.id },
        sender: { type: 'user' as const, userId: 'user-1', name: 'Owner' },
        body: {
          kind: 'alert',
          title: 'Disk full',
          body: 'db-1',
          data: { host: 'db-1' },
        },
      });
      const fromApp = await ingestNotification({
        source: appSource,
        kind: KINDS[0],
        push: push(),
      });
      const fromOtherUser = await service.sendNotification({
        to: { type: 'destination', id: hook.id },
        sender: { type: 'user' as const, userId: 'user-2', name: 'Other' },
        body: { title: 'Deploy started' },
      });

      // Whatever sent it, and even with its Channel disabled.
      await service.updateChannel({ id: channel.id, enabled: false });
      expect(
        await service.updateNotificationAsMember({
          id: fromChannel.id,
          body: '',
          data: null,
        }),
      ).toMatchObject({ revision: 2, changed: true });
      expect(await service.getNotification(fromChannel.id)).toMatchObject({
        title: 'Disk full',
        body: null,
        data: null,
      });
      expect(
        await service.updateNotificationAsMember({
          id: fromApp.id,
          title: 'Edited by a person',
        }),
      ).toMatchObject({ revision: 2, changed: true });

      // Recalled before delivery: the destination never gets it.
      expect(
        await service.recallNotificationAsMember(fromOtherUser.id),
      ).toMatchObject({ revision: 2, recalled: true, changed: true });
      expect(
        await service.recallNotificationAsMember(fromOtherUser.id),
      ).toMatchObject({ revision: 2, changed: false });
      expect(
        (await service.getNotification(fromOtherUser.id)).deliveryList.map(
          (delivery) => delivery.status,
        ),
      ).toEqual(['canceled']);
      expect(await runAllDue()).toBe(0);
      expect(received).toHaveLength(0);
      await expect(
        service.updateNotificationAsMember({
          id: fromOtherUser.id,
          title: 'x',
        }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        service.recallNotificationAsMember('missing-notification'),
      ).rejects.toMatchObject({ status: 404 });

      // A Channel's own credentials still reach only what it sent.
      const { recallNotification } = await import('./lifecycle');
      await expect(
        recallNotification(
          { type: 'channel', channelId: channel.id },
          fromApp.id,
        ),
      ).rejects.toMatchObject({ status: 404 });
    } finally {
      await db.delete(schema.notifications);
      await db.delete(schema.user);
    }
  });

  it('rejects edits of recalled notifications and empty edits', async () => {
    const { id } = await ingestNotification({
      source: appSource,
      kind: KINDS[0],
      push: push(),
    });
    expect((await signedApp('update', { id, silent: true })).status).toBe(400);
    expect((await signedApp('update', { id, silent: 'true' })).status).toBe(
      400,
    );
    expect((await signedApp('update', { id, autoOpenUrl: true })).status).toBe(
      400,
    );
    expect((await signedApp('recall', { id })).status).toBe(200);
    const late = await signedApp('update', { id, title: 'Too late' });
    expect(late.status).toBe(409);
  });
});

describe('deletion', () => {
  it('removes a notification and its deliveries without sending anything', async () => {
    const { destination } = await service.createWebhook({
      name: 'Hook',
      url: webhookUrl,
      lifecycleEvents: true,
    });
    const group = await service.createGroup({
      name: 'All',
      destinationIds: [destination.id],
    });
    await service.createRoute({
      sourceType: 'any',
      targetType: 'group',
      targetId: group.id,
    });

    const delivered = await ingestNotification({
      source: appSource,
      kind: KINDS[0],
      push: push('order.shipped', { dedupeKey: 'order-1' }),
    });
    expect(await runAllDue()).toBe(1);
    expect(received).toHaveLength(1);
    await service.deleteNotification(delivered.id);
    await expect(service.getNotification(delivered.id)).rejects.toMatchObject({
      status: 404,
    });
    expect(
      await db.query.notificationDeliveries.findMany({
        where: { notificationId: delivered.id },
      }),
    ).toHaveLength(0);
    // Destinations are not told, and the dedupe key is free again.
    expect(await runAllDue()).toBe(0);
    expect(received).toHaveLength(1);
    const repeated = await ingestNotification({
      source: appSource,
      kind: KINDS[0],
      push: push('order.shipped', { dedupeKey: 'order-1' }),
    });
    expect(repeated).toMatchObject({ deduplicated: false });
    expect(repeated.id).not.toBe(delivered.id);

    // A delivery that was still due never goes out.
    await service.deleteNotification(repeated.id);
    expect(await runAllDue()).toBe(0);
    expect(received).toHaveLength(1);

    // An attempt already in flight finishes without being recorded.
    const racing = await ingestNotification({
      source: appSource,
      kind: KINDS[0],
      push: push(),
    });
    const deleting = {
      ...adapters,
      webhook: async (context: Parameters<typeof deliverToWebhook>[0]) => {
        await service.deleteNotification(racing.id);
        return deliverToWebhook(context);
      },
    };
    for (const claimed of await claimDueDeliveries(5)) {
      await runClaimedDelivery(claimed, deleting);
    }
    expect(received).toHaveLength(2);
    expect(await db.query.notificationDeliveries.findMany()).toHaveLength(0);
    expect(await service.listNotifications({})).toMatchObject({ items: [] });

    await expect(service.deleteNotification(racing.id)).rejects.toMatchObject({
      status: 404,
    });
  });
});
