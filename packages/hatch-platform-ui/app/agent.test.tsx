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

/** A stand-in instance: its chats, newest first, the event streams of its
 * runs by run id (`after` is where a reconnect resumes), and what starting
 * a run answers. */
function instance(
  chats: Chat[],
  streams: Record<
    string,
    (
      after: number,
      request: StubRequest,
    ) => StubResponse | Promise<StubResponse>
  > = {},
  startRun: (body: Record<string, unknown>) => StubResponse = () => ({
    status: 501,
    body: { code: 'unimplemented' },
  }),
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
      if (url === '/api/agent/runs')
        return startRun(JSON.parse(request.body ?? '{}'));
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
        ? stream(Number(match?.[2]), request)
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
      'hatch.host.session.expired': null,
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

/** A chat that ended its last run: a message and its reply. */
function quietChat(): Chat {
  return {
    id: 'c1',
    title: 'Seed swap',
    updatedAt: at(5),
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Swap seeds.' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Swapped.' }] },
    ],
    runs: [{ id: 'r1', status: 'completed', startedAt: at(5), userTurn: 0 }],
  };
}

const runStarts = (app: App) =>
  app
    .requests()
    .filter((request) => request.url === `${ORIGIN}/api/agent/runs`)
    .map((request) => JSON.parse(request.body ?? '{}'));

test('sends a photo as an image the model sees, once per message', async () => {
  const chat = quietChat();
  const photo = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 3]);
  let starts = 0;
  const server = instance(
    [chat],
    { r2: () => sse([{ seq: 1, event: { type: 'done' } }]) },
    () => {
      starts += 1;
      // The first two answers are lost: the run may have started.
      return starts <= 2
        ? { body: '<html>Bad gateway</html>' }
        : { body: { runId: 'r2', startedAt: at(6), userTurn: 2 } };
    },
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  app.onPick(() => [{ name: 'leaf.png', type: 'image/png', data: photo }]);
  await app.waitFor('text:Seed swap');
  await app.press('text:Seed swap');
  await app.waitFor('text:Swapped.');
  await app.press('label:Attach');
  await app.press('text:Photos');
  await app.waitFor('text:leaf.png');
  expect(app.picks()[0]?.maxDimension).toBe(1280);
  await app.type('label:Message', 'Plant these.');
  await app.press('label:Send');
  // Sent again under the same id, the instance would take it once; both
  // answers lost, the draft stays.
  await app.waitUntil(() => runStarts(app).length === 2);
  const [first, second] = runStarts(app);
  expect(second).toEqual(first);
  expect(first.images).toEqual([
    { data: btoa(String.fromCharCode(...photo)), mimeType: 'image/png' },
  ]);
  expect(first.attachmentIds).toEqual([]);
  expect(app.requests().some((request) => request.method === 'PUT')).toBe(
    false,
  );
  expect(app.shows('text:leaf.png')).toBe(true);
  // A changed draft is another message, under a new id.
  await app.type('label:Message', ' Water them.');
  await app.press('label:Send');
  await app.waitUntil(() => runStarts(app).length === 3);
  const third = runStarts(app)[2];
  expect(third.clientMessageId).not.toBe(first.clientMessageId);
  expect(third.images).toEqual(first.images);
  await app.waitUntil(() => !app.shows('text:leaf.png'));
});

