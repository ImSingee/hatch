/** A picture the Agent looked at shows under its step, and larger once
 * pressed. */
import { expect, open, test } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const call = (id: string, path: string) => ({
  type: 'toolCall',
  id,
  name: 'read_file',
  arguments: { path },
});
const result = (id: string, text: string, details: object) => ({
  role: 'toolResult',
  toolCallId: id,
  toolName: 'read_file',
  content: [{ type: 'text', text }],
  details,
});
const chat = {
  id: 'c1',
  title: 'Seed swap',
  updatedAt: '2026-12-07T09:00:00.000Z',
  messageCount: 4,
  activity: 'idle',
  messages: [
    { role: 'user', content: [{ type: 'text', text: 'Look at it' }] },
    {
      role: 'assistant',
      content: [call('r1', 'list.png'), call('r2', 'notes.md')],
    },
    result('r1', 'list.png (image/png, 70 bytes)', { pictureId: 'p1' }),
    result('r2', 'Notes', {}),
  ],
};

test('shows the pictures the Agent looked at', async () => {
  const asked: string[] = [];
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: {
      [`POST ${ORIGIN}/*`]: ({ url }) =>
        url.endsWith('/ListSessions')
          ? { body: { sessions: [chat] } }
          : url.endsWith('/GetSession')
            ? { body: { session: chat } }
            : { status: 501, body: { code: 'unimplemented' } },
      [`GET ${ORIGIN}/api/agent/attachments/*`]: ({ url }) => {
        asked.push(url);
        return {
          headers: { 'content-type': 'image/png' },
          body: Uint8Array.from(atob(PNG), (char) => char.charCodeAt(0)),
        };
      },
    },
    host: {
      handlers: {
        'hatch.host.session.expired': null,
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Test host', version: '1.0.0', platform: 'macos' },
          capabilities: [],
        },
        'hatch.host.session.get': {
          origin: ORIGIN,
          token: 't0k3n',
          user: { id: 'u1', name: 'Avery Example', email: null },
        },
      },
      params: { route: '/agent' },
    },
  });
  await app.press('text:Seed swap');
  const picture = 'label:Picture the Agent looked at';
  await app.waitFor('text:Look at it');
  if (!app.shows(picture)) await app.press('text:/^(Incomplete|Worked)/');
  await app.waitFor(picture);
  expect(asked).toEqual([`${ORIGIN}/api/agent/attachments/p1`]);
  const height = () => app.layout(picture)!.height;
  const small = height();
  await app.press(picture);
  expect(height()).toBeGreaterThan(small * 2);
});
