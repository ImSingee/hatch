/**
 * `GetNotificationReadState` counts from the reader's own read position, or
 * from one the request names (a notification and its activity time, or a
 * time with none read at it), and refuses a position it cannot use.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicApiContext } from './auth';

const fixture = vi.hoisted(() => ({
  from: [] as unknown[],
}));

vi.mock('~/db', async () => {
  const { createTestDb } = await import('~/db/test-db');
  return createTestDb();
});
vi.mock('./auth', () => ({
  authenticatePublicApi: async (): Promise<PublicApiContext> => ({
    run: null,
    session: { id: 's1', expiresAt: new Date(Date.now() + 60_000) },
    status: {
      authenticated: true,
      credentialType: 'session',
      authority: 'platform',
      expiresAt: null,
      user: { id: 'u1', email: 'ada@example.test', name: 'Ada' },
    },
  }),
}));
vi.mock('~server/notifications/read-state', async (original) => ({
  ...(await original<typeof import('~server/notifications/read-state')>()),
  getReadState: async (_reader: unknown, from?: unknown) => {
    fixture.from.push(from);
    return {
      readThroughId: 'n1',
      readThroughAt: '2026-12-08T00:00:00.000Z',
      unreadCount: 2,
      firstUnreadId: 'n2',
    };
  },
}));
vi.stubEnv('SECRET', 'notification-read-state-test-secret-at-least-32');
vi.stubEnv('APP_URL', 'https://hatch.example.test');

const { handlePlatformApiRequest } = await import('./http');

async function readState(body: Record<string, unknown>) {
  const response = await handlePlatformApiRequest(
    new Request(
      'https://hatch.example.test/api/rpc/hatch.platform.v1.NotificationService/GetNotificationReadState',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'connect-protocol-version': '1',
        },
        body: JSON.stringify(body),
      },
    ),
  );
  return { status: response.status, data: await response.json() };
}

beforeEach(() => {
  fixture.from = [];
});

describe('GetNotificationReadState', () => {
  it('counts from the reader own position, or from the one named', async () => {
    expect(await readState({})).toMatchObject({
      status: 200,
      data: { state: { unreadCount: 2, firstUnreadId: 'n2' } },
    });
    await readState({
      after: { notificationId: 'n7', activityAt: '2026-12-07T09:04:00.000Z' },
    });
    await readState({ afterTime: '2026-12-07T08:00:00Z' });
    // Any RFC 3339 spelling: `t` and `z` in lower case, a long fraction.
    await readState({ afterTime: '2026-12-07t16:00:00.123456789012+08:00' });
    await readState({ afterTime: '2026-12-07t08:00:00z' });
    expect(fixture.from).toEqual([
      undefined,
      {
        activityAt: new Date('2026-12-07T09:04:00.000Z'),
        notificationId: 'n7',
      },
      { activityAt: new Date('2026-12-07T08:00:00Z'), notificationId: '' },
      { activityAt: new Date('2026-12-07T08:00:00.123Z'), notificationId: '' },
      { activityAt: new Date('2026-12-07T08:00:00Z'), notificationId: '' },
    ]);
  });

  it('refuses a position without both parts, or with a time it cannot read', async () => {
    for (const body of [
      { after: { notificationId: 'n7' } },
      { after: { activityAt: '2026-12-07T09:04:00.000Z' } },
      { after: { notificationId: 'n7', activityAt: 'yesterday' } },
      { afterTime: '' },
      { afterTime: 'soon' },
      // Not rolled into the next month, nor read in the server's zone.
      { afterTime: '2026-02-30T00:00:00Z' },
      { afterTime: '2026-12-07T08:00:00' },
      // Before year 1, which the database cannot store.
      { afterTime: '0000-06-01T00:00:00Z' },
      { afterTime: '0001-01-01T00:00:00+01:00' },
      // After year 9999 once the offset is applied, which RFC 3339 cannot
      // write; and a leap second.
      { afterTime: '9999-12-31T23:59:59-01:00' },
      { afterTime: '2016-12-31T23:59:60Z' },
      { after: { notificationId: 'n7', activityAt: '2026-02-30T09:04:00Z' } },
    ])
      expect(await readState(body)).toMatchObject({
        status: 400,
        data: { code: 'invalid_argument' },
      });
    expect(fixture.from).toEqual([]);
  });
});