test('sends with the default model again once the one a draft took is disabled', async () => {
  let defaultModel = 'm1';
  const server = instance(
    [quietChat()],
    { r2: () => sse([{ seq: 1, event: { type: 'done' } }]) },
    (body) => {
      if (starts.length === 0) {
        // The answer is lost, and meanwhile the model is disabled and
        // another becomes the default.
        defaultModel = 'm2';
        starts.push(body);
        return { body: '<html>Bad gateway</html>' };
      }
      starts.push(body);
      return body.modelId === defaultModel
        ? { body: { runId: 'r2', startedAt: at(6), userTurn: 1 } }
        : {
            status: 409,
            headers: { 'hatch-error-code': 'agent.modelUnavailable' },
            body: 'The selected Agent model is unavailable.',
          };
    },
  );
  const starts: Record<string, unknown>[] = [];
  const post = server.network?.[`POST ${ORIGIN}/*`] as (
    request: StubRequest,
  ) => StubResponse | Promise<StubResponse>;
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    host: host(),
    network: {
      ...server.network,
      [`POST ${ORIGIN}/*`]: (request: StubRequest) =>
        request.url.endsWith('/GetModelCatalog')
          ? {
              body: {
                providers: [{ id: 'p1', models: [{ modelId: defaultModel }] }],
                defaultModel: { providerId: 'p1', modelId: defaultModel },
              },
            }
          : post(request),
    },
  });
  await app.press('text:Seed swap');
  await app.waitFor('text:Swapped.');
  await app.type('label:Message', 'Plant these.');
  await app.press('label:Send');
  // The resend of the lost send names its model, which is gone: that send
  // never went through.
  await app.waitUntil(() => starts.length === 2);
  await app.press('label:Send');
  await app.waitUntil(() => starts.length === 3);
  const [lost, resent, sent] = starts;
  expect(resent).toEqual(lost);
  expect(lost.modelId).toBe('m1');
  expect(sent.modelId).toBe('m2');
  expect(sent.clientMessageId).not.toBe(lost.clientMessageId);
  await app.waitUntil(() => app.value('label:Message') === '');
});

test('counts photos and files together against the six a message takes', async () => {
  const photo = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 3]);
  const server = instance([quietChat()]);
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  let picks = 0;
  app.onPick(() =>
    picks++ === 0
      ? Array.from({ length: 6 }, (_, index) => ({
          name: `leaf-${index}.png`,
          type: 'image/png',
          data: photo,
        }))
      : [
          {
            name: 'planting-notes.txt',
            type: 'text/plain',
            data: new Uint8Array([104, 105]),
          },
        ],
  );
  await app.press('text:Seed swap');
  await app.waitFor('text:Swapped.');
  await app.press('label:Attach');
  await app.press('text:Photos');
  await app.waitFor('text:leaf-5.png');
  await app.press('label:Attach');
  await app.press('text:Files');
  await app.waitFor('text:Up to 6 photos and files in all');
  expect(app.requests().some((request) => request.method === 'PUT')).toBe(
    false,
  );
});

test('follows the run again once the host replaces a refused token', async () => {
  const chat: Chat = {
    ...quietChat(),
    activity: 'working',
    activeRun: { id: 'r2', status: 'running', startedAt: at(6), userTurn: 2 },
    runs: [{ id: 'r2', status: 'running', startedAt: at(6), userTurn: 2 }],
  };
  const tokens: string[] = [];
  const server = instance([chat], {
    r2: (_after, request) => {
      tokens.push(request.headers.authorization);
      return request.headers.authorization === 'Bearer n3w'
        ? sse([
            { seq: 1, event: { type: 'assistant_start' } },
            { seq: 2, event: { type: 'text', delta: 'Back on it.' } },
            { seq: 3, event: { type: 'done' } },
          ])
        : { status: 401, body: { code: 'unauthenticated' } };
    },
  });
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  await app.waitFor('text:Seed swap');
  await app.press('text:Seed swap');
  await app.waitUntil(() => tokens.length === 1);
  // The host hears which token was refused, then signs in again.
  await app.waitUntil(() => app.host.posts().length === 1);
  expect(app.host.posts()[0]?.data).toEqual({ origin: ORIGIN, token: 't0k3n' });
  await app.host.send('hatch.host.session.changed', {
    origin: ORIGIN,
    token: 'n3w',
    user: USER,
  });
  await app.waitFor('text:Back on it.');
  expect(tokens).toEqual(['Bearer t0k3n', 'Bearer n3w']);
});

test('reads the open chat again when another device changes it', async () => {
  const chat = quietChat();
  const server = instance([chat]);
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
    clock: {},
  });
  await app.waitFor('text:Seed swap');
  await app.press('text:Seed swap');
  await app.waitFor('text:Swapped.');
  chat.messages = [
    ...(chat.messages ?? []),
    { role: 'user', content: [{ type: 'text', text: 'Any sprouts?' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Three so far.' }] },
  ];
  chat.updatedAt = at(9);
  // The list reads the chats again every ten seconds.
  await app.clock?.runFor(10_000);
  await app.waitFor('text:Three so far.');
});

test('keeps the open chat and its draft while new chats push it off the first page', async () => {
  const chats = [quietChat()];
  const server = instance(chats);
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
    clock: {},
  });
  await app.waitFor('text:Seed swap');
  await app.press('text:Seed swap');
  await app.waitFor('text:Swapped.');
  await app.type('label:Message', 'Half a thought');
  // Another device makes more chats than the first page holds.
  chats.unshift(
    ...Array.from({ length: 31 }, (_, index) => ({
      id: `n${index}`,
      title: `New ${index}`,
      updatedAt: at(50 - index),
    })),
  );
  await app.clock?.runFor(10_000);
  await app.waitFor('text:New 0');
  expect(app.shows('text:Swapped.')).toBe(true);
  expect(app.value('label:Message')).toBe('Half a thought');
});

