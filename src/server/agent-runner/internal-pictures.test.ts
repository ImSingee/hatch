/** The pictures an Agent looked at, from the Runner to the chat that shows
 * them (`PlatformClient.storePicture`). */
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const root = await mkdtemp(path.join(tmpdir(), 'hatch-pictures-'));
process.env.HATCH_DATA_DIR = root;

vi.mock('~/db', async () => {
  const { createTestDb } = await import('~/db/test-db');
  return createTestDb();
});
vi.mock('~auth/server', () => ({ auth: {} }));

const { db, schema } = await import('~/db');
const { createInternalHttpHandler } = await import('./internal-server');
const { createPlatformRestClient } = await import('~/runner/platform-rest');
const {
  PENDING_ATTACHMENT_TTL_MS,
  getAgentAttachment,
  prunePendingAgentAttachments,
} = await import('~server/agent-attachments');

const SESSION = 'session-pictures';
let server: http.Server;
let client: ReturnType<typeof createPlatformRestClient>;

beforeAll(async () => {
  await db.insert(schema.agentSessions).values({ id: SESSION, title: 'Look' });
  server = http.createServer(createInternalHttpHandler('runner', 'builder'));
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address() as { port: number };
  client = createPlatformRestClient({
    baseUrl: `http://127.0.0.1:${address.port}`,
    token: 'runner',
  });
});

afterAll(async () => {
  await new Promise((resolve) => {
    server.close(resolve);
  });
  await rm(root, { recursive: true, force: true });
});

it('keeps a picture as long as its chat', async () => {
  const body = Uint8Array.from([1, 2, 3]);
  const id = await client.storePicture(SESSION, {
    name: '列表.png',
    mimeType: 'image/png',
    body,
  });
  await prunePendingAgentAttachments(
    new Date(Date.now() + 2 * PENDING_ATTACHMENT_TTL_MS),
  );

  const kept = await getAgentAttachment(id, SESSION);
  expect(kept?.attachment).toMatchObject({
    name: '列表.png',
    mimeType: 'image/png',
    size: 3,
  });
  expect(Uint8Array.from(kept!.body)).toEqual(body);
});

it.each([
  ['text/html', 3, '415'],
  ['image/svg+xml', 3, '415'],
  ['image/png', 3_700_001, '413'],
])('refuses %s of %d bytes', async (mimeType, size, status) => {
  await expect(
    client.storePicture(SESSION, {
      name: 'x',
      mimeType,
      body: new Uint8Array(size),
    }),
  ).rejects.toThrow(status);
});
