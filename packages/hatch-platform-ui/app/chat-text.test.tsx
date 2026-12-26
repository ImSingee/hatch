/**
 * What the UI gives a host that finds and copies a chat's text
 * (`chat.text`): every message of the chat, also those far from the screen,
 * with the test ids that name the rows, and it scrolls where the host asks.
 */
import { expect, open, test } from 'nsh/test';
import type { ChatText } from './host/contract';

const ORIGIN = 'https://hatch.example.test';
const LENGTH = 60;
const chat = {
  id: 'c1',
  title: 'Seed swap',
  updatedAt: '2026-12-07T09:00:00.000Z',
  messageCount: LENGTH,
  activity: 'idle',
  messages: Array.from({ length: LENGTH }, (_, at) => ({
    role: at % 2 ? 'assistant' : 'user',
    content: [
      { type: 'text', text: at % 2 ? `**Answer** ${at}` : `Question ${at}` },
    ],
  })),
};

async function show(capabilities: string[]) {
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
    },
    host: {
      handlers: {
        'hatch.host.session.expired': null,
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Test host', version: '1.0.0', platform: 'macos' },
          capabilities,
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
  await app.waitFor(`text:Question ${LENGTH - 2}`);
  // The rows' ids start with a name of this chat's own.
  const layout = JSON.stringify(await app.layoutTree());
  return { app, rows: /"testID":"(chat-\w+)\//.exec(layout)?.[1] };
}

test('a host that takes the text of a chat gets all of it', async () => {
  const { app, rows } = await show(['chat.text']);
  const given = async () =>
    (await app.nativeProps(`id:${rows}/`))!.props as unknown as ChatText;
  let texts: ChatText['texts'] = {};
  for (let wait = 0; wait < 250 && !texts['m:user/0']; wait += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    texts = (await given()).texts;
  }
  const { keys, live } = await given();
  expect(keys).toHaveLength(LENGTH);
  expect(Object.keys(texts)).toHaveLength(LENGTH);
  expect(texts['m:user/0']).toBe('Question 0');
  // As a copy of what shows has it.
  expect(texts['m:agent/1.0']).toBe('Answer 1');
  expect(live).toEqual({});

  expect(app.shows('text:Question 4')).toBe(false);
  await app.nativeEvent(`id:${rows}/`, 'reveal', 'm:user/4');
  await app.waitFor('text:Question 4');
  expect(app.shows(`id:${rows}/m:user/4`)).toBe(true);
});

test('any other host gets none of it', async () => {
  expect((await show(['url.open'])).rows).toBeUndefined();
});