test('keeps the draft as the window crosses the wide/narrow width', async () => {
  const server = instance([quietChat()]);
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  await app.press('text:Seed swap');
  await app.waitFor('text:Swapped.');
  await app.type('label:Message', 'Half a thought');
  // Narrow, the chat is a page pushed over the list; wide again, beside it.
  await app.setViewport(600, 760);
  await app.waitFor('text:Swapped.');
  expect(app.value('label:Message')).toBe('Half a thought');
  await app.setViewport(1100, 760);
  await app.waitFor('text:Swapped.');
  expect(app.value('label:Message')).toBe('Half a thought');
});

test('stops following a chat once another one opens', async () => {
  const running: Chat = {
    ...quietChat(),
    activity: 'working',
    activeRun: { id: 'r2', status: 'running', startedAt: at(6), userTurn: 0 },
  };
  const other: Chat = { id: 'c2', title: 'Compost', updatedAt: at(4) };
  // The stream breaks off each time before the run ends.
  const server = instance([running, other], {
    r2: () => sse([{ seq: 1, event: { type: 'assistant_start' } }]),
  });
  const streamReads = () =>
    app.requests().filter((request) => request.url.includes('/runs/r2/'))
      .length;
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
    clock: {},
  });
  await app.press('text:Seed swap');
  await app.waitUntil(() => streamReads() > 0);
  await app.press('text:Compost');
  await app.clock?.runFor(1_000);
  const reads = streamReads();
  await app.clock?.runFor(30_000);
  expect(streamReads()).toBe(reads);
});

test('follows a run started elsewhere after one that saved no reply', async () => {
  const chat: Chat = {
    ...quietChat(),
    activity: 'working',
    activeRun: { id: 'r2', status: 'running', startedAt: at(6), userTurn: 1 },
    runs: [{ id: 'r2', status: 'running', startedAt: at(6), userTurn: 1 }],
  };
  chat.messages = [
    ...(chat.messages ?? []),
    { role: 'user', content: [{ type: 'text', text: 'Swap again.' }] },
  ];
  const server = instance([chat], {
    r2: () => {
      // It fails before it answers: no reply is saved.
      chat.activeRun = undefined;
      chat.activity = 'failed';
      chat.runs = [
        {
          id: 'r2',
          status: 'failed',
          startedAt: at(6),
          userTurn: 1,
          error: 'The Runner went away.',
        },
      ];
      return sse([
        { seq: 1, event: { type: 'error', message: 'The Runner went away.' } },
      ]);
    },
    r3: () => {
      // It answers and saves its reply as it ends.
      chat.messages = [
        ...(chat.messages ?? []),
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'Second try worked.' }],
        },
      ];
      chat.activeRun = undefined;
      chat.activity = 'idle';
      chat.runs = [
        ...(chat.runs ?? []),
        { id: 'r3', status: 'completed', startedAt: at(8), userTurn: 1 },
      ];
      return sse([
        { seq: 1, event: { type: 'assistant_start' } },
        { seq: 2, event: { type: 'text', delta: 'Second try worked.' } },
        { seq: 3, event: { type: 'done' } },
      ]);
    },
  });
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
    clock: {},
  });
  await app.waitFor('text:Seed swap');
  await app.press('text:Seed swap');
  await app.waitFor('text:The run failed: The Runner went away.');
  // The chat looks for the reply for a while, then stops waiting.
  await app.clock?.runFor(20_000);
  // Another device starts a run.
  chat.activeRun = {
    id: 'r3',
    status: 'running',
    startedAt: at(8),
    userTurn: 1,
  };
  chat.activity = 'working';
  chat.updatedAt = at(8);
  await app.clock?.runFor(10_000);
  await app.waitFor('text:Second try worked.');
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
