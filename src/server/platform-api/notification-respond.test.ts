/**
 * `RespondToNotification` records where an answer was given as the request
 * names it (the phone or tablet app, the desktop app, the CLI by default),
 * and refuses a place a client cannot claim (`web`, `push`).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicApiContext } from './auth';

const fixture = vi.hoisted(() => ({
  responders: [] as { via: string; name: string }[],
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
vi.mock('~server/notifications/responses', async (original) => ({
  ...(await original<typeof import('~server/notifications/responses')>()),
  respondToNotification: async (
    _id: string,
    answers: Record<string, string>,
    responder: { userId: string | null; name: string; via: string },
  ) => {
    fixture.responders.push({ via: responder.via, name: responder.name });
    return {
      round: 1,
      answers,
      respondedBy: { userId: responder.userId, name: responder.name },
      via: responder.via,
      destinationId: null,
      respondedAt: '2026-12-08T00:00:00.000Z',
    };
  },
}));
vi.stubEnv('SECRET', 'notification-respond-test-secret-at-least-32-chars');
vi.stubEnv('APP_URL', 'https://hatch.example.test');

const { handlePlatformApiRequest } = await import('./http');

async function respond(via?: string) {
  const response = await handlePlatformApiRequest(
    new Request(
      'https://hatch.example.test/api/rpc/hatch.platform.v1.NotificationService/RespondToNotification',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'connect-protocol-version': '1',
        },
        body: JSON.stringify({
          id: 'n1',
          answers: { pick: { value: 'yes' } },
          ...(via === undefined ? {} : { via }),
        }),
      },
    ),
  );
  return { status: response.status, data: await response.json() };
}

beforeEach(() => {
  fixture.responders = [];
});

describe('RespondToNotification', () => {
  it.each([
    ['mobile', 'mobile'],
    ['desktop', 'desktop'],
    ['web', 'web'],
    ['cli', 'cli'],
    [undefined, 'cli'],
  ])('records via %s as %s', async (via, recorded) => {
    const { status, data } = await respond(via);
    expect(status).toBe(200);
    expect(fixture.responders).toEqual([{ via: recorded, name: 'Ada' }]);
    expect(data.response.via).toBe(recorded);
  });

  it.each(['push', 'phone'])('refuses via %s', async (via) => {
    const { status, data } = await respond(via);
    expect(status).toBe(400);
    expect(data.code).toBe('invalid_argument');
    expect(fixture.responders).toEqual([]);
  });
});
