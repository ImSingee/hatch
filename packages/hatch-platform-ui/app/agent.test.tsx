/**
 * The built-in bundle (`main.tsx`) on a host that answers `hatch.host.*`
 * and an instance stubbed here: the chat list pages, marks unread chats
 * until they are opened, renames and deletes from a row's menu, and a chat
 * answers the Agent's question and follows the reply as it streams, on
 * every look. A host on another contract major gets no screens.
 */
import { expect, open, test } from 'nsh/test';
import type { App, OpenOptions, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';
const USER = { id: 'u1', name: 'Avery Example', email: null };
const READ_KEY = `hatch.platform-ui.read:${ORIGIN}:${USER.id}`;
const at = (minute: number) =>
  new Date(Date.UTC(2026, 11, 7, 9, minute)).toISOString();

type Chat = {
  id: string;
  title: string;
  updatedAt: string;
  activity?: string;
  messages?: unknown[];
  activeRun?: unknown;
  runs?: unknown[];
};

/** A stand-in instance: its chats, newest first, and the event streams of
 * its runs by run id (`after` is where a reconnect resumes). */
function instance(
  chats: Chat[],
  streams: Record<
    string,
    (after: number) => StubResponse | Promise<StubResponse>
  > = {},
) {
  const rpc = (method: string, input: Record<string, unknown>) => {
    switch (method) {
      case 'ListSessions': {
        const start = Number(input.cursor ?? 0);
        const end = start + Number(input.limit);
        return {
          sessions: chats.slice(start, end).map((chat) => ({
            id: chat.id,
            title: chat.title,
            updatedAt: chat.updatedAt,
            messageCount: chat.messages?.length ?? 0,
            activity: chat.activity ?? 'idle',
          })),
          ...(end < chats.length ? { nextCursor: String(end) } : {}),
        };
      }
      case 'GetSession': {
        const chat = chats.find((entry) => entry.id === input.id);
        if (!chat) return { status: 404, body: { code: 'not_found' } };
        return { session: chat };
      }
      case 'RenameSession': {
        const chat = chats.find((entry) => entry.id === input.id);
        if (chat) {
          chat.title = String(input.title);
          chat.updatedAt = at(59);
        }
        return {};
      }
      case 'DeleteSession':
        chats.splice(
          chats.findIndex((entry) => entry.id === input.id),
          1,
        );
        return {};
      case 'GetModelCatalog':
        return {
          providers: [{ id: 'p1', models: [{ modelId: 'm1' }] }],
          defaultModel: { providerId: 'p1', modelId: 'm1' },
        };
      default:
        return { status: 501, body: { code: 'unimplemented' } };
    }
  };
  const answers: unknown[] = [];
  let answered: () => void = () => undefined;
  const answeredOnce = new Promise<void>((resolve) => {
    answered = resolve;
  });
  const network: OpenOptions['network'] = {
    [`POST ${ORIGIN}/*`]: (request: StubRequest) => {
      const url = request.url.slice(ORIGIN.length);
      const method =
        /^\/api\/rpc\/hatch\.platform\.v1\.AgentService\/(\w+)$/.exec(url)?.[1];
      if (method) {
        const answer = rpc(method, JSON.parse(request.body ?? '{}'));
        return 'status' in answer ? (answer as StubResponse) : { body: answer };
      }
      if (url.endsWith('/answer')) {
        answers.push(JSON.parse(request.body ?? '{}'));
        answered();
        return { body: { ok: true } };
      }
      return { status: 404, body: { code: 'not_found' } };
    },
    [`GET ${ORIGIN}/*`]: (request: StubRequest) => {
      const match = /\/api\/agent\/runs\/([^/]+)\/events\?after=(\d+)$/.exec(
        request.url,
      );
      const stream = match ? streams[match[1]] : undefined;
      return stream
        ? stream(Number(match?.[2]))
        : { status: 404, body: { code: 'not_found' } };
    },
  };
  return { network, answers, answeredOnce };
}

function sse(events: { seq: number; event: unknown }[]): StubResponse {
  return {
    headers: { 'content-type': 'text/event-stream' },
    body: events
      .map((packet) => `data: ${JSON.stringify(packet)}\n\n`)
      .join(''),
  };
}

function host(
  contract = { min: 1, max: 1 },
  session: unknown = {
    origin: ORIGIN,
    token: 't0k3n',
    user: USER,
  },
) {
  return {
    handlers: {
      'hatch.host.hello': {
        contract,
        host: { name: 'Test host', version: '1.0.0', platform: 'macos' },
        capabilities: ['url.open'],
      },
      'hatch.host.session.get': session,
    },
  };
}

function manyChats(count: number): Chat[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `c${count - index}`,
    title: `Chat ${count - index}`,
    updatedAt: at(count - index),
  }));
}

const unreadCount = (app: App) =>
  app.texts().filter((text) => text === 'Unread').length;

test('pages the chats, and marks them unread until opened', async () => {
  const { network } = instance(manyChats(35));
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network,
    host: host(),
    // Read long before the chats changed.
    storage: {
      [READ_KEY]: JSON.stringify({ baseline: at(0), seen: {} }),
    },
  });
  await app.waitFor('text:Chat 35');
  const unread = unreadCount(app);
  expect(unread).toBeGreaterThan(0);
  await app.press('text:Chat 35');
  await app.waitUntil(() => unreadCount(app) === unread - 1);
  expect(JSON.parse(app.storage()[READ_KEY]).seen.c35).toBe(at(35));
  await app.scroll('text:Chat 30', 4000);
  await app.waitFor('text:Chat 1');
  expect(
    app
      .requests()
      .some((request) => (request.body ?? '').includes('"cursor":"30"')),
  ).toBe(true);
});

test('renames and deletes a chat from its menu, keeping the open chat', async () => {
  const chats = manyChats(3);
  const { network } = instance(chats);
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network,
    host: host(),
  });
  await app.waitFor('text:Chat 3');
  await app.press('text:Chat 3');
  await app.waitFor('text:Ask the Agent');
  await app.rightClick('label:Chat 1');
  await app.press('label:Rename');
  await app.waitFor('text:Rename chat');
  await app.clear('label:Title');
  await app.type('label:Title', 'Seed swap');
  await app.press('text:Save');
  await app.waitFor('text:Seed swap');
  expect(chats.find((chat) => chat.id === 'c1')?.title).toBe('Seed swap');
  // The open chat stayed open.
  expect(app.shows('text:Ask the Agent')).toBe(true);
  // The first row menu has finished closing.
  await app.waitUntil(() => !app.shows('text:Rename'));
  await app.rightClick('label:Chat 2');
  await app.press('label:Delete');
  await app.waitFor('text:Delete “Chat 2”?');
  // The row menu closes as the confirmation opens.
  await app.waitUntil(() => !app.shows('text:Rename'));
  await app.press('text:Delete');
  await app.waitUntil(() => !app.shows('text:Chat 2'));
  expect(chats.map((chat) => chat.id)).toEqual(['c3', 'c1']);
});

const QUESTION = {
  id: 'q1',
  prompt: 'Which **platforms** first?',
  allowMultiple: false,
  options: [
    { id: 'o1', label: 'Phone' },
    { id: 'o2', label: 'Desktop' },
  ],
};

for (const platform of ['macos', 'windows', 'web', 'ios', 'android'] as const) {
  test(`${platform}: answers the Agent's question and follows the reply`, async () => {
    const user = {
      role: 'user',
      content: [{ type: 'text', text: 'Build a habit tracker.' }],
    };
    const chat: Chat = {
      id: 'c1',
      title: 'Habit tracker',
      updatedAt: at(5),
      activity: 'needs_input',
      messages: [user],
      activeRun: {
        id: 'r1',
        status: 'blocked',
        startedAt: at(5),
        userTurn: 0,
        pendingAsk: { askId: 'a1', questions: [QUESTION] },
      },
      runs: [{ id: 'r1', status: 'blocked', startedAt: at(5), userTurn: 0 }],
    };
    const asked = [
      { seq: 1, event: { type: 'assistant_start' } },
      { seq: 2, event: { type: 'text', delta: 'Let me check.' } },
      {
        seq: 3,
        event: { type: 'tool_start', id: 't1', name: 'ask', args: {} },
      },
      { seq: 4, event: { type: 'ask', askId: 'a1', questions: [QUESTION] } },
    ];
    const reply = [
      { seq: 5, event: { type: 'ask_answered', askId: 'a1' } },
      {
        seq: 6,
        event: { type: 'tool_end', id: 't1', name: 'ask', isError: false },
      },
      { seq: 7, event: { type: 'turn_end' } },
      { seq: 8, event: { type: 'assistant_start' } },
      { seq: 9, event: { type: 'text', delta: 'Desktop it is.' } },
      { seq: 10, event: { type: 'done' } },
    ];
    const server = instance([chat], {
      // Blocked on the question: the stream holds until it is answered.
      r1: (after) =>
        after < 4
          ? sse(asked.filter((packet) => packet.seq > after))
          : server.answeredOnce.then(() => {
              // The run saves its messages as it ends.
              chat.messages = [
                user,
                {
                  role: 'assistant',
                  content: [
                    { type: 'text', text: 'Let me check.' },
                    { type: 'toolCall', id: 't1', name: 'ask', arguments: {} },
                  ],
                },
                { role: 'toolResult', toolCallId: 't1', isError: false },
                {
                  role: 'assistant',
                  content: [{ type: 'text', text: 'Desktop it is.' }],
                },
              ];
              chat.activeRun = undefined;
              chat.activity = 'idle';
              chat.runs = [
                {
                  id: 'r1',
                  status: 'completed',
                  startedAt: at(5),
                  userTurn: 0,
                },
              ];
              return sse(reply.filter((packet) => packet.seq > after));
            }),
    });
    const app = await open('./main.tsx', {
      platform,
      network: server.network,
      host: host(),
    });
    await app.waitFor('text:Habit tracker');
    await app.press('text:Habit tracker');
    await app.waitFor('text:Which platforms first?');
    await app.press('text:Desktop');
    await app.press('text:Send answers');
    await app.waitFor('text:Desktop it is.');
    expect(server.answers).toEqual([
      {
        askId: 'a1',
        answers: [{ questionId: 'q1', selectedOptionIds: ['o2'] }],
      },
    ]);
    // The question went with the answer; nothing kept reconnecting.
    await app.waitUntil(() => !app.shows('text:Which platforms first?'));
    expect(app.shows('text:Reconnecting…')).toBe(false);
  });
}

test('stops following a run the instance no longer has', async () => {
  const chat: Chat = {
    id: 'c1',
    title: 'Seed swap',
    updatedAt: at(5),
    activity: 'working',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Swap seeds.' }] },
    ],
    activeRun: { id: 'r9', status: 'running', startedAt: at(5), userTurn: 0 },
    runs: [{ id: 'r9', status: 'running', startedAt: at(5), userTurn: 0 }],
  };
  // No stream for r9: its events answer 404, and the chat then has no run.
  const server = instance([chat]);
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  await app.waitFor('text:Seed swap');
  const events = () =>
    app.requests().filter((request) => request.url.includes('/events')).length;
  await app.press('text:Seed swap');
  await app.waitUntil(() => events() === 1);
  chat.activeRun = undefined;
  chat.runs = [];
  chat.activity = 'idle';
  await app.wait(3000);
  expect(events()).toBe(1);
  expect(app.shows('text:Reconnecting…')).toBe(false);
  // The composer is free again.
  expect(app.shows('label:Send')).toBe(true);
});

test('shows no screens to a host on another contract, or signed out', async () => {
  const { network } = instance([]);
  const newer = await open('./main.tsx', {
    network,
    host: host({ min: 2, max: 3 }),
  });
  await newer.waitFor('text:Update the app');
  const signedOut = await open('./main.tsx', {
    network,
    host: host({ min: 1, max: 1 }, null),
  });
  await signedOut.waitFor(
    'text:Sign in to your Hatch instance in the app to see your chats.',
  );
  expect(signedOut.requests()).toEqual([]);
});
