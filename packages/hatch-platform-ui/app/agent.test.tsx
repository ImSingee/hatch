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
  providerId?: string;
  modelId?: string;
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
    // The Desk is the first section: these tests open on the Agent.
    params: { route: '/agent' },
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
  expect(unreadCount(app)).toBeGreaterThan(0);
  await app.press('text:Chat 35');
  await app.waitUntil(
    () => JSON.parse(app.storage()[READ_KEY]).seen.c35 === at(35),
  );
  await app.scroll('text:Chat 30', 4000);
  await app.waitFor('text:Chat 1');
  // Counted with every page there: the next one comes when it does.
  await app.waitUntil(() => unreadCount(app) === 34);
  expect(
    app
      .requests()
      .some((request) => (request.body ?? '').includes('"cursor":"30"')),
  ).toBe(true);
});

/** Noon, `days` before today: no change of the clocks moves it to another
 * day. */
const daysAgo = (days: number) => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, 12);
};

test('lists the chats under the day they changed', async () => {
  const days = [0, 0, 1, 3, 400];
  const { network } = instance(
    days.map((ago, index) => ({
      id: `c${index}`,
      title: `Chat ${index}`,
      updatedAt: daysAgo(ago).toISOString(),
    })),
  );
  const app = await open('./main.tsx', {
    platform: 'ios',
    width: 390,
    height: 844,
    network,
    host: host(),
  });
  await app.waitFor('text:Chat 4');
  const name = (date: Date, parts: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-US', parts).format(date);
  const wanted = [
    'Today',
    'Chat 0',
    'Chat 1',
    'Yesterday',
    'Chat 2',
    name(daysAgo(3), { weekday: 'long' }),
    'Chat 3',
    name(daysAgo(400), { month: 'long', day: 'numeric', year: 'numeric' }),
    'Chat 4',
  ];
  // A phone's group labels are small capitals.
  const shown = wanted.map((text) =>
    text.startsWith('Chat') ? text : text.toUpperCase(),
  );
  expect(app.texts().filter((text) => shown.includes(text))).toEqual(shown);
});

test('searches the chats that are not listed yet too', async () => {
  const { network } = instance(manyChats(175));
  let refused = true;
  const post = network?.[`POST ${ORIGIN}/*`] as (
    request: StubRequest,
  ) => StubResponse | Promise<StubResponse>;
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: {
      ...network,
      [`POST ${ORIGIN}/*`]: (request: StubRequest) => {
        const { cursor, limit } = JSON.parse(request.body ?? '{}');
        // The last page.
        return refused && Number(cursor) + Number(limit) >= 175
          ? { status: 503, body: { code: 'unavailable' } }
          : post(request);
      },
    },
    host: linkHost(),
  });
  await app.press('text:Agent');
  await app.waitFor('text:Chat 175');
  await app.press('text:Chat 175');
  await app.waitFor('text:Describe an app to build');
  await app.type('label:Search chats', 'CHAT 7');
  await app.waitFor('text:Chat 70');
  // The last page does not come: what is there shows, and it can be asked
  // for again.
  await app.waitFor('text:Older chats could not be searched');
  expect(app.shows('text:Chat 7')).toBe(false);
  refused = false;
  await app.press('text:Try again');
  await app.waitFor('text:Chat 7');
  expect(app.shows('text:Older chats could not be searched')).toBe(false);
  // The open chat stays, though the search leaves it out.
  expect(app.shows('text:Describe an app to build')).toBe(true);
  // So does the search when a link (the browser's back too) goes to a chat
  // it leaves out, or to the list.
  await app.host.send('hatch.host.link.open', { path: '/agent/c174' });
  await app.waitFor('text:Chat 174');
  await app.host.send('hatch.host.link.open', { path: '/agent' });
  await app.waitUntil(() => !app.shows('text:Chat 174'));
  expect(app.value('label:Search chats')).toBe('CHAT 7');
  await app.type('label:Search chats', '000');
  await app.waitFor('text:No chat by that name');
  await app.clear('label:Search chats');
  await app.waitFor('text:Chat 174');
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
  await app.waitFor('text:Describe an app to build');
  await app.rightClick('label:/^Chat 1,/');
  await app.press('label:Rename');
  await app.waitFor('text:Rename chat');
  await app.clear('label:Title');
  await app.type('label:Title', 'Seed swap');
  await app.press('text:Save');
  await app.waitFor('text:Seed swap');
  expect(chats.find((chat) => chat.id === 'c1')?.title).toBe('Seed swap');
  // The open chat stayed open.
  expect(app.shows('text:Describe an app to build')).toBe(true);
  // The first row menu has finished closing.
  await app.waitUntil(() => !app.shows('text:Rename'));
  await app.rightClick('label:/^Chat 2,/');
  await app.press('label:Delete');
  await app.waitFor('text:Delete “Chat 2”?');
  // The row menu closes as the confirmation opens.
  await app.waitUntil(() => !app.shows('text:Rename'));
  await app.press('text:Delete');
  await app.waitUntil(() => !app.shows('text:Chat 2'));
  expect(chats.map((chat) => chat.id)).toEqual(['c3', 'c1']);
});

test('says so when the instance cannot delete chats yet', async () => {
  const chats = manyChats(2);
  const server = instance(chats);
  const post = server.network?.[`POST ${ORIGIN}/*`] as (
    request: StubRequest,
  ) => StubResponse | Promise<StubResponse>;
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: {
      ...server.network,
      // An instance from before chats could be deleted: the method is
      // unknown, which it answers as not found.
      [`POST ${ORIGIN}/*`]: (request: StubRequest) =>
        request.url.endsWith('/DeleteSession')
          ? {
              status: 404,
              body: { code: 'not_found', message: 'Resource not found.' },
            }
          : post(request),
    },
    host: host(),
  });
  await app.waitFor('text:Chat 2');
  await app.rightClick('label:/^Chat 2,/');
  await app.press('label:Delete');
  await app.waitFor('text:Delete “Chat 2”?');
  await app.waitUntil(() => !app.shows('text:Rename'));
  await app.press('text:Delete');
  await app.waitFor(
    "text:This instance can't delete chats. Update it, then try again.",
  );
  expect(app.shows('text:Chat 2')).toBe(true);
  expect(app.shows('text:Chat deleted')).toBe(false);
});

test('keeps a renamed chat read, unless a reply came in meanwhile', async () => {
  const chats = manyChats(2);
  const { network } = instance(chats);
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network,
    host: host(),
  });
  await app.waitFor('text:Chat 2');
  const rename = async (from: string, to: string) => {
    await app.rightClick(`label:/^${from},/`);
    await app.press('label:Rename');
    await app.waitFor('text:Rename chat');
    await app.clear('label:Title');
    await app.type('label:Title', to);
  };
  await rename('Chat 2', 'Seed swap');
  await app.press('text:Save');
  await app.waitFor('text:Seed swap');
  expect(unreadCount(app)).toBe(0);
  await app.waitUntil(() => !app.shows('text:Rename'));
  await rename('Chat 1', 'Bean rows');
  // Another device's reply lands while the dialog is open.
  const chat = chats.find((entry) => entry.id === 'c1');
  if (chat)
    chat.messages = [
      { role: 'assistant', content: [{ type: 'text', text: 'Rows set.' }] },
    ];
  await app.press('text:Save');
  await app.waitFor('text:Bean rows');
  expect(unreadCount(app)).toBe(1);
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
    // The question shows from the chat at first: a press just as the run's
    // stream brings it again is lost.
    await app.waitFor('text:Let me check.');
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
    expect(app.shows('text:Reconnecting to the agent…')).toBe(false);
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
  // A run's events, not the platform's (`/api/events`).
  const events = () =>
    app
      .requests()
      .filter((request) =>
        /\/api\/agent\/runs\/[^/]+\/events/.test(request.url),
      ).length;
  await openChat(app);
  await app.waitUntil(() => events() === 1);
  chat.activeRun = undefined;
  chat.runs = [];
  chat.activity = 'idle';
  await app.wait(3000);
  expect(events()).toBe(1);
  expect(app.shows('text:Reconnecting to the agent…')).toBe(false);
  // The composer is free again.
  expect(app.shows('label:Send')).toBe(true);
});

test('follows a run again when the instance ends its stream with an error of its own', async () => {
  const chat: Chat = {
    id: 'c1',
    title: 'Seed swap',
    updatedAt: at(5),
    activity: 'working',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Swap seeds.' }] },
    ],
    activeRun: { id: 'r1', status: 'running', startedAt: at(5), userTurn: 0 },
    runs: [{ id: 'r1', status: 'running', startedAt: at(5), userTurn: 0 }],
  };
  let streams = 0;
  const server = instance([chat], {
    r1: () => {
      streams += 1;
      if (streams === 1)
        // The instance lost the run's events for a moment; the run goes on.
        return sse([
          { seq: 1, event: { type: 'assistant_start' } },
          { seq: 2, event: { type: 'text', delta: 'Swapping' } },
          { seq: 3, event: { type: 'error', message: 'Lost the events.' } },
        ]);
      chat.activeRun = undefined;
      chat.activity = 'idle';
      chat.runs = [
        { id: 'r1', status: 'completed', startedAt: at(5), userTurn: 0 },
      ];
      chat.messages = [
        ...(chat.messages ?? []),
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'Swapped all.' }],
        },
      ];
      return sse([
        { seq: 1, event: { type: 'assistant_start' } },
        { seq: 2, event: { type: 'text', delta: 'Swapped all.' } },
        { seq: 3, event: { type: 'done' } },
      ]);
    },
  });
  const post = server.network?.[`POST ${ORIGIN}/*`] as (
    request: StubRequest,
  ) => StubResponse | Promise<StubResponse>;
  let reads = 0;
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: {
      ...server.network,
      [`POST ${ORIGIN}/*`]: (request: StubRequest) => {
        // The read made after the error event fails as well.
        if (request.url.endsWith('/GetSession') && streams === 1) {
          reads += 1;
          if (reads === 1) return { status: 503, body: 'Unavailable' };
        }
        return post(request);
      },
    },
    host: host(),
  });
  await openChat(app);
  await app.waitFor('text:Swapped all.');
  expect(streams).toBe(2);
  expect(reads).toBe(1);
  expect(app.shows('text:Lost the events.')).toBe(false);
  expect(app.shows('label:Send')).toBe(true);
});

/** Opens the chat `Seed swap`, once the list of chats has come. */
async function openChat(app: App) {
  await app.waitFor('text:Seed swap');
  await app.press('text:Seed swap');
}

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

/** Sends the first message of a new chat. */
async function startChat(app: App, message = 'Plan the beds.') {
  await app.press('label:New chat');
  await app.waitFor('text:What do you want to build?');
  await app.type('label:Message', message);
  await app.press('label:Send');
}

const started = (runId = 'r9'): StubResponse => ({
  body: { runId, startedAt: at(9), userTurn: 0 },
});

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
  await openChat(app);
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

test("replies with the chat's own model, and with the default once that is disabled", async () => {
  // The chat runs on another model than the instance's default.
  const chat = { ...quietChat(), providerId: 'p1', modelId: 'm-chat' };
  const starts: Record<string, unknown>[] = [];
  let chatModelOffered = true;
  const server = instance(
    [chat],
    {
      r2: () => sse([{ seq: 1, event: { type: 'done' } }]),
      r3: () => sse([{ seq: 1, event: { type: 'done' } }]),
    },
    (body) => {
      starts.push(body);
      if (body.modelId === 'm-chat' && !chatModelOffered)
        return {
          status: 409,
          headers: { 'hatch-error-code': 'agent.modelUnavailable' },
          body: 'The selected Agent model is unavailable.',
        };
      return {
        body: {
          runId: `r${starts.length + 1}`,
          startedAt: at(6),
          userTurn: 1,
        },
      };
    },
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    host: host(),
    network: server.network,
  });
  await openChat(app);
  await app.waitFor('text:Swapped.');
  await app.type('label:Message', 'Plant these.');
  await app.press('label:Send');
  await app.waitUntil(() => starts.length === 1);
  expect(starts[0]).toMatchObject({ providerId: 'p1', modelId: 'm-chat' });
  await app.waitUntil(() => app.value('label:Message') === '');
  // An administrator disables the chat's model.
  chatModelOffered = false;
  await app.type('label:Message', 'And these.');
  await app.press('label:Send');
  await app.waitUntil(() => starts.length === 2);
  await app.press('label:Send');
  await app.waitUntil(() => starts.length === 3);
  expect(starts[2]).toMatchObject({
    providerId: 'p1',
    modelId: 'm1',
    clientMessageId: starts[1]?.clientMessageId,
  });
  await app.waitUntil(() => app.value('label:Message') === '');
});

test('sends with the default model, under the same id, once the one a draft took is disabled', async () => {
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
  await openChat(app);
  await app.waitFor('text:Swapped.');
  await app.type('label:Message', 'Plant these.');
  await app.press('label:Send');
  // The resend of the lost send names its model, which is gone. The lost
  // send may still be on its way in, so the next one keeps its id.
  await app.waitUntil(() => starts.length === 2);
  await app.press('label:Send');
  await app.waitUntil(() => starts.length === 3);
  const [lost, resent, sent] = starts;
  expect(resent).toEqual(lost);
  expect(lost.modelId).toBe('m1');
  expect(sent.modelId).toBe('m2');
  expect(sent).toEqual({ ...lost, modelId: 'm2' });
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
  await openChat(app);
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

test('a send while a file still loads says so, and goes only when asked again', async () => {
  const note =
    "text:A photo or file is still loading. Send again once it's ready.";
  const server = instance(
    [quietChat()],
    { r2: () => sse([{ seq: 1, event: { type: 'done' } }]) },
    () => ({ body: { runId: 'r2', startedAt: at(6), userTurn: 2 } }),
  );
  let store = () => {};
  const stored = new Promise<void>((resolve) => {
    store = resolve;
  });
  const app = await open('./main.tsx', {
    platform: 'windows',
    width: 1100,
    height: 760,
    network: {
      ...server.network,
      [`PUT ${ORIGIN}/*`]: async () => {
        await stored;
        return { body: { attachment: { id: 'at_1', name: 'beds.txt' } } };
      },
    },
    host: host(),
  });
  app.onPick(() => [
    { name: 'beds.txt', type: 'text/plain', data: new Uint8Array([104, 105]) },
  ]);
  await openChat(app);
  await app.waitFor('text:Swapped.');
  await app.press('label:Attach');
  await app.press('text:Files');
  await app.waitFor('text:beds.txt');
  await app.type('label:Message', 'Plant these.');
  await app.submit('label:Message');
  await app.waitFor(note);
  store();
  await app.waitUntil(() => !app.shows(note));
  await app.wait(50);
  expect(app.value('label:Message')).toBe('Plant these.');
  expect(runStarts(app)).toEqual([]);
  await app.submit('label:Message');
  await app.waitUntil(() => runStarts(app).length === 1);
  expect(runStarts(app)[0].attachmentIds).toEqual(['at_1']);
});

test('ios: a message waits for the photos its picker still scales', async () => {
  const note =
    "text:A photo or file is still loading. Send again once it's ready.";
  const photo = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 3]);
  const server = instance(
    [quietChat()],
    { r2: () => sse([{ seq: 1, event: { type: 'done' } }]) },
    () => ({ body: { runId: 'r2', startedAt: at(6), userTurn: 2 } }),
  );
  const app = await open('./main.tsx', {
    platform: 'ios',
    width: 390,
    height: 844,
    network: server.network,
    host: host(),
  });
  app.onPick(async () => {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    return [{ name: 'leaf.png', type: 'image/png', data: photo }];
  });
  await openChat(app);
  await app.waitFor('text:Swapped.');
  await app.type('label:Message', 'Plant these.');
  await app.press('label:Attach');
  // Steps during a pick each wait for it, and only one gets to answer it.
  const picking = app.press('text:Photos');
  await app.waitUntil(
    () => app.picks().length === 1 && !app.shows('text:Files'),
  );
  const early = app.press('label:Send');
  await app.waitUntil(() => app.shows(note));
  await Promise.allSettled([picking, early]);
  await app.waitUntil(() => app.shows('text:leaf.png') && !app.shows(note));
  expect(runStarts(app)).toEqual([]);
  // Nothing picked: nothing to wait for.
  app.onPick(() => null);
  await app.press('label:Attach');
  await app.press('text:Photos');
  await app.press('label:Send');
  await app.waitUntil(() => runStarts(app).length === 1);
  expect(runStarts(app)[0].images.length).toBe(1);
});

test('says a message is full of photos, not that the photo cannot go', async () => {
  // Three of the largest photos a message takes fill it.
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const largest = new Uint8Array(6_000_000);
  largest.set(signature);
  const server = instance([quietChat()]);
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  let picked = 0;
  const pick = async (data: Uint8Array) => {
    const name = `leaf-${picked++}.png`;
    app.onPick(() => [{ name, type: 'image/png', data }]);
    await app.press('label:Attach');
    await app.press('text:Photos');
    await app.waitFor(`text:${name}`);
  };
  await openChat(app);
  await app.waitFor('text:Swapped.');
  // One after the other: together they take the app long to be given.
  await pick(largest);
  await pick(largest);
  await pick(largest);
  await pick(signature);
  await app.waitFor(
    "text:No room left: this message's photos are too large together",
  );
  expect(app.shows("text:Can't send this photo")).toBe(false);
});

test('opens a chat it created even when the list read after it fails', async () => {
  const chats: Chat[] = [quietChat()];
  const server = instance(chats, {}, () => started());
  const post = server.network?.[`POST ${ORIGIN}/*`] as (
    request: StubRequest,
  ) => StubResponse | Promise<StubResponse>;
  let created = false;
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    host: host(),
    network: {
      ...server.network,
      [`POST ${ORIGIN}/*`]: (request: StubRequest) => {
        if (request.url.endsWith('/CreateSession')) {
          created = true;
          chats.unshift({
            id: 'c2',
            title: '',
            updatedAt: at(9),
            messages: [],
          });
          return { body: { id: 'c2' } };
        }
        if (created && request.url.endsWith('/ListSessions'))
          return { status: 503, body: { code: 'unavailable' } };
        return post(request);
      },
    },
  });
  await app.waitFor('text:Seed swap');
  await startChat(app);
  await app.waitFor('text:Describe an app to build');
  expect(app.shows('text:New chat')).toBe(true);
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
  await openChat(app);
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

// A reverse proxy may refuse a request for a while: the host keeps the
// session, and no new token comes.
test('follows the run again with the token the host kept', async () => {
  const chat: Chat = {
    ...quietChat(),
    activity: 'working',
    activeRun: { id: 'r2', status: 'running', startedAt: at(6), userTurn: 2 },
    runs: [{ id: 'r2', status: 'running', startedAt: at(6), userTurn: 2 }],
  };
  let refusals = 2;
  let asked = 0;
  const server = instance([chat], {
    r2: () => {
      asked += 1;
      if (refusals === 0)
        return sse([
          { seq: 1, event: { type: 'assistant_start' } },
          { seq: 2, event: { type: 'text', delta: 'Back on it.' } },
          { seq: 3, event: { type: 'done' } },
        ]);
      refusals -= 1;
      return { status: 401, body: '<html>Sign in to the proxy</html>' };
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
  await openChat(app);
  await app.waitUntil(() => app.host.posts().length === 1);
  expect(asked).toBe(1);
  // Refused again: the host hears of it again, for its session may have
  // ended meanwhile.
  await app.clock?.runFor(30_000);
  await app.waitUntil(() => app.host.posts().length === 2);
  await app.clock?.runFor(30_000);
  await app.waitFor('text:Back on it.');
});

test('serves only the instance it started with', async () => {
  const OTHER = 'https://other.example.test';
  const server = instance([quietChat()]);
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  await app.waitFor('text:Seed swap');
  // A session for another instance is never used: that instance's screens
  // run in another engine, which the host starts.
  await app.host.send('hatch.host.session.changed', {
    origin: OTHER,
    token: '0th3r',
    user: { id: 'u2', name: 'Blake Example', email: null },
  });
  await app.waitFor(
    'text:Sign in to your Hatch instance in the app to see your chats.',
  );
  await app.wait(100);
  expect(
    app
      .requests()
      .filter(
        (request) =>
          request.url.startsWith(OTHER) ||
          request.headers.authorization === 'Bearer 0th3r',
      ),
  ).toEqual([]);
  // Its own instance again, with a new token: the screens come back.
  await app.host.send('hatch.host.session.changed', {
    origin: ORIGIN,
    token: 'n3w',
    user: USER,
  });
  await app.waitFor('text:Seed swap');
  const last = app.requests().at(-1);
  expect(last?.url.startsWith(ORIGIN)).toBe(true);
  expect(last?.headers.authorization).toBe('Bearer n3w');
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
  await openChat(app);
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

test('opens the list in the browser once the open chat was deleted elsewhere', async () => {
  const chats = manyChats(2);
  const { network } = instance(chats);
  const { handlers, params } = host();
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network,
    host: {
      params,
      handlers: {
        ...handlers,
        'hatch.host.hello': {
          ...handlers['hatch.host.hello'],
          capabilities: ['url.open', 'commands'],
        },
        'hatch.host.url.open': { opened: true },
      },
    },
    clock: {},
  });
  const browser = async () => {
    await app.host.send('hatch.host.command', { command: 'openInBrowser' });
    return app.host
      .calls()
      .filter((call) => call.name === 'hatch.host.url.open')
      .map((call) => (call.data as { url: string }).url.slice(ORIGIN.length));
  };
  await app.waitFor('text:Chat 2');
  await app.press('text:Chat 2');
  await app.waitFor('text:Describe an app to build');
  expect(await browser()).toEqual(['/agent/c2']);
  chats.shift();
  await app.clock?.runFor(10_000);
  await app.waitUntil(() => !app.shows('text:Chat 2'));
  expect(await browser()).toEqual(['/agent/c2', '/agent']);
});

test('keeps a reply unread while the Apps section shows', async () => {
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
  await openChat(app);
  await app.waitFor('text:Swapped.');
  const seen = () => JSON.parse(app.storage()[READ_KEY]).seen[chat.id];
  expect(seen()).toBe(at(5));
  await app.press('label:Apps');
  const lists = () =>
    app.requests().filter((request) => request.url.endsWith('/ListSessions'))
      .length;
  const before = lists();
  chat.updatedAt = at(9);
  // The hidden Agent still reads the chats every ten seconds.
  await app.clock?.runFor(10_000);
  await app.waitUntil(() => lists() > before);
  await app.wait(100);
  expect(seen()).toBe(at(5));
  // Back to the Agent, the open chat shows what it has: it is read.
  await app.press('label:Agent');
  await app.waitUntil(() => seen() === at(9));
});

test('keeps a reply unread while the list of a narrow window covers its chat', async () => {
  const chat = quietChat();
  const app = await open('./main.tsx', {
    platform: 'web',
    width: 700,
    height: 760,
    network: instance([chat]).network,
    host: host(),
    clock: {},
  });
  await app.press('label:Open chats');
  await app.press('text:Seed swap');
  await app.waitFor('text:Swapped.');
  const seen = () => JSON.parse(app.storage()[READ_KEY]).seen[chat.id];
  await app.waitUntil(() => seen() === at(5));
  await app.press('label:Open chats');
  const before = listReads(app);
  chat.updatedAt = at(9);
  await app.clock?.runFor(10_000);
  await app.waitUntil(() => listReads(app) > before);
  await app.wait(100);
  expect(seen()).toBe(at(5));
  await app.press('label:Open chats');
  await app.waitUntil(() => seen() === at(9));
});

test('keeps a reply unread under an App that fills the screen', async () => {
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
  const seen = () => JSON.parse(app.storage()[READ_KEY]).seen[chat.id];
  expect(seen()).toBe(at(5));
  await app.host.send('hatch.host.covered', { covered: true });
  const lists = () =>
    app.requests().filter((request) => request.url.endsWith('/ListSessions'))
      .length;
  const before = lists();
  chat.updatedAt = at(9);
  await app.clock?.runFor(10_000);
  await app.waitUntil(() => lists() > before);
  await app.wait(100);
  expect(seen()).toBe(at(5));
  // The App leaves: the open chat shows what it has.
  await app.host.send('hatch.host.covered', { covered: false });
  await app.waitUntil(() => seen() === at(9));
});

test('reads a change another device made again after the read failed', async () => {
  const chat = quietChat();
  const server = instance([chat]);
  const post = server.network?.[`POST ${ORIGIN}/*`] as (
    request: StubRequest,
  ) => StubResponse | Promise<StubResponse>;
  let failReads = 0;
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: {
      ...server.network,
      [`POST ${ORIGIN}/*`]: (request: StubRequest) => {
        if (request.url.endsWith('/GetSession') && failReads > 0) {
          failReads -= 1;
          return { status: 503, body: 'Unavailable' };
        }
        return post(request);
      },
    },
    host: host(),
    clock: {},
  });
  await openChat(app);
  await app.waitFor('text:Swapped.');
  chat.messages = [
    ...(chat.messages ?? []),
    { role: 'user', content: [{ type: 'text', text: 'Any sprouts?' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Three so far.' }] },
  ];
  chat.updatedAt = at(9);
  // The read the list's change starts fails, and so does the first retry.
  failReads = 2;
  await app.clock?.runFor(10_000);
  expect(app.shows('text:Three so far.')).toBe(false);
  // The list sees no further change; the chat reads itself again.
  await app.clock?.runFor(10_000);
  await app.waitFor('text:Three so far.');
  expect(failReads).toBe(0);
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
  await openChat(app);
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

test("puts the chats and the open one on either side of a phone's fold", async () => {
  const { network } = instance(manyChats(3));
  const foldable = host();
  foldable.handlers['hatch.host.hello'].capabilities.push('window');
  const app = await open('./main.tsx', {
    platform: 'ios',
    width: 951,
    height: 669,
    safeArea: { right: 84, bottom: 34 },
    network,
    host: foldable,
  });
  await app.waitFor('label:Agent');
  await app.host.send('hatch.host.window.changed', {
    folds: [
      {
        orientation: 'vertical',
        bounds: { x: 455.5, y: 0, width: 40, height: 669 },
        state: 'flat',
        occludes: false,
      },
    ],
  });
  await app.press('label:Agent');
  await app.waitFor('text:Chat 3');
  await app.press('text:Chat 3');
  await app.waitFor('label:Message');
  const list = app.layout('text:Chat 2')!;
  expect(list.x + list.width).toBeLessThanOrEqual(455.5);
  const field = app.layout('label:Message')!;
  expect(field.x).toBeGreaterThanOrEqual(495.5);
  expect(field.x + field.width).toBeLessThanOrEqual(951 - 84);
  // Beside its list nothing covers the tabs, and there is nothing to go
  // back to.
  expect(app.shows('label:Me')).toBe(true);
  expect(app.shows('label:Back')).toBe(false);
});

test('keeps a reader in the middle of a chat as the display folds and unfolds', async () => {
  const chat: Chat = {
    id: 'c1',
    title: 'Beds',
    updatedAt: at(5),
    messages: Array.from({ length: 60 }, (_, index) => ({
      role: 'user',
      content: [{ type: 'text', text: `Note ${index}` }],
    })),
  };
  const { network } = instance([chat]);
  const app = await open('./main.tsx', {
    platform: 'ios',
    width: 951,
    height: 669,
    safeArea: { right: 84, bottom: 34 },
    network,
    host: host(),
  });
  await app.waitFor('text:Beds');
  await app.press('text:Beds');
  await app.waitFor('text:Note 59');
  await app.scroll('text:Note 59', -1200);
  await app.waitUntil(() => !app.shows('text:Note 59'));
  const notes = () => app.texts().filter((text) => /^Note \d+$/.test(text));
  const shown = notes()[2];
  const y = app.layout(`text:${shown}`)!.y;
  await app.setViewport(466, 678);
  await app.waitFor('label:Back');
  await app.waitUntil(() => app.shows(`text:${shown}`));
  expect(app.shows('text:Note 59')).toBe(false);
  expect(Math.abs(app.layout(`text:${shown}`)!.y - y)).toBeLessThan(8);
  await app.setViewport(951, 669);
  await app.waitUntil(() => !app.shows('label:Back'));
  await app.waitUntil(() => app.shows(`text:${shown}`));
  expect(app.shows('text:Note 59')).toBe(false);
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
  await openChat(app);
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
  await openChat(app);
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
  await openChat(app);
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

test('drops a stopped reply once the instance saves it', async () => {
  const chat: Chat = {
    id: 'c1',
    title: 'Seed swap',
    updatedAt: at(5),
    activity: 'working',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Swap seeds.' }] },
    ],
    activeRun: { id: 'r1', status: 'running', startedAt: at(5), userTurn: 0 },
    runs: [{ id: 'r1', status: 'running', startedAt: at(5), userTurn: 0 }],
  };
  const server = instance([chat], {
    r1: () => {
      // Stopped before its partial reply was saved.
      chat.activeRun = undefined;
      chat.activity = 'idle';
      chat.runs = [
        { id: 'r1', status: 'cancelled', startedAt: at(5), userTurn: 0 },
      ];
      return sse([
        { seq: 1, event: { type: 'assistant_start' } },
        { seq: 2, event: { type: 'text', delta: 'Half an answer' } },
        { seq: 3, event: { type: 'cancelled' } },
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
  await openChat(app);
  await app.waitFor('text:Half an answer');
  await app.clock?.runFor(20_000);
  // The Runner saves the partial reply later (told apart from the live
  // one here by its text).
  chat.messages = [
    ...(chat.messages ?? []),
    {
      role: 'assistant',
      content: [{ type: 'text', text: 'Half an answer, as saved' }],
    },
  ];
  chat.updatedAt = at(9);
  await app.clock?.runFor(10_000);
  await app.waitFor('text:Half an answer, as saved');
  expect(app.texts()).not.toContain('Half an answer');
});

test('lets a message be sent after a run that vanished while the chat could not be read', async () => {
  const chat: Chat = {
    id: 'c1',
    title: 'Seed swap',
    updatedAt: at(5),
    activity: 'working',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Swap seeds.' }] },
    ],
    activeRun: { id: 'r1', status: 'running', startedAt: at(5), userTurn: 0 },
    runs: [{ id: 'r1', status: 'running', startedAt: at(5), userTurn: 0 }],
  };
  let failing = false;
  const server = instance([chat], {
    r1: () => {
      // The run is gone before its stream connects, and the chat cannot be
      // read for a while.
      chat.activeRun = undefined;
      chat.activity = 'failed';
      chat.runs = [
        {
          id: 'r1',
          status: 'interrupted',
          startedAt: at(5),
          userTurn: 0,
          error: 'The Runner went away.',
        },
      ];
      failing = true;
      return { status: 404, body: { code: 'not_found' } };
    },
  });
  const post = server.network?.[`POST ${ORIGIN}/*`] as (
    request: StubRequest,
  ) => StubResponse | Promise<StubResponse>;
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    host: host(),
    clock: {},
    network: {
      ...server.network,
      [`POST ${ORIGIN}/*`]: (request: StubRequest) =>
        failing && request.url.endsWith('/GetSession')
          ? { status: 503, body: { code: 'unavailable' } }
          : post(request),
    },
  });
  await openChat(app);
  await app.waitFor('text:Swap seeds.');
  await app.clock?.runFor(20_000);
  expect(app.shows('label:Stop')).toBe(true);
  failing = false;
  chat.updatedAt = at(9);
  await app.clock?.runFor(10_000);
  await app.waitUntil(() => !app.shows('label:Stop'));
  expect(app.shows('label:Send')).toBe(true);
});

test('opens only links a chat may open, and says so when none opened', async () => {
  const chat: Chat = {
    ...quietChat(),
    messages: [
      {
        role: 'user',
        content: [{ type: 'text', text: 'Where is the guide?' }],
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: 'See [the planting guide](https://example.test/guide), or [sign in here](/api/auth/handoffs/h1).',
          },
        ],
      },
    ],
  };
  const server = instance([chat]);
  const hosting = host();
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: {
      ...hosting,
      handlers: {
        ...hosting.handlers,
        'hatch.host.url.open': { opened: false },
      },
    },
  });
  await openChat(app);
  await app.waitFor('text:the planting guide');
  await app.press('text:the planting guide');
  await app.waitFor('text:No app on this device could open the link.');
  // A link to the instance's sign-in handoff never reaches the host.
  await app.press('text:sign in here');
  await app.waitFor("text:This link can't be opened from a chat.");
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

/**
 * A stand-in instance for one chat that also answers the tray, the
 * environment and the retry routes. `routes` answers the rest of them by
 * method and path (after the origin); every request is kept.
 */
function chatServer(
  chat: Chat & { pending?: unknown; retry?: unknown; serverTime?: string },
  streams: Parameters<typeof instance>[1],
  routes: Record<
    string,
    (body: Record<string, unknown>) => StubResponse | Promise<StubResponse>
  >,
  catalog: unknown = {
    providers: [{ id: 'p1', models: [{ modelId: 'm1' }] }],
    defaultModel: { providerId: 'p1', modelId: 'm1' },
  },
) {
  const server = instance([chat], streams, (body) =>
    routes['POST /api/agent/runs']
      ? (routes['POST /api/agent/runs'](body) as StubResponse)
      : { status: 501, body: { code: 'unimplemented' } },
  );
  const post = server.network?.[`POST ${ORIGIN}/*`] as (
    request: StubRequest,
  ) => StubResponse | Promise<StubResponse>;
  const route = (request: StubRequest) => {
    const path = request.url.slice(ORIGIN.length);
    if (path.endsWith('/GetModelCatalog')) return { body: catalog };
    const answer = routes[`${request.method} ${path}`];
    if (answer && path !== '/api/agent/runs')
      return answer(JSON.parse(request.body || '{}'));
    return request.method === 'POST'
      ? post(request)
      : { status: 404, body: { code: 'not_found' } };
  };
  return {
    ...server,
    network: {
      ...server.network,
      [`POST ${ORIGIN}/*`]: route,
      [`PATCH ${ORIGIN}/*`]: route,
      [`DELETE ${ORIGIN}/*`]: route,
    },
  };
}

const requestsTo = (app: App, method: string, path: string) =>
  app
    .requests()
    .filter(
      (request) =>
        request.method === method && request.url === `${ORIGIN}${path}`,
    )
    .map((request) => JSON.parse(request.body || '{}'));

/** A message waiting in the tray, as the instance lists it. */
function waiting(id: string, text: string, mode = 'queue', status?: string) {
  return {
    id,
    mode,
    ...(status ? { status } : {}),
    content: [{ type: 'text', text }],
    text,
    providerId: 'p1',
    modelId: 'm1',
    createdAt: at(6),
    updatedAt: at(6),
  };
}

test('queues a message while the Agent works, and edits, steers and sends it now from the tray', async () => {
  const user = {
    role: 'user',
    content: [{ type: 'text', text: 'Swap seeds.' }],
  };
  const tray: { paused?: boolean; messages: ReturnType<typeof waiting>[] } = {
    messages: [],
  };
  const chat: Chat & { pending: typeof tray } = {
    id: 'c1',
    title: 'Seed swap',
    updatedAt: at(5),
    activity: 'working',
    providerId: 'p1',
    modelId: 'm1',
    messages: [user],
    activeRun: { id: 'r1', status: 'running', startedAt: at(5), userTurn: 0 },
    runs: [{ id: 'r1', status: 'running', startedAt: at(5), userTurn: 0 }],
    pending: tray,
  };
  const answer = () => ({ body: { pending: tray, startedRunId: null } });
  let stopped = false;
  const server = chatServer(
    chat,
    {
      // The first reply works on until the queued message stops it. A
      // stream held open would keep the app from settling between steps,
      // so each reconnect answers at once with nothing new.
      r1: (after) =>
        after < 2
          ? sse([
              { seq: 1, event: { type: 'assistant_start' } },
              { seq: 2, event: { type: 'text', delta: 'Sorting seeds.' } },
            ])
          : sse(stopped ? [{ seq: 3, event: { type: 'cancelled' } }] : []),
      r2: () => {
        // The run saves the sent message and its reply as it ends.
        chat.messages = [
          user,
          {
            role: 'user',
            content: [{ type: 'text', text: 'Then water the bean rows.' }],
          },
          {
            role: 'assistant',
            content: [{ type: 'text', text: 'Watering the rows.' }],
          },
        ];
        chat.activeRun = undefined;
        chat.activity = 'idle';
        chat.runs = [
          { id: 'r1', status: 'cancelled', startedAt: at(5), userTurn: 0 },
          { id: 'r2', status: 'completed', startedAt: at(7), userTurn: 1 },
        ];
        return sse([
          { seq: 1, event: { type: 'assistant_start' } },
          { seq: 2, event: { type: 'text', delta: 'Watering the rows.' } },
          { seq: 3, event: { type: 'done' } },
        ]);
      },
    },
    {
      'POST /api/agent/sessions/c1/pending': (body) => {
        const text = (body.content as { text: string }[])[0].text;
        tray.messages.push(waiting('p1', text));
        return answer();
      },
      'PATCH /api/agent/sessions/c1/pending/p1': (body) => {
        const message = tray.messages[0];
        if (body.mode) message.mode = String(body.mode);
        if (body.content) {
          message.text = (body.content as { text: string }[])[0].text;
          message.content = body.content as typeof message.content;
        }
        return answer();
      },
      'POST /api/agent/sessions/c1/pending/p1/send-now': () => {
        // The reply stops and the message starts its own run.
        stopped = true;
        tray.messages = [];
        chat.pending = tray;
        chat.activeRun = {
          id: 'r2',
          status: 'running',
          startedAt: at(7),
          userTurn: 1,
        };
        return { body: { pending: tray, startedRunId: 'r2' } };
      },
    },
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  await openChat(app);
  // The reply is still being written, so its text ends in the cursor.
  await app.waitUntil(() =>
    app.texts().some((text) => text.startsWith('Sorting seeds.')),
  );
  await app.type('label:Message', 'Then water them.');
  await app.press('label:Send');
  await app.waitFor('text:Then water them.');
  expect(app.shows('text:Queued')).toBe(true);
  await app.waitUntil(() => app.value('label:Message') === '');
  const [queued] = requestsTo(app, 'POST', '/api/agent/sessions/c1/pending');
  // The chat's own model, under an id the instance takes once; the user's
  // mode applies.
  expect(queued).toMatchObject({
    providerId: 'p1',
    modelId: 'm1',
    content: [{ type: 'text', text: 'Then water them.' }],
  });
  expect(typeof queued.clientMessageId).toBe('string');
  expect(queued.mode).toBeUndefined();
  expect(runStarts(app)).toEqual([]);

  await app.press('label:Message actions');
  await app.press('text:Edit message');
  await app.clear('label:Message text');
  await app.type('label:Message text', 'Then water the bean rows.');
  await app.press('text:Save');
  await app.waitFor('text:Then water the bean rows.');
  expect(requestsTo(app, 'PATCH', '/api/agent/sessions/c1/pending/p1')).toEqual(
    [{ content: [{ type: 'text', text: 'Then water the bean rows.' }] }],
  );

  await app.waitUntil(() => !app.shows('text:Edit message'));
  await app.press('label:Message actions');
  await app.press('text:Steer the current reply');
  await app.waitFor('text:Steer');
  expect(
    requestsTo(app, 'PATCH', '/api/agent/sessions/c1/pending/p1')[1],
  ).toEqual({ mode: 'steer' });

  await app.waitUntil(() => !app.shows('text:Steer the current reply'));
  await app.press('label:Message actions');
  await app.press('text:Stop the reply and send now');
  await app.waitFor('text:Watering the rows.');
  // The message left the tray and is the chat's next turn.
  expect(app.shows('text:Queued')).toBe(false);
  expect(app.shows('text:Steer')).toBe(false);
  expect(app.shows('text:Then water the bean rows.')).toBe(true);
});

test('says a send failed above the composer, clear of Send and the message', async () => {
  const server = chatServer(
    quietChat(),
    {},
    {
      // Another device started a run meanwhile.
      'POST /api/agent/runs': () => ({
        status: 409,
        body: { code: 'conflict' },
      }),
    },
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  await openChat(app);
  await app.type('label:Message', 'Plant these.');
  await app.press('label:Send');
  const problem = 'The chat changed meanwhile. Check it and try again.';
  await app.waitFor(`text:${problem}`);
  const said = app.layout(`text:${problem}`);
  const below = [app.layout('label:Send'), app.layout('label:Message')];
  for (const box of below) expect(said!.y + said!.height <= box!.y).toBe(true);
  // Inset as the thread's messages are, not against the pane's edge.
  expect(said!.x).toBe(app.layout('text:Swapped.')!.x);
  // Dismissed, it goes.
  await app.press('label:Dismiss the message');
  expect(app.shows(`text:${problem}`)).toBe(false);
});

test('shows a steered message the instance returned after its run failed', async () => {
  const user = {
    role: 'user',
    content: [{ type: 'text', text: 'Swap seeds.' }],
  };
  const tray: { paused?: boolean; messages: ReturnType<typeof waiting>[] } = {
    messages: [waiting('p1', 'Water the rows.', 'steer', 'claimed')],
  };
  const chat: Chat & { pending: typeof tray } = {
    id: 'c1',
    title: 'Seed swap',
    updatedAt: at(5),
    activity: 'working',
    messages: [user],
    activeRun: { id: 'r1', status: 'running', startedAt: at(5), userTurn: 0 },
    runs: [{ id: 'r1', status: 'running', startedAt: at(5), userTurn: 0 }],
    pending: tray,
  };
  const server = chatServer(
    chat,
    {
      // The reply takes the message in, then the Runner goes away before
      // it saved anything: the instance returns the message to the tray.
      r1: (after) => {
        if (after >= 3) return sse([]);
        chat.activeRun = undefined;
        chat.activity = 'failed';
        chat.runs = [
          {
            id: 'r1',
            status: 'failed',
            startedAt: at(5),
            userTurn: 0,
            error: 'The Runner went away.',
          },
        ];
        tray.paused = true;
        tray.messages = [waiting('p1', 'Water the rows.', 'steer')];
        return sse([
          { seq: 1, event: { type: 'assistant_start' } },
          {
            seq: 2,
            event: {
              type: 'user_message',
              pendingId: 'p1',
              text: 'Water the rows.',
              images: [],
            },
          },
          {
            seq: 3,
            event: { type: 'error', message: 'The Runner went away.' },
          },
        ]);
      },
    },
    {},
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  await openChat(app);
  await app.waitFor('text:The run failed: The Runner went away.');
  await app.waitFor('text:Resume');
  expect(app.shows('label:Message actions')).toBe(true);
  expect(app.shows('text:Steer')).toBe(true);
  // Back in the tray only: the ended run's reply no longer shows it.
  expect(app.texts().filter((text) => text === 'Water the rows.')).toEqual([
    'Water the rows.',
  ]);
});

test('resumes a paused tray and follows the run that delivers it, cancelling one message first', async () => {
  const tray = {
    paused: true,
    messages: [
      waiting('p1', 'Water the rows.'),
      waiting('p2', 'Label the jars.'),
    ],
  };
  const chat: Chat & { pending: unknown } = {
    ...quietChat(),
    pending: tray,
  };
  const server = chatServer(
    chat,
    {
      // The delivering run takes the message in and works on.
      r2: (after) =>
        after < 3
          ? sse([
              { seq: 1, event: { type: 'assistant_start' } },
              {
                seq: 2,
                event: {
                  type: 'user_message',
                  pendingId: 'p1',
                  text: 'Water the rows.',
                  images: [],
                },
              },
              { seq: 3, event: { type: 'text', delta: 'Rows watered.' } },
            ])
          : // Still working: each reconnect answers at once.
            sse([]),
    },
    {
      'DELETE /api/agent/sessions/c1/pending/p2': () => {
        tray.messages = tray.messages.filter((message) => message.id !== 'p2');
        return { body: { pending: tray, startedRunId: null } };
      },
      'POST /api/agent/sessions/c1/pending/resume': () => {
        // The instance starts the delivering run; it still lists the
        // message it hands over until the run took it in.
        tray.paused = false;
        tray.messages = [waiting('p1', 'Water the rows.', 'queue', 'claimed')];
        chat.activeRun = {
          id: 'r2',
          status: 'running',
          startedAt: at(7),
          userTurn: 1,
        };
        return { body: { pending: tray, startedRunId: 'r2' } };
      },
    },
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  await openChat(app);
  await app.waitFor('text:Label the jars.');
  expect(
    app.shows(
      'text:Paused after the last reply stopped. These messages wait until you resume.',
    ),
  ).toBe(true);
  // The second row's menu.
  await app.press('label:Message actions >> nth=1');
  await app.press('text:Cancel message');
  await app.waitUntil(() => !app.shows('text:Label the jars.'));
  await app.waitUntil(() => !app.shows('text:Cancel message'));
  await app.press('text:Resume');
  // The reply is still being written, so its text ends in the cursor.
  await app.waitUntil(() =>
    app.texts().some((text) => text.startsWith('Rows watered.')),
  );
  // The message the reply took in shows in the reply, no longer waiting.
  expect(app.texts().filter((text) => text === 'Water the rows.')).toHaveLength(
    1,
  );
  expect(app.shows('text:Sending…')).toBe(false);
});

const ENV_REQUEST = {
  requestId: 'e1',
  reason: 'Deploying needs the seed vendor key.',
  variables: [
    { key: 'SEED_API_KEY', description: 'From the vendor', secret: true },
    { key: 'SEED_REGION', description: '' },
  ],
};

/** A run that asks for environment values and waits for them. */
function envChat(): Chat {
  return {
    id: 'c1',
    title: 'Seed swap',
    updatedAt: at(5),
    activity: 'needs_input',
    providerId: 'p1',
    modelId: 'm1',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Deploy it.' }] },
    ],
    activeRun: {
      id: 'r1',
      status: 'blocked',
      startedAt: at(5),
      userTurn: 0,
      pendingEnvRequest: ENV_REQUEST,
    },
    runs: [{ id: 'r1', status: 'blocked', startedAt: at(5), userTurn: 0 }],
  };
}

const ENV_ASKED = [
  { seq: 1, event: { type: 'assistant_start' } },
  {
    seq: 2,
    event: { type: 'tool_start', id: 't1', name: 'request_env', args: {} },
  },
  // The event stream writes every field, Connect JSON leaves out `false`.
  {
    seq: 3,
    event: {
      type: 'env_request',
      ...ENV_REQUEST,
      variables: ENV_REQUEST.variables.map((variable) => ({
        secret: false,
        ...variable,
      })),
    },
  },
];

test('gives the Agent the environment values it asks for, and keeps them nowhere', async () => {
  // Invented values: never a real secret.
  const KEY = 'sk-test-0000-invented';
  const REGION = 'eu-test-1';
  let stored = false;
  const chat = envChat();
  const server = chatServer(
    chat,
    {
      // The run waits for the values; each reconnect answers at once with
      // what happened since (a stream held open would keep the app from
      // settling between steps).
      r1: (after) =>
        after < 3
          ? sse(ENV_ASKED.filter((packet) => packet.seq > after))
          : sse(
              stored
                ? [
                    {
                      seq: 4,
                      event: {
                        type: 'env_stored',
                        requestId: 'e1',
                        variables: [
                          { key: 'SEED_API_KEY', secret: true },
                          { key: 'SEED_REGION', secret: true },
                        ],
                      },
                    },
                    {
                      seq: 5,
                      event: { type: 'text', delta: 'Deploying now.' },
                    },
                  ].filter((packet) => packet.seq > after)
                : [],
            ),
    },
    {
      'POST /api/agent/runs/r1/env': () => {
        stored = true;
        return { body: { ok: true } };
      },
    },
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  await openChat(app);
  await app.waitFor('text:Deploying needs the seed vendor key.');
  await app.type('label:SEED_API_KEY', KEY.slice(0, -1));
  await app.press('label:Show SEED_API_KEY');
  await app.waitFor('label:Hide SEED_API_KEY');
  // The field has the keyboard again, where the user was typing.
  await app.keyboard.press(KEY.slice(-1));
  await app.press('label:Hide SEED_API_KEY');
  await app.type('label:SEED_REGION', REGION);
  // The Agent asked for the region in plain text: it would be shared.
  await app.waitFor(
    'text:2 variables will be saved. 1 value will be shared with the AI in plaintext and retained in the chat history.',
  );
  await app.press('label:Keep SEED_REGION private');
  await app.press('text:Save values');
  // The reply is still being written, so its text ends in the cursor.
  await app.waitUntil(() =>
    app.texts().some((text) => text.startsWith('Deploying now.')),
  );
  await app.waitUntil(() => !app.shows('label:SEED_API_KEY'));
  expect(requestsTo(app, 'POST', '/api/agent/runs/r1/env')).toEqual([
    {
      requestId: 'e1',
      entries: [
        { key: 'SEED_API_KEY', value: KEY, secret: true },
        { key: 'SEED_REGION', value: REGION, secret: true },
      ],
    },
  ]);
  // The values went to that route alone, and nothing kept them.
  const carried = app
    .requests()
    .filter(
      (request) =>
        (request.body ?? '').includes(KEY) || request.url.includes(KEY),
    );
  expect(carried.map((request) => request.url)).toEqual([
    `${ORIGIN}/api/agent/runs/r1/env`,
  ]);
  expect(JSON.stringify(app.storage())).not.toContain(KEY);
  expect(JSON.stringify(app.storage())).not.toContain(REGION);
  expect(app.texts().some((text) => text.includes(KEY))).toBe(false);
});

test('declines an environment request by stopping the reply', async () => {
  let cancelled = false;
  const chat = envChat();
  const server = chatServer(
    chat,
    {
      r1: (after) =>
        after < 3
          ? sse(ENV_ASKED.filter((packet) => packet.seq > after))
          : sse(cancelled ? [{ seq: 4, event: { type: 'cancelled' } }] : []),
    },
    {
      'POST /api/agent/runs/r1/cancel': () => {
        cancelled = true;
        return { body: { ok: true } };
      },
    },
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  await openChat(app);
  await app.waitFor('text:Deploying needs the seed vendor key.');
  await app.type('label:SEED_API_KEY', 'typed-then-declined');
  await app.press('text:Decline');
  await app.waitFor('text:Decline and stop the reply?');
  await app.press('text:Decline and stop');
  await app.waitUntil(
    () => requestsTo(app, 'POST', '/api/agent/runs/r1/cancel').length === 1,
  );
  expect(requestsTo(app, 'POST', '/api/agent/runs/r1/env')).toEqual([]);
  expect(
    app
      .requests()
      .some((request) => (request.body ?? '').includes('typed-then-declined')),
  ).toBe(false);
});

test('retries a failed turn with the model the next message uses, after stopping the automatic retry', async () => {
  const user = {
    role: 'user',
    content: [{ type: 'text', text: 'Swap seeds.' }],
  };
  const now = Date.now();
  const chat: Chat & { retry?: unknown; serverTime?: string } = {
    id: 'c1',
    title: 'Seed swap',
    updatedAt: at(5),
    activity: 'failed',
    providerId: 'p1',
    modelId: 'm1',
    messages: [user],
    runs: [
      {
        id: 'r1',
        status: 'failed',
        startedAt: at(5),
        userTurn: 0,
        error: 'The provider is overloaded.',
      },
    ],
    // Connect JSON leaves out the first turn's 0.
    retry: {
      runId: 'r1',
      attempt: 1,
      maxAttempts: 3,
      nextRetryAt: new Date(now + 90_000).toISOString(),
    },
    serverTime: new Date(now).toISOString(),
  };
  const server = chatServer(
    chat,
    {
      r2: () =>
        sse([
          { seq: 1, event: { type: 'assistant_start' } },
          { seq: 2, event: { type: 'text', delta: 'Seeds swapped.' } },
          { seq: 3, event: { type: 'done' } },
        ]),
    },
    {
      'DELETE /api/agent/sessions/c1/auto-retry': () => {
        chat.retry = { runId: 'r1', attempt: 1, maxAttempts: 3 };
        return { body: { ok: true } };
      },
      'POST /api/agent/runs': () => {
        chat.retry = undefined;
        chat.activeRun = {
          id: 'r2',
          status: 'running',
          startedAt: at(6),
          userTurn: 0,
        };
        chat.runs = [
          ...(chat.runs ?? []),
          { id: 'r2', status: 'running', startedAt: at(6), userTurn: 0 },
        ];
        return { body: { runId: 'r2', startedAt: at(6), userTurn: 0 } };
      },
    },
    {
      providers: [
        {
          id: 'p1',
          name: 'Open Lab',
          models: [
            { modelId: 'm1', name: 'Sprout' },
            { modelId: 'm2', name: 'Bloom' },
          ],
        },
      ],
      defaultModel: { providerId: 'p1', modelId: 'm1' },
    },
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  await openChat(app);
  await app.waitFor('text:The run failed: The provider is overloaded.');
  await app.waitUntil(() =>
    app
      .texts()
      .some((text) =>
        /^Retrying automatically in 1:(2|3)\d · attempt 1 of 3$/.test(text),
      ),
  );
  await app.press('text:Stop retrying');
  await app.waitFor('text:Automatic retry stopped.');
  expect(app.shows('text:Retry now')).toBe(false);
  // The retry replays the turn with the model picked for the next message.
  await app.press('label:Sprout');
  await app.press('text:Open Lab · Bloom');
  await app.waitFor('label:Bloom');
  await app.press('text:Retry');
  await app.waitFor('text:Seeds swapped.');
  expect(runStarts(app)).toEqual([
    {
      sessionId: 'c1',
      retry: true,
      expectedSessionUpdatedAt: at(5),
      providerId: 'p1',
      modelId: 'm2',
    },
  ]);
  await app.waitUntil(
    () => !app.shows('text:The run failed: The provider is overloaded.'),
  );
});

test('replies with a model picked for the chat, and starts new chats with it on this device', async () => {
  const MODEL_KEY = `hatch.platform-ui.model:${ORIGIN}:${USER.id}`;
  const chat = { ...quietChat(), providerId: 'p1', modelId: 'm1' };
  const created: Record<string, unknown>[] = [];
  const server = chatServer(
    chat,
    { r2: () => sse([{ seq: 1, event: { type: 'done' } }]) },
    {
      'POST /api/agent/runs': () => ({
        body: { runId: 'r2', startedAt: at(6), userTurn: 1 },
      }),
    },
    {
      providers: [
        {
          id: 'p1',
          name: 'Open Lab',
          models: [{ modelId: 'm1', name: 'Sprout' }],
        },
        {
          id: 'p2',
          name: 'Field',
          models: [{ modelId: 'f1', name: 'Furrow' }],
        },
      ],
      defaultModel: { providerId: 'p1', modelId: 'm1' },
    },
  );
  const route = server.network[`POST ${ORIGIN}/*`];
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    host: host(),
    network: {
      ...server.network,
      [`POST ${ORIGIN}/*`]: (request: StubRequest) => {
        if (!request.url.endsWith('/CreateSession')) return route(request);
        created.push(JSON.parse(request.body ?? '{}'));
        return { body: { id: 'c9' } };
      },
    },
  });
  await openChat(app);
  await app.waitFor('text:Swapped.');
  // The chat's own model shows until another is picked.
  await app.press('label:Sprout');
  await app.press('text:Field · Furrow');
  await app.waitFor('label:Furrow');
  await app.type('label:Message', 'Plant these.');
  await app.press('label:Send');
  await app.waitUntil(() => runStarts(app).length === 1);
  expect(runStarts(app)[0]).toMatchObject({ providerId: 'p2', modelId: 'f1' });
  expect(JSON.parse(app.storage()[MODEL_KEY])).toEqual({
    providerId: 'p2',
    modelId: 'f1',
  });
  await startChat(app);
  await app.waitUntil(() => created.length === 1);
  expect(created[0]).toEqual({ providerId: 'p2', modelId: 'f1' });
});

test('fits an environment request on a phone', async () => {
  const chat = envChat();
  const server = chatServer(
    chat,
    {
      r1: (after) =>
        sse(after < 3 ? ENV_ASKED.filter((packet) => packet.seq > after) : []),
    },
    {},
  );
  const app = await open('./main.tsx', {
    platform: 'ios',
    width: 390,
    height: 844,
    network: server.network,
    host: host(),
  });
  await app.press('text:Agent');
  await openChat(app);
  await app.waitFor('text:Deploying needs the seed vendor key.');
  // The summary says what is saved and shared; the buttons stay inside
  // the card.
  for (const selector of [
    'text:Save values',
    'text:Decline',
    'label:SEED_API_KEY',
    'label:Keep SEED_API_KEY private',
  ]) {
    const box = app.layout(selector);
    expect({ selector, clipped: box?.clipped ?? true }).toEqual({
      selector,
      clipped: false,
    });
  }
});

test('keeps the composer in reach under a long tray', async () => {
  const tray = {
    messages: Array.from({ length: 20 }, (_, index) =>
      waiting(`p${index}`, `Water row ${index + 1} of the bean field.`),
    ),
  };
  const chat: Chat & { pending: unknown } = { ...quietChat(), pending: tray };
  const server = chatServer(chat, {}, {});
  const app = await open('./main.tsx', {
    platform: 'ios',
    width: 390,
    height: 844,
    network: server.network,
    host: host(),
  });
  await app.press('text:Agent');
  await openChat(app);
  await app.waitFor('text:Water row 1 of the bean field.');
  const send = app.layout('label:Send');
  expect(send?.clipped).toBe(false);
  expect(send!.y + send!.height <= 844).toBe(true);
  // The thread keeps room above the tray.
  expect(app.layout('text:Swapped.')?.clipped).toBe(false);
});

test('stops nothing when another device answered the request being declined', async () => {
  let answered = false;
  const chat = envChat();
  const server = chatServer(
    chat,
    {
      // Each reconnect answers at once; once another device gave the
      // values, the run takes them and goes on.
      r1: (after) =>
        after < 3
          ? sse(ENV_ASKED.filter((packet) => packet.seq > after))
          : sse(
              answered
                ? [
                    {
                      seq: 4,
                      event: {
                        type: 'env_stored',
                        requestId: 'e1',
                        variables: [{ key: 'SEED_API_KEY', secret: true }],
                      },
                    },
                    { seq: 5, event: { type: 'text', delta: 'Deploying.' } },
                  ].filter((packet) => packet.seq > after)
                : [],
            ),
    },
    {},
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  await openChat(app);
  await app.waitFor('text:Deploying needs the seed vendor key.');
  await app.press('text:Decline');
  await app.waitFor('text:Decline and stop the reply?');
  answered = true;
  await app.waitUntil(() =>
    app.texts().some((text) => text.startsWith('Deploying.')),
  );
  await app.press('text:Decline and stop');
  await app.wait(300);
  expect(requestsTo(app, 'POST', '/api/agent/runs/r1/cancel')).toEqual([]);
});

test('sends a variable named like a built-in as left, not as nothing', async () => {
  const chat = envChat();
  chat.activeRun = {
    ...chat.activeRun!,
    pendingEnvRequest: {
      requestId: 'e1',
      reason: 'Deploying needs a hook.',
      variables: [{ key: 'toString', description: '', secret: true }],
    },
  } as Chat['activeRun'];
  const server = chatServer(
    chat,
    { r1: () => sse([]) },
    {
      'POST /api/agent/runs/r1/env': () => ({ body: { ok: true } }),
    },
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  await openChat(app);
  await app.waitFor('text:Deploying needs a hook.');
  await app.press('text:Save values');
  await app.waitUntil(
    () => requestsTo(app, 'POST', '/api/agent/runs/r1/env').length === 1,
  );
  expect(requestsTo(app, 'POST', '/api/agent/runs/r1/env')).toEqual([
    {
      requestId: 'e1',
      entries: [{ key: 'toString', value: '', secret: true }],
    },
  ]);
});

const THREE_MODELS = {
  providers: [
    {
      id: 'p1',
      name: 'Open Lab',
      models: [
        { modelId: 'm1', name: 'Sprout' },
        { modelId: 'm2', name: 'Bean' },
      ],
    },
    { id: 'p2', name: 'Field', models: [{ modelId: 'f1', name: 'Furrow' }] },
  ],
  defaultModel: { providerId: 'p1', modelId: 'm2' },
};

test('sends a kept draft again with the model picked since, under the same id', async () => {
  const chat = { ...quietChat(), providerId: 'p1', modelId: 'm1' };
  let starts = 0;
  const server = chatServer(
    chat,
    { r2: () => sse([{ seq: 1, event: { type: 'done' } }]) },
    {
      'POST /api/agent/runs': () =>
        ++starts === 1
          ? { status: 409, body: { code: 'conflict' } }
          : { body: { runId: 'r2', startedAt: at(6), userTurn: 1 } },
    },
    THREE_MODELS,
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  await openChat(app);
  await app.type('label:Message', 'Plant these.');
  await app.press('label:Send');
  await app.waitFor('text:The chat changed meanwhile. Check it and try again.');
  await app.press('label:Sprout');
  await app.press('text:Field · Furrow');
  await app.waitFor('label:Furrow');
  await app.press('label:Send');
  await app.waitUntil(() => runStarts(app).length === 2);
  const [first, again] = runStarts(app);
  expect(first).toMatchObject({ providerId: 'p1', modelId: 'm1' });
  expect(again).toEqual({ ...first, providerId: 'p2', modelId: 'f1' });
});

test("takes the default after the model picked, also the chat's own, is refused", async () => {
  const chat = { ...quietChat(), providerId: 'p1', modelId: 'm1' };
  const server = chatServer(
    chat,
    { r2: () => sse([{ seq: 1, event: { type: 'done' } }]) },
    {
      'POST /api/agent/runs': (body) =>
        body.modelId === 'm1'
          ? {
              status: 409,
              headers: { 'hatch-error-code': 'agent.modelUnavailable' },
              body: 'The selected Agent model is unavailable.',
            }
          : { body: { runId: 'r2', startedAt: at(6), userTurn: 1 } },
    },
    THREE_MODELS,
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  await openChat(app);
  await app.press('label:Sprout');
  await app.press('text:Open Lab · Sprout');
  await app.type('label:Message', 'Plant these.');
  await app.press('label:Send');
  await app.waitUntil(() => runStarts(app).length === 1);
  await app.waitFor('label:Send');
  await app.press('label:Send');
  await app.waitUntil(() => runStarts(app).length === 2);
  expect(runStarts(app).map((start) => start.modelId)).toEqual(['m1', 'm2']);
});

test('says a value named like a built-in is shared when it is', async () => {
  const chat = envChat();
  chat.activeRun = {
    ...chat.activeRun!,
    pendingEnvRequest: {
      requestId: 'e1',
      reason: 'Deploying needs a hook.',
      variables: [{ key: 'toString', description: '', secret: false }],
    },
  } as Chat['activeRun'];
  const server = chatServer(chat, { r1: () => sse([]) }, {});
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  await openChat(app);
  await app.waitFor('text:Deploying needs a hook.');
  await app.type('label:toString', 'invented-hook');
  expect(
    app.shows(
      'text:1 variable will be saved. 1 value will be shared with the AI in plaintext and retained in the chat history.',
    ),
  ).toBe(true);
  expect(
    app.shows(
      'text:This plaintext value will be sent to the AI and retained in the chat history.',
    ),
  ).toBe(true);
});

/** `host()` on a host that opens `hatch:` links. */
function linkHost() {
  // Opens on the Desk: the link switches to the Agent.
  const { handlers } = host();
  return {
    handlers: {
      ...handlers,
      'hatch.host.hello': {
        contract: { min: 1, max: 1 },
        host: { name: 'Test host', version: '1.6.0', platform: 'macos' },
        capabilities: ['url.open', 'links'],
      },
    },
  };
}

const sessionReads = (app: App, id: string) =>
  app
    .requests()
    .filter(
      (request) =>
        request.url.endsWith('/GetSession') &&
        (request.body ?? '').includes(`"id":"${id}"`),
    ).length;
const listReads = (app: App) =>
  app.requests().filter((request) => request.url.endsWith('/ListSessions'))
    .length;

test('opens the chat a link names, reading on to the page it is on', async () => {
  const { network } = instance(manyChats(120));
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network,
    host: linkHost(),
  });
  await app.waitFor('text:Agent');
  expect(app.shows('text:Chat 120')).toBe(false);
  await app.host.send('hatch.host.link.open', { path: '/agent/c3' });
  // Chat 3 is on the last page: the list reads on to it, then opens it.
  await app.waitUntil(() => sessionReads(app, 'c3') > 0);
  expect(
    app
      .requests()
      .some((request) => (request.body ?? '').includes('"cursor":"90"')),
  ).toBe(true);
  expect(app.shows('text:Chat 3')).toBe(true);
});

for (const failing of ['a later page', 'the list'])
  test(`opens the chat a link names once ${failing} can be read again`, async () => {
    const { network } = instance(manyChats(120));
    let down = true;
    const list = `POST ${ORIGIN}/api/rpc/hatch.platform.v1.AgentService/ListSessions`;
    const answer = network![`POST ${ORIGIN}/*`] as (
      request: StubRequest,
    ) => StubResponse;
    const app = await open('./main.tsx', {
      platform: 'macos',
      width: 1100,
      height: 760,
      network: {
        [list]: (request: StubRequest) =>
          down &&
          (failing === 'the list' || (request.body ?? '').includes('"cursor"'))
            ? { status: 503, body: { code: 'unavailable' } }
            : answer(request),
        ...network,
      },
      host: linkHost(),
      clock: {},
    });
    await app.waitFor('text:Agent');
    await app.host.send('hatch.host.link.open', { path: '/agent/c85' });
    // Read once more before the search ends.
    await app.waitUntil(
      () => listReads(app) > (failing === 'the list' ? 1 : 2),
    );
    await app.clock?.runFor(10_000);
    expect(sessionReads(app, 'c85')).toBe(0);
    down = false;
    await app.clock?.runFor(10_000);
    await app.waitUntil(() => sessionReads(app, 'c85') > 0);
  });

test('looks no more for the chat of a link once the user writes a new one', async () => {
  const { network } = instance(manyChats(120));
  let down = true;
  const list = `POST ${ORIGIN}/api/rpc/hatch.platform.v1.AgentService/ListSessions`;
  const answer = network![`POST ${ORIGIN}/*`] as (
    request: StubRequest,
  ) => StubResponse;
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: {
      [list]: (request: StubRequest) =>
        down && (request.body ?? '').includes('"cursor"')
          ? { status: 503, body: { code: 'unavailable' }, delay: 1_000 }
          : answer(request),
      ...network,
    },
    host: linkHost(),
    clock: {},
  });
  await app.waitFor('text:Agent');
  await app.host.send('hatch.host.link.open', { path: '/agent/c85' });
  await app.waitFor('label:Message');
  // Looking again leaves the page to write in where it is.
  const reads = listReads(app);
  for (let step = 0; step < 24; step += 1) {
    await app.clock?.runFor(500);
    expect(app.shows('label:Message')).toBe(true);
  }
  expect(listReads(app)).toBeGreaterThan(reads + 1);
  await app.type('label:Message', 'A habit tracker');
  down = false;
  await app.clock?.runFor(30_000);
  expect(app.value('label:Message')).toBe('A habit tracker');
  expect(sessionReads(app, 'c85')).toBe(0);
});

test('looks no more for a chat once the whole list was read without it', async () => {
  const chats = manyChats(40);
  const { network } = instance(chats);
  const list = `POST ${ORIGIN}/api/rpc/hatch.platform.v1.AgentService/ListSessions`;
  const answer = network![`POST ${ORIGIN}/*`] as (
    request: StubRequest,
  ) => StubResponse;
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: {
      [list]: (request: StubRequest) =>
        (request.body ?? '').includes('"cursor"')
          ? { status: 503, body: { code: 'unavailable' } }
          : answer(request),
      ...network,
    },
    host: linkHost(),
    clock: {},
  });
  await app.waitFor('text:Agent');
  await app.host.send('hatch.host.link.open', { path: '/agent/gone' });
  await app.waitUntil(() => listReads(app) > 2);
  // Chats were deleted: the first page is all of the list now.
  chats.splice(20);
  await app.clock?.runFor(10_000);
  await app.waitUntil(() => !app.shows('text:Chat 11'));
  await app.clock?.runFor(10_000);
  // One of that id later is not what the link asked for.
  chats.unshift({ id: 'gone', title: 'Chat again', updatedAt: at(50) });
  await app.clock?.runFor(10_000);
  await app.waitFor('text:Chat again');
  await app.clock?.runFor(10_000);
  expect(sessionReads(app, 'gone')).toBe(0);
});

test('leaves the list showing for a link to a chat on no page', async () => {
  const { network } = instance(manyChats(120));
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network,
    host: linkHost(),
  });
  await app.waitFor('text:Agent');
  // A chat open before the link closes: the list shows.
  await app.press('text:Agent');
  await app.waitFor('text:Chat 120');
  await app.press('text:Chat 120');
  await app.waitUntil(() => sessionReads(app, 'c120') > 0);
  await app.waitUntil(() => !app.shows('text:What do you want to build?'));
  await app.host.send('hatch.host.link.open', { path: '/agent/gone' });
  await app.waitUntil(() =>
    app
      .requests()
      .some((request) => (request.body ?? '').includes('"cursor":"90"')),
  );
  await app.waitFor('text:What do you want to build?');
  const reads = listReads(app);
  await app.wait(1_000);
  // Every page read once (the first again), and nothing opened or read
  // again for it.
  expect(listReads(app)).toBe(reads);
  expect(sessionReads(app, 'gone')).toBe(0);
  expect(app.shows('text:Chat 120')).toBe(true);
  expect(app.shows('text:What do you want to build?')).toBe(true);
});

test("shows the Agent's list, with no chat open, for a link to the Agent", async () => {
  const { network } = instance(manyChats(3));
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network,
    host: linkHost(),
  });
  await app.waitFor('text:Agent');
  await app.press('text:Agent');
  await app.waitFor('text:Chat 3');
  await app.press('text:Chat 3');
  await app.waitUntil(() => sessionReads(app, 'c3') > 0);
  await app.waitUntil(() => !app.shows('text:What do you want to build?'));
  // Back on the Desk; the link takes the Agent to its own page.
  await app.press('label:Desk');
  await app.host.send('hatch.host.link.open', { path: '/agent' });
  await app.waitFor('text:What do you want to build?');
  expect(app.shows('text:Chat 3')).toBe(true);
});

test('opens a chat a link names that was made after the list was read', async () => {
  const chats = manyChats(3);
  const { network } = instance(chats);
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network,
    host: linkHost(),
  });
  await app.waitFor('text:Agent');
  await app.press('text:Agent');
  await app.waitFor('text:Chat 3');
  // Made on another device: the list read so far does not have it.
  chats.unshift({ id: 'c9', title: 'Chat 9', updatedAt: at(9) });
  await app.host.send('hatch.host.link.open', { path: '/agent/c9' });
  await app.waitUntil(() => sessionReads(app, 'c9') > 0);
  expect(app.shows('text:Chat 9')).toBe(true);
});

test("opens a newer link's chat though an older link's search ends first", async () => {
  const chats = manyChats(3);
  const { network } = instance(chats);
  // List reads take a second of the test's clock once `slow` is set, each
  // answered as the instance stood when it was asked.
  const post = network[`POST ${ORIGIN}/*`] as (
    request: StubRequest,
  ) => StubResponse;
  let slow = false;
  network[`POST ${ORIGIN}/*`] = (request: StubRequest) => {
    const answer = post(request);
    return slow && request.url.endsWith('/ListSessions')
      ? { ...answer, delay: 1_000 }
      : answer;
  };
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network,
    host: linkHost(),
    clock: {},
  });
  await app.waitFor('text:Agent');
  await app.press('text:Agent');
  await app.waitFor('text:Chat 3');
  slow = true;
  const reads = listReads(app);
  // The first link misses its chat and reads the list again.
  await app.host.send('hatch.host.link.open', { path: '/agent/gone' });
  await app.waitUntil(() => listReads(app) === reads + 1);
  // Made after that read went out. The second link names it while the
  // read is still out, and its own read waits behind it.
  chats.unshift({ id: 'c9', title: 'Chat 9', updatedAt: at(9) });
  await app.host.send('hatch.host.link.open', { path: '/agent/c9' });
  expect(listReads(app)).toBe(reads + 1);
  // The first link's read ends, without Chat 9; the second keeps looking
  // until its own read brings it.
  await app.clock?.runFor(1_000);
  await app.waitUntil(() => listReads(app) === reads + 2);
  expect(sessionReads(app, 'c9')).toBe(0);
  await app.clock?.runFor(1_000);
  await app.waitUntil(() => sessionReads(app, 'c9') > 0);
  expect(app.shows('text:What do you want to build?')).toBe(false);
});

test('keeps the chat the user picks while a link still looks for its own', async () => {
  const { network } = instance(manyChats(3));
  // The instance answers at once; the stand-in makes its list reads slow.
  const post = network[`POST ${ORIGIN}/*`] as (
    request: StubRequest,
  ) => StubResponse;
  let slow = false;
  network[`POST ${ORIGIN}/*`] = (request: StubRequest) => {
    const answer = post(request);
    return slow && request.url.endsWith('/ListSessions')
      ? { ...answer, delay: 1_000 }
      : answer;
  };
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network,
    host: linkHost(),
    clock: {},
  });
  await app.waitFor('text:Agent');
  await app.press('text:Agent');
  await app.waitFor('text:Chat 3');
  slow = true;
  const reads = listReads(app);
  await app.host.send('hatch.host.link.open', { path: '/agent/gone' });
  await app.waitUntil(() => listReads(app) === reads + 1);
  // The list read again for the link is still out when the user picks a
  // chat: the clock stands still until the test moves it past the read.
  app.clock?.pause();
  await app.press('text:Chat 2');
  await app.waitUntil(() => sessionReads(app, 'c2') > 0);
  // The read ends: the user's pick stays open.
  await app.clock?.runFor(1_000);
  await app.clock?.runFor(100);
  expect(listReads(app)).toBe(reads + 1);
  expect(app.shows('text:What do you want to build?')).toBe(false);
  expect(sessionReads(app, 'gone')).toBe(0);
});

test('keeps a chat the user starts while a link still looks for its own', async () => {
  const chats = manyChats(60);
  const { network } = instance(chats, {}, () => started());
  const post = network[`POST ${ORIGIN}/*`] as (
    request: StubRequest,
  ) => StubResponse;
  network[`POST ${ORIGIN}/*`] = (request: StubRequest) => {
    if (request.url.endsWith('/CreateSession')) {
      chats.unshift({ id: 'c99', title: '', updatedAt: at(99), messages: [] });
      return { body: { id: 'c99' } };
    }
    const answer = post(request);
    // The link's next page takes a second of the test's clock.
    return (request.body ?? '').includes('"cursor"')
      ? { ...answer, delay: 1_000 }
      : answer;
  };
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network,
    host: linkHost(),
    clock: {},
  });
  await app.waitFor('text:Agent');
  await app.press('text:Agent');
  await app.waitFor('text:Chat 60');
  await app.host.send('hatch.host.link.open', { path: '/agent/gone' });
  await app.waitUntil(() =>
    app
      .requests()
      .some((request) => (request.body ?? '').includes('"cursor":"30"')),
  );
  // That page is still out when the user starts a chat: the clock stands
  // still until the test moves it past the page.
  app.clock?.pause();
  await startChat(app);
  await app.waitFor('text:Describe an app to build');
  // The page comes; the search, ended, reads no further: the new chat
  // stays open.
  const reads = listReads(app);
  await app.clock?.runFor(1_000);
  await app.clock?.runFor(100);
  expect(listReads(app)).toBe(reads);
  expect(app.shows('text:Describe an app to build')).toBe(true);
  expect(app.shows('text:What do you want to build?')).toBe(false);
});

test('queues a message sent while a retry is starting', async () => {
  const chat: Chat & { retry?: unknown; pending?: unknown } = {
    id: 'c1',
    title: 'Seed swap',
    updatedAt: at(5),
    activity: 'failed',
    providerId: 'p1',
    modelId: 'm1',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Swap seeds.' }] },
    ],
    runs: [
      {
        id: 'r1',
        status: 'failed',
        startedAt: at(5),
        userTurn: 0,
        error: 'The provider is overloaded.',
      },
    ],
    // Stopped: no automatic retry is scheduled.
    retry: { runId: 'r1', attempt: 1, maxAttempts: 3 },
  };
  const tray = { paused: false, messages: [] as ReturnType<typeof waiting>[] };
  chat.pending = tray;
  const server = chatServer(
    chat,
    { r2: () => sse([]) },
    {
      'POST /api/agent/runs': (body) =>
        // The retry takes a while to start; a reply sent meanwhile would
        // find the chat busy.
        body.retry
          ? {
              delay: 5000,
              body: { runId: 'r2', startedAt: at(6), userTurn: 0 },
            }
          : { status: 409, body: { code: 'conflict' } },
      'POST /api/agent/sessions/c1/pending': (body) => {
        const text = (body.content as { text: string }[])[0].text;
        tray.messages.push(waiting('p1', text));
        return { body: { pending: tray } };
      },
    },
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
    clock: {},
  });
  await openChat(app);
  await app.waitFor('text:The run failed: The provider is overloaded.');
  await app.press('text:Retry');
  await app.waitUntil(() => runStarts(app).length === 1);
  await app.type('label:Message', 'Water them too.');
  await app.press('label:Send');
  await app.waitUntil(
    () =>
      requestsTo(app, 'POST', '/api/agent/sessions/c1/pending').length === 1,
  );
  expect(runStarts(app).map((start) => start.retry ?? false)).toEqual([true]);
  await app.clock?.runFor(6000);
});

test("shows the default in the model menu once the chat's own is refused", async () => {
  const chat = { ...quietChat(), providerId: 'p1', modelId: 'm1' };
  const server = chatServer(
    chat,
    {},
    {
      'POST /api/agent/runs': () => ({
        status: 409,
        headers: { 'hatch-error-code': 'agent.modelUnavailable' },
        body: 'The selected Agent model is unavailable.',
      }),
    },
    THREE_MODELS,
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  await openChat(app);
  await app.waitFor('label:Sprout');
  await app.type('label:Message', 'Plant these.');
  await app.press('label:Send');
  await app.waitUntil(() => runStarts(app).length === 1);
  // The next message takes the default: the menu says so.
  await app.waitFor('label:Bean');
  expect(app.shows('label:Sprout')).toBe(false);
});

test('does not open the edit dialog again when its message comes back to the tray', async () => {
  const tray = { paused: false, messages: [waiting('p1', 'Water them.')] };
  const chat = { ...quietChat(), pending: tray };
  const server = chatServer(chat, {}, {});
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
    clock: {},
  });
  await openChat(app);
  await app.press('label:Message actions');
  await app.press('text:Edit message');
  await app.waitFor('label:Message text');
  // A run takes the message in, so it can be edited no more ...
  tray.messages = [waiting('p1', 'Water them.', 'queue', 'claimed')];
  await app.clock?.runFor(2000);
  await app.waitUntil(() => !app.shows('label:Message text'));
  // ... then hands it back: the dialog the user did not open stays shut.
  tray.messages = [waiting('p1', 'Water them.')];
  await app.clock?.runFor(2000);
  expect(app.shows('label:Message text')).toBe(false);
});

test('keeps the edit dialog open, with why, when saving fails', async () => {
  const tray = { paused: false, messages: [waiting('p1', 'Water them.')] };
  const chat = { ...quietChat(), pending: tray };
  const server = chatServer(
    chat,
    {},
    {
      'PATCH /api/agent/sessions/c1/pending/p1': () => ({
        delay: 3000,
        status: 409,
        body: { code: 'conflict' },
      }),
    },
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
    clock: {},
  });
  await openChat(app);
  await app.press('label:Message actions');
  await app.press('text:Edit message');
  await app.clear('label:Message text');
  await app.type('label:Message text', 'Water the bean rows.');
  await app.press('text:Save');
  await app.clock?.runFor(4000);
  const why = 'text:The chat changed meanwhile. Check it and try again.';
  await app.waitFor(why);
  expect(app.shows('label:Message text')).toBe(true);
  expect(app.value('label:Message text')).toBe('Water the bean rows.');
  // Said in the dialog, between its field and Save, not behind it.
  expect(app.shows('text:Could not change the message')).toBe(false);
  const said = app.layout(why)!;
  expect(said.y).toBeGreaterThan(app.layout('label:Message text')!.y);
  expect(said.y).toBeLessThan(app.layout('text:Save')!.y);
  expect(
    requestsTo(app, 'PATCH', '/api/agent/sessions/c1/pending/p1'),
  ).toHaveLength(1);
});

test('keeps environment values typed while the reply replays from its start', async () => {
  let broken = false;
  const chat = envChat();
  const server = chatServer(
    chat,
    {
      r1: (after) => {
        if (after === 0) return sse(ENV_ASKED);
        // The instance cannot read the run once: its stream ends with an
        // error of its own, while the run still waits.
        if (broken) {
          broken = false;
          return sse([{ seq: 4, event: { type: 'error', message: 'Busy.' } }]);
        }
        return sse([]);
      },
    },
    {},
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
    clock: {},
  });
  await openChat(app);
  await app.waitFor('text:Deploying needs the seed vendor key.');
  await app.type('label:SEED_API_KEY', 'typed-before-the-replay');
  broken = true;
  await app.clock?.runFor(5000);
  await app.waitUntil(
    () =>
      app
        .requests()
        .filter((request) => request.url.endsWith('/runs/r1/events?after=0'))
        .length === 2,
  );
  await app.clock?.runFor(5000);
  await app.waitFor('label:SEED_API_KEY');
  expect(app.value('label:SEED_API_KEY')).toBe('typed-before-the-replay');
});

test('reads a chat less often while its automatic retry is overdue', async () => {
  const now = Date.now();
  const chat: Chat & { retry?: unknown; serverTime?: string } = {
    ...quietChat(),
    activity: 'failed',
    runs: [
      {
        id: 'r1',
        status: 'failed',
        startedAt: at(5),
        userTurn: 0,
        error: 'The provider is overloaded.',
      },
    ],
    // Due a while ago, and the instance has not started it yet.
    retry: {
      runId: 'r1',
      attempt: 1,
      maxAttempts: 3,
      nextRetryAt: new Date(now - 10_000).toISOString(),
    },
    serverTime: new Date(now).toISOString(),
  };
  const server = chatServer(chat, {}, {});
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
    clock: {},
  });
  await openChat(app);
  await app.waitFor('text:Retrying now · attempt 1 of 3');
  const reads = () =>
    app.requests().filter((request) => request.url.endsWith('/GetSession'))
      .length;
  const before = reads();
  await app.clock?.runFor(60_000);
  // Every 1.5 s would be 40 reads; backing off as a waiting tray does
  // (1.5, 1.5, 3, 5, then 10 s) makes 8.
  expect(reads() - before).toBeLessThanOrEqual(9);
  expect(reads() - before).toBeGreaterThanOrEqual(5);
});

test('says a save failed when the run took the message meanwhile', async () => {
  const tray = { paused: false, messages: [waiting('p1', 'Water them.')] };
  const chat = { ...quietChat(), pending: tray };
  const server = chatServer(
    chat,
    {},
    {
      'PATCH /api/agent/sessions/c1/pending/p1': () => {
        // The run took the message in before the edit arrived.
        tray.messages = [waiting('p1', 'Water them.', 'queue', 'claimed')];
        return { delay: 3000, status: 409, body: { code: 'conflict' } };
      },
    },
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
    clock: {},
  });
  await openChat(app);
  await app.press('label:Message actions');
  await app.press('text:Edit message');
  await app.clear('label:Message text');
  await app.type('label:Message text', 'Water the bean rows.');
  await app.press('text:Save');
  await app.clock?.runFor(4000);
  await app.clock?.runFor(4000);
  // The dialog went with the message; why the edit was not saved stays.
  expect(app.shows('label:Message text')).toBe(false);
  await app.waitFor('text:Could not change the message');
  expect(
    app.shows('text:The chat changed meanwhile. Check it and try again.'),
  ).toBe(true);
});

test('saves a file of a message where the host downloads', async () => {
  const chat = quietChat();
  chat.messages?.unshift({
    role: 'user',
    content: [{ type: 'text', text: 'Read this.' }],
    attachments: [
      { id: 'at_1', name: 'beds.csv', mimeType: 'text/csv', size: 12 },
    ],
  });
  const show = async (capabilities: string[]) => {
    const on = host();
    on.handlers['hatch.host.hello'].capabilities = capabilities;
    const app = await open('./main.tsx', {
      platform: 'macos',
      width: 1100,
      height: 760,
      network: instance([chat]).network,
      host: {
        ...on,
        handlers: { ...on.handlers, 'hatch.host.url.open': { opened: true } },
      },
    });
    await openChat(app);
    await app.waitFor('text:Swapped.');
    return app;
  };
  const app = await show(['url.open', 'downloads']);
  await app.press('text:Download beds.csv');
  const opened = () =>
    app.host.calls().filter((call) => call.name === 'hatch.host.url.open');
  await app.waitUntil(() => opened().length === 1);
  expect(opened()[0].data).toEqual({
    url: `${ORIGIN}/api/agent/attachments/at_1`,
    mode: 'download',
  });
  // An older host only shows its name.
  const older = await show(['url.open']);
  await older.waitFor('text:beds.csv');
  expect(older.shows('text:Download beds.csv')).toBe(false);
});

const LIST_APPS = 'POST /api/rpc/hatch.platform.v1.AppService/ListApps';
const APPS = {
  resources: [
    { id: 'app1', slug: 'seeds', name: 'Seed Shelf' },
    { id: 'app2', slug: 'watering', name: 'Watering plan' },
  ],
};

test('mentions an App in a message, and keeps it while the waiting message is edited', async () => {
  const tray: { messages: Record<string, unknown>[] } = { messages: [] };
  const chat: Chat & { pending: typeof tray } = {
    ...quietChat(),
    providerId: 'p1',
    modelId: 'm1',
    pending: tray,
  };
  let refuse = true;
  const server = chatServer(
    chat,
    { r2: () => sse([{ seq: 1, event: { type: 'done' } }]) },
    {
      [LIST_APPS]: () => ({ body: APPS }),
      'POST /api/agent/runs': (body) => {
        if (refuse) {
          refuse = false;
          return { status: 400, body: { code: 'invalid_argument' } };
        }
        chat.messages = [
          ...(chat.messages ?? []),
          {
            role: 'user',
            content: [{ type: 'text', text: 'stored for the model' }],
            composerContent: body.content,
          },
        ];
        tray.messages = [
          {
            ...waiting('p1', 'Ask @Old Shelf now.'),
            content: [
              { type: 'text', text: 'Ask ' },
              { type: 'app', id: 'app9', name: 'Old Shelf', slug: 'old' },
              { type: 'text', text: ' now.' },
            ],
          },
        ];
        return { body: { runId: 'r2', startedAt: at(6), userTurn: 1 } };
      },
      'PATCH /api/agent/sessions/c1/pending/p1': () => ({
        body: { pending: tray, startedRunId: null },
      }),
    },
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  await openChat(app);
  await app.waitFor('text:Swapped.');
  await app.type('label:Message', 'Check @water');
  await app.waitFor('text:Watering plan');
  expect(app.shows('text:/seeds')).toBe(false);
  await app.submit('label:Message');
  expect(app.value('label:Message')).toBe('Check @Watering plan ');
  await app.type('label:Message', 'today');
  await app.submit('label:Message');
  await app.waitUntil(() => runStarts(app).length === 1);
  // A send that failed keeps the draft with its mention, as one message.
  await app.waitUntil(() => app.enabled('label:Send'));
  await app.submit('label:Message');
  await app.waitUntil(() => runStarts(app).length === 2);
  const [first, second] = runStarts(app);
  expect(second.content).toEqual([
    { type: 'text', text: 'Check ' },
    { type: 'app', id: 'app2', name: 'Watering plan', slug: 'watering' },
    { type: 'text', text: ' today' },
  ]);
  expect(second).toEqual(first);
  await app.waitFor('text:Check @Watering plan today');
  // A waiting message takes more mentions, and keeps the one it has, also of
  // an App that is not in the list (any more).
  await app.press('label:Message actions');
  await app.press('text:Edit message');
  expect(app.value('label:Message text')).toBe('Ask @Old Shelf now.');
  await app.type('label:Message text', ' Please @see');
  await app.waitFor('text:/seeds');
  await app.submit('label:Message text');
  await app.type('label:Message text', 'too.');
  await app.submit('label:Message text');
  const path = '/api/agent/sessions/c1/pending/p1';
  await app.waitUntil(() => requestsTo(app, 'PATCH', path).length === 1);
  expect(requestsTo(app, 'PATCH', path)[0]).toEqual({
    content: [
      { type: 'text', text: 'Ask ' },
      { type: 'app', id: 'app9', name: 'Old Shelf', slug: 'old' },
      { type: 'text', text: ' now. Please ' },
      { type: 'app', id: 'app1', name: 'Seed Shelf', slug: 'seeds' },
      { type: 'text', text: ' too.' },
    ],
  });
});

for (const platform of ['macos', 'ios'] as const)
  test(`${platform}: picks how long the model thinks, and starts another model at its default`, async () => {
    const MODEL_KEY = `hatch.platform-ui.model:${ORIGIN}:${USER.id}`;
    const chat = {
      ...quietChat(),
      providerId: 'p1',
      modelId: 'm1',
      thinkingLevel: 'high',
    };
    let runs = 1;
    const server = chatServer(
      chat,
      {
        r2: () => sse([{ seq: 1, event: { type: 'done' } }]),
        r3: () => sse([{ seq: 1, event: { type: 'done' } }]),
      },
      {
        'POST /api/agent/runs': () => {
          runs += 1;
          return runs === 4
            ? {
                status: 400,
                headers: {
                  'hatch-error-code': 'agent.thinkingLevelUnsupported',
                },
                body: 'No such level.',
              }
            : { body: { runId: `r${runs}`, startedAt: at(6), userTurn: 1 } };
        },
      },
      {
        providers: [
          {
            id: 'p1',
            name: 'Open Lab',
            models: [
              {
                modelId: 'm1',
                name: 'Sprout',
                thinkingLevels: ['off', 'low', 'high'],
                defaultThinkingLevel: 'low',
              },
              {
                modelId: 'm2',
                name: 'Bloom',
                thinkingLevels: ['medium', 'max'],
                defaultThinkingLevel: 'medium',
              },
              { modelId: 'm3', name: 'Moss' },
            ],
          },
        ],
        defaultModel: { providerId: 'p1', modelId: 'm1' },
      },
    );
    const app = await open('./main.tsx', {
      platform,
      ...(platform === 'ios'
        ? { width: 390, height: 844 }
        : { width: 1100, height: 760 }),
      network: server.network,
      host: host(),
    });
    if (platform === 'ios') await app.press('text:Agent');
    await openChat(app);
    // The phone's picker sets the level apart by its colour alone.
    const picker = (model: string, level: string) =>
      `label:${model}${platform === 'ios' ? ', ' : ' · '}${level}`;
    // The chat's own level, which a message without a pick leaves to it.
    await app.waitFor(picker('Sprout', 'High'));
    const send = async (text: string) => {
      const before = runStarts(app).length;
      await app.waitUntil(() => app.enabled('label:Message'));
      await app.type('label:Message', text);
      await app.waitUntil(() => app.enabled('label:Send'));
      await app.press('label:Send');
      await app.waitUntil(() => runStarts(app).length === before + 1);
      const { providerId, modelId, thinkingLevel } = runStarts(app)[before];
      return { providerId, modelId, thinkingLevel };
    };
    expect(await send('One')).toEqual({ providerId: 'p1', modelId: 'm1' });
    await app.press(picker('Sprout', 'High'));
    await app.press('label:Thinking, High');
    await app.waitFor('label:Low, Default');
    await app.press('label:Off');
    await app.waitFor(picker('Sprout', 'Off'));
    // Another model starts at its own default; a model that does not
    // reason has no level at all.
    await app.press(picker('Sprout', 'Off'));
    await app.press('text:Open Lab · Bloom');
    await app.waitFor(picker('Bloom', 'Medium'));
    expect(JSON.parse(app.storage()[MODEL_KEY])).toEqual({
      providerId: 'p1',
      modelId: 'm2',
      thinkingLevel: 'medium',
    });
    expect(await send('Two')).toEqual({
      providerId: 'p1',
      modelId: 'm2',
      thinkingLevel: 'medium',
    });
    await app.press(picker('Bloom', 'Medium'));
    await app.press('label:Thinking, Medium');
    await app.press('label:Max');
    await app.waitFor(picker('Bloom', 'Max'));
    // Refused since: the picker is back at the default, the draft stays.
    expect((await send('Three')).thinkingLevel).toBe('max');
    await app.waitFor(picker('Bloom', 'Medium'));
    expect(app.value('label:Message')).toBe('Three');
    await app.press(picker('Bloom', 'Medium'));
    await app.press('text:Open Lab · Moss');
    await app.waitFor('label:Moss');
    expect(await send('')).toEqual({ providerId: 'p1', modelId: 'm3' });
  });

for (const [when, own] of [
  [
    'the instance does not say the level the chat stores',
    { providerId: 'p1', modelId: 'm1' },
  ],
  [
    'the model no longer offers the level the chat stores',
    { providerId: 'p1', modelId: 'm1', thinkingLevel: 'max' },
  ],
  // The catalog gives the default model with its own default level.
  ['the chat takes the default model', {}],
] as const)
  test(`a message without a pick names no level when ${when}`, async () => {
    const chat = { ...quietChat(), ...own };
    const server = chatServer(
      chat,
      { r2: () => sse([{ seq: 1, event: { type: 'done' } }]) },
      {
        'POST /api/agent/runs': () => ({
          body: { runId: 'r2', startedAt: at(6), userTurn: 1 },
        }),
      },
      {
        providers: [
          {
            id: 'p1',
            name: 'Open Lab',
            models: [
              {
                modelId: 'm1',
                name: 'Sprout',
                thinkingLevels: ['low', 'high'],
                defaultThinkingLevel: 'low',
              },
            ],
          },
        ],
        defaultModel: {
          providerId: 'p1',
          modelId: 'm1',
          thinkingLevel: 'low',
        },
      },
    );
    const app = await open('./main.tsx', {
      platform: 'macos',
      width: 1100,
      height: 760,
      network: server.network,
      host: host(),
    });
    await openChat(app);
    // The model's default, as the Web's picker shows it.
    await app.waitFor('label:Sprout · Low');
    await app.type('label:Message', 'One');
    await app.waitUntil(() => app.enabled('label:Send'));
    await app.press('label:Send');
    await app.waitUntil(() => runStarts(app).length === 1);
    expect(runStarts(app)[0]).toMatchObject({
      providerId: 'p1',
      modelId: 'm1',
    });
    expect('thinkingLevel' in runStarts(app)[0]).toBe(false);
  });

for (const platform of ['macos', 'windows', 'web', 'ios', 'android'] as const) {
  test(`${platform}: opens a step to its inputs, its output and the change it made`, async () => {
    const call = (id: string, name: string, args: unknown) => ({
      type: 'toolCall',
      id,
      name,
      arguments: args,
    });
    const result = (toolCallId: string, text: string, more = {}) => ({
      role: 'toolResult',
      toolCallId,
      isError: false,
      content: [{ type: 'text', text }],
      ...more,
    });
    const printed = Array.from({ length: 4000 }, (_, i) => `bed ${i}`);
    const chat: Chat = {
      id: 'c1',
      title: 'Watering plan',
      updatedAt: at(5),
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Fix the plan.' }] },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'The north bed dries first.' },
            call('t1', 'edit_file', { path: 'plan.ts', edits: [] }),
            call('t2', 'run_command', {
              purpose: 'Water every bed',
              command: 'water --all',
            }),
            call('t3', 'query_app_kv', {
              action: 'set',
              key: 'tap',
              value: 'hush',
            }),
          ],
        },
        result('t1', 'Edited plan.ts.', {
          details: {
            path: 'plan.ts',
            relativePath: 'app/plan.ts',
            absolutePath: '/work/app/plan.ts',
            replacements: 1,
            diff: ' 1 beds\n-2 daily\n+2 weekly',
            patchOmitted: true,
          },
        }),
        result('t2', printed.join('\n')),
        result('t3', '', { isError: true }),
      ],
    };
    const app = await open('./main.tsx', {
      platform,
      network: instance([chat]).network,
      host: host(),
    });
    await app.waitFor('text:Watering plan');
    await app.press('text:Watering plan');
    await app.waitFor('label:Worked, 3 steps');
    expect(app.shows('label:Edit file, app/plan.ts')).toBe(false);
    await app.press('label:Worked, 3 steps');
    await app.waitFor('label:Edit file, app/plan.ts');
    const holds = (part: string) =>
      app.texts().some((text) => text.includes(part));
    // Closed, a step is one line: nothing of it is laid out.
    expect(app.shows('text:Changes')).toBe(false);

    await app.press('label:Edit file, app/plan.ts');
    await app.waitFor('text:Changes');
    expect(holds('/work/app/plan.ts')).toBe(true);
    expect(app.shows('text:-2 daily')).toBe(true);
    expect(app.shows('text:+2 weekly')).toBe(true);
    await app.press('label:Edit file, app/plan.ts');
    await app.waitUntil(() => !app.shows('text:Changes'));

    // A long output keeps its start and end, in a box that scrolls.
    await app.press('label:Water every bed, water --all');
    await app.waitFor('text:Output');
    expect(app.shows('text:water --all')).toBe(true);
    expect(holds('characters not shown')).toBe(true);
    expect(holds('bed 0\n')).toBe(true);
    expect(holds('bed 3999')).toBe(true);
    expect(holds('bed 2000')).toBe(false);
    await app.press('label:Water every bed, water --all');

    await app.press('label:Query app KV, failed');
    await app.waitFor('text:(no error details)');
    expect(holds('[REDACTED]')).toBe(true);
    expect(holds('hush')).toBe(false);
  });
}

test('a call opened while it runs stays open in the saved reply', async () => {
  const user = {
    role: 'user',
    content: [{ type: 'text', text: 'Water the beds.' }],
  };
  const args = { purpose: 'Water the beds', command: 'water' };
  const chat: Chat = {
    id: 'c1',
    title: 'Beds',
    updatedAt: at(5),
    activity: 'working',
    messages: [user],
    activeRun: { id: 'r1', status: 'running', startedAt: at(5), userTurn: 0 },
    runs: [{ id: 'r1', status: 'running', startedAt: at(5), userTurn: 0 }],
  };
  let finish: () => void = () => undefined;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const server = instance([chat], {
    r1: (after) =>
      after < 3
        ? sse([
            { seq: 1, event: { type: 'assistant_start' } },
            {
              seq: 2,
              event: {
                type: 'tool_start',
                id: 't1',
                name: 'run_command',
                args,
              },
            },
            {
              seq: 3,
              event: {
                type: 'tool_update',
                id: 't1',
                name: 'run_command',
                output: 'north bed',
              },
            },
          ])
        : finished.then(() => {
            chat.messages = [
              user,
              {
                role: 'assistant',
                content: [
                  {
                    type: 'toolCall',
                    id: 't1',
                    name: 'run_command',
                    arguments: args,
                  },
                ],
              },
              {
                role: 'toolResult',
                toolCallId: 't1',
                isError: false,
                content: [{ type: 'text', text: 'every bed' }],
              },
            ];
            chat.activeRun = undefined;
            chat.activity = 'idle';
            return sse([{ seq: 4, event: { type: 'done' } }]);
          }),
  });
  const app = await open('./main.tsx', {
    platform: 'ios',
    network: server.network,
    host: host(),
  });
  await app.waitFor('text:Beds');
  await app.press('text:Beds');
  await app.waitFor('label:Water the beds, water, running');
  await app.press('label:Water the beds, water, running');
  await app.waitFor('text:north bed');
  finish();
  await app.waitFor('text:every bed');
  expect(app.shows('label:Water the beds, water')).toBe(true);
});

test('the output of a running command stays where the user reads in it', async () => {
  // As the instance sends it: the newest lines only.
  const lines = (from: number, to: number) =>
    `… (earlier output omitted)\n${Array.from(
      { length: to - from },
      (_, index) => `bed ${from + index} ${'.'.repeat(40)}`,
    ).join('\n')}`;
  const update = (seq: number, output: string) => ({
    seq,
    event: { type: 'tool_update', id: 't1', name: 'run_command', output },
  });
  const chat: Chat = {
    id: 'c1',
    title: 'Beds',
    updatedAt: at(5),
    activity: 'working',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Water the beds.' }] },
    ],
    activeRun: { id: 'r1', status: 'running', startedAt: at(5), userTurn: 0 },
    runs: [{ id: 'r1', status: 'running', startedAt: at(5), userTurn: 0 }],
  };
  let more: () => void = () => undefined;
  const asked = new Promise<void>((resolve) => {
    more = resolve;
  });
  const server = instance([chat], {
    r1: (after) => {
      if (after < 3)
        return sse([
          { seq: 1, event: { type: 'assistant_start' } },
          {
            seq: 2,
            event: {
              type: 'tool_start',
              id: 't1',
              name: 'run_command',
              args: { purpose: 'Water the beds', command: 'water' },
            },
          },
          update(3, lines(320, 401)),
        ]);
      if (after < 4) return asked.then(() => sse([update(4, lines(380, 460))]));
      return new Promise(() => undefined);
    },
  });
  const app = await open('./main.tsx', {
    platform: 'ios',
    network: server.network,
    host: host(),
  });
  await app.waitFor('text:Beds');
  await app.press('text:Beds');
  await app.waitFor('label:Water the beds, water, running');
  await app.press('label:Water the beds, water, running');
  await app.waitFor('text:/bed 400 /');
  const place = () =>
    app.layout('text:/bed 320 /')!.y - app.layout('text:Output')!.y;
  const end = place();
  await app.scroll('text:/bed 320 /', -200);
  await app.waitUntil(() => place() > end);
  const before = place();
  more();
  await app.waitFor('text:/bed 459 /');
  expect(app.shows('text:/bed 320 /')).toBe(true);
  expect(place()).toBe(before);
});

for (const platform of ['web', 'macos', 'ios', 'android'] as const)
  test(`${platform}: a reply counts its seconds, then folds its work away under its answer`, async () => {
    const user = (text: string) => ({
      role: 'user',
      content: [{ type: 'text', text }],
    });
    const began = Date.now() - 65_000;
    const run = {
      id: 'r1',
      status: 'running',
      startedAt: new Date(began).toISOString(),
      userTurn: 20,
    };
    const asked = Array.from({ length: 21 }, (_, index) =>
      user(`Note ${index}`),
    );
    const chat: Chat = {
      id: 'c1',
      title: 'Beds',
      updatedAt: at(5),
      activity: 'working',
      messages: asked,
      activeRun: run,
      runs: [run],
    };
    // More steps than the thread has room for.
    const calls = Array.from({ length: 30 }, (_, index) => ({
      id: `t${index}`,
      name: 'run_command',
    }));
    const last = calls[calls.length - 1];
    const args = { purpose: 'Water the beds', command: 'water' };
    const ended = calls.slice(0, -1).flatMap((call) => [
      { type: 'tool_start', ...call, args },
      { type: 'tool_end', ...call, isError: false },
    ]);
    const working = [
      { type: 'assistant_start' },
      { type: 'thinking', delta: 'Dry beds first.' },
      ...ended,
      { type: 'tool_start', ...last, args },
    ].map((event, index) => ({ seq: index + 1, event }));
    let finish: () => void = () => undefined;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const server = instance([chat], {
      r1: (after) =>
        after < working.length
          ? sse(working)
          : finished.then(() => {
              chat.activeRun = undefined;
              chat.activity = 'idle';
              chat.runs = [
                {
                  ...run,
                  status: 'completed',
                  completedAt: new Date(began + 72_000).toISOString(),
                },
              ];
              chat.messages = [
                ...asked,
                {
                  role: 'assistant',
                  content: [
                    { type: 'thinking', thinking: 'Dry beds first.' },
                    ...calls.map((call) => ({
                      type: 'toolCall',
                      ...call,
                      arguments: args,
                    })),
                  ],
                },
                ...calls.map((call) => ({
                  role: 'toolResult',
                  toolCallId: call.id,
                  isError: false,
                  content: [{ type: 'text', text: 'every bed' }],
                })),
                {
                  role: 'assistant',
                  content: [{ type: 'text', text: 'All watered.' }],
                },
              ];
              return sse(
                [
                  { type: 'tool_end', ...last, isError: false },
                  { type: 'text', delta: 'All watered.' },
                  { type: 'done' },
                ].map((event, index) => ({
                  seq: working.length + index + 1,
                  event,
                })),
              );
            }),
    });
    const app = await open('./main.tsx', {
      platform,
      network: server.network,
      host: host(),
      clock: {},
    });
    await app.waitFor('text:Beds');
    await app.press('text:Beds');
    // Its name holds no time: it would be read out with each second.
    await app.waitFor('label:Working, Water the beds');
    const seconds = () =>
      Number(
        app
          .texts()
          .map((text) => /^Working for 1m (\d+)s$/.exec(text)?.[1])
          .find(Boolean) ?? Number.NaN,
      );
    const before = seconds();
    expect(before).toBeGreaterThanOrEqual(5);
    await app.clock?.runFor(2_000);
    expect(seconds() - before).toBe(2);
    expect(app.shows('label:Water the beds, water, running')).toBe(true);

    finish();
    const worked = 'label:Worked for 1m 12s, 30 steps';
    await app.waitUntil(() => app.shows(worked));
    await app.waitFor('text:All watered.');
    expect(app.shows('label:Water the beds, water')).toBe(false);
    // The end of the thread stays in view, for all that folded above it.
    const inThread = (what: string) => {
      const thread = app.layout('label:Chats')!;
      const row = app.layout(what);
      return (
        row !== null &&
        row.y >= thread.y &&
        row.y + row.height <= thread.y + thread.height
      );
    };
    await app.waitUntil(() => inThread('text:All watered.'));
    expect(inThread(worked)).toBe(true);
    // The line keeps its place as it opens there.
    const place = app.layout(worked)!.y;
    await app.press(worked);
    await app.waitFor('label:Water the beds, water');
    expect(app.layout(worked)!.y).toBe(place);
    // Its steps take more than the thread's height: they did fold.
    expect(inThread('text:All watered.')).toBe(false);
  });

for (const platform of ['web', 'macos', 'ios', 'android'] as const)
  test(`${platform}: a compaction is a step that says how much there was and what it kept`, async () => {
    const run = {
      id: 'r1',
      status: 'completed',
      startedAt: at(5),
      completedAt: at(6),
      userTurn: 0,
    };
    const chat: Chat = {
      id: 'c1',
      title: 'Beds',
      updatedAt: at(6),
      runs: [run],
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Water the beds.' }] },
        {
          role: 'compactionSummary',
          summary: 'Two beds, both dry.',
          tokensBefore: 182_400,
        },
        { role: 'assistant', content: [{ type: 'text', text: 'Watered.' }] },
      ],
    };
    const app = await open('./main.tsx', {
      platform,
      network: instance([chat]).network,
      host: host(),
    });
    await app.waitFor('text:Beds');
    await app.press('text:Beds');
    await app.press('label:/^Worked for 1m 0s, 1 step$/');
    await app.waitFor('text:~182K tokens');
    expect(app.shows('text:Two beds, both dry.')).toBe(false);
    await app.press('text:~182K tokens');
    await app.waitFor('text:Two beds, both dry.');
  });

for (const before of ['nothing', 'a command'] as const)
  test(`a compaction after ${before} says so while it goes on`, async () => {
    const run = { id: 'r1', status: 'running', startedAt: at(5), userTurn: 0 };
    const chat: Chat = {
      id: 'c1',
      title: 'Seed swap',
      updatedAt: at(5),
      activity: 'working',
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Water the beds.' }] },
      ],
      activeRun: run,
      runs: [run],
    };
    const call = { id: 't1', name: 'run_command' };
    const args = { purpose: 'Water the beds', command: 'water' };
    const stages = [
      before === 'nothing'
        ? []
        : [
            { type: 'assistant_start' },
            { type: 'tool_start', ...call, args },
            { type: 'tool_end', ...call, isError: false },
          ],
      [
        {
          type: 'compact',
          reason: 'threshold',
          phase: 'start',
          tokensBefore: 182_400,
        },
      ],
      [
        {
          type: 'compact',
          reason: 'threshold',
          phase: 'done',
          tokensAfter: 41_000,
        },
      ],
    ];
    const events = stages.flat().map((event, index) => ({
      seq: index + 1,
      event,
    }));
    /** How many events went out by the end of each stage. */
    const ends = stages.map((_, index) => stages.slice(0, index + 1).flat());
    const next: (() => void)[] = [];
    const gates = stages.map((_, index) =>
      index === 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            next[index] = resolve;
          }),
    );
    let stage = 0;
    const app = await open('./main.tsx', {
      platform: 'web',
      width: 1100,
      height: 760,
      network: instance([chat], {
        r1: async (after) => {
          const now = stage;
          stage += 1;
          await (gates[now] ?? new Promise(() => undefined));
          return sse(
            events.slice(0, ends[now].length).filter(({ seq }) => seq > after),
          );
        },
      }).network,
      host: host(),
    });
    await openChat(app);
    // What it says until then, in the place the compaction takes.
    await app.waitFor('text:Thinking');
    next[1]();
    await app.waitFor('text:~182K tokens');
    expect(app.shows('text:Thinking')).toBe(false);
    next[2]();
    await app.waitFor('text:~182K → ~41K tokens');
  });

test('a long message of the user shows in part, and stays open once opened', async () => {
  const chat = quietChat();
  const long = Array.from({ length: 24 }, (_, bed) => `Bed ${bed}`).join('\n');
  chat.messages = [
    ...Array.from({ length: 60 }, (_, index) => ({
      role: 'user',
      content: [{ type: 'text', text: `Note ${index}` }],
    })),
    { role: 'user', content: [{ type: 'text', text: long }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Swapped.' }] },
  ];
  const app = await open('./main.tsx', {
    platform: 'ios',
    network: instance([chat]).network,
    host: host(),
  });
  await openChat(app);
  await app.press('label:Expand message');
  await app.waitFor('label:Collapse message');
  // Far away its row goes; made again, it is as the user left it.
  await app.scroll('label:Chats', -4000);
  await app.waitFor('text:Note 0');
  await app.waitUntil(() => app.layout('label:Collapse message') === null);
  await app.scroll('label:Chats', 4000);
  await app.waitFor('text:Swapped.');
  await app.waitFor('label:Collapse message');
  expect(app.shows('label:Expand message')).toBe(false);
});

/** A chat of some notes, and a reply whose one step prints a lot. */
const watered = (notes: number): Chat => ({
  id: 'c1',
  title: 'Beds',
  updatedAt: at(5),
  messages: [
    ...Array.from({ length: notes }, (_, index) => ({
      role: 'user',
      content: [{ type: 'text', text: `Note ${index}` }],
    })),
    {
      role: 'assistant',
      content: [
        {
          type: 'toolCall',
          id: 't1',
          name: 'run_command',
          arguments: { purpose: 'Water the beds', command: 'water' },
        },
      ],
    },
    {
      role: 'toolResult',
      toolCallId: 't1',
      isError: false,
      content: [{ type: 'text', text: 'bed\n'.repeat(200) }],
    },
  ],
});

for (const platform of ['ios', 'macos'] as const)
  for (const notes of [1, 30])
    test(`${platform}: a step opened under ${notes} notes opens downward`, async () => {
      const app = await open('./main.tsx', {
        platform,
        ...(platform === 'macos' ? { width: 1100, height: 760 } : {}),
        network: instance([watered(notes)]).network,
        host: host(),
      });
      await app.waitFor('text:Beds');
      await app.press('text:Beds');
      const step = 'label:Water the beds, water';
      const line = 'label:Worked, 1 step';
      await app.waitFor(line);
      const place = app.layout(line)!.y;
      await app.press(line);
      await app.waitFor(step);
      expect(app.layout(line)!.y).toBe(place);
      const before = app.layout(step)!.y;
      // Again, for what the first time leaves behind.
      for (let round = 0; round < 2; round += 1) {
        await app.press(step);
        await app.waitFor('text:Output');
        expect(app.layout(step)!.y).toBe(before);
        await app.press(step);
        await app.waitUntil(() => !app.shows('text:Output'));
        expect(app.layout(step)!.y).toBe(before);
      }
    });

test('a short thread lets go of the blank space scrolled out of view', async () => {
  const app = await open('./main.tsx', {
    platform: 'ios',
    network: instance([watered(1)]).network,
    host: host(),
  });
  await app.waitFor('text:Beds');
  await app.press('text:Beds');
  const step = 'label:Water the beds, water';
  await app.waitFor('label:Worked, 1 step');
  await app.press('label:Worked, 1 step');
  await app.waitFor(step);
  await app.press(step);
  await app.waitFor('text:Output');
  const top = app.layout('label:Chats')!.y;
  expect(app.layout('text:Note 0')!.y).toBeGreaterThan(top + 200);
  await app.scroll('label:Chats', 2000);
  await app.wait(300);
  // What is left fits, and starts at the top.
  expect(app.shows('text:Request')).toBe(true);
  expect(app.layout('text:Note 0')!.y).toBeLessThan(top + 60);
});

test('a message that only mentions an App is not sent, nor saved in the tray', async () => {
  const chat = {
    ...quietChat(),
    providerId: 'p1',
    modelId: 'm1',
    pending: {
      messages: [
        {
          ...waiting('p1', '@Seed Shelf'),
          content: [
            { type: 'app', id: 'app1', name: 'Seed Shelf', slug: 'seeds' },
          ],
        },
      ],
    },
  };
  const server = chatServer(
    chat,
    { r2: () => sse([{ seq: 1, event: { type: 'done' } }]) },
    {
      [LIST_APPS]: () => ({ body: APPS }),
      'POST /api/agent/runs': () => ({
        body: { runId: 'r2', startedAt: at(6), userTurn: 1 },
      }),
    },
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  await openChat(app);
  await app.waitFor('text:Swapped.');
  await app.type('label:Message', '@water');
  await app.waitFor('text:Watering plan');
  await app.submit('label:Message');
  expect(app.value('label:Message')).toBe('@Watering plan ');
  expect(app.enabled('label:Send')).toBe(false);
  await app.submit('label:Message');
  await app.type('label:Message', 'today');
  await app.submit('label:Message');
  await app.waitUntil(() => runStarts(app).length > 0);
  expect(runStarts(app).map((start) => start.content)).toEqual([
    [
      { type: 'app', id: 'app2', name: 'Watering plan', slug: 'watering' },
      { type: 'text', text: ' today' },
    ],
  ]);
  await app.press('label:Message actions');
  await app.press('text:Edit message');
  expect(app.value('label:Message text')).toBe('@Seed Shelf');
  expect(app.enabled('label:Save')).toBe(false);
  await app.type('label:Message text', ' now');
  expect(app.enabled('label:Save')).toBe(true);
});

test('after a refused level the picker shows the level the chat will run with', async () => {
  const chat = {
    ...quietChat(),
    providerId: 'p1',
    modelId: 'm1',
    thinkingLevel: 'high',
  };
  const server = chatServer(
    chat,
    {},
    {
      'POST /api/agent/runs': () => ({
        status: 400,
        headers: { 'hatch-error-code': 'agent.thinkingLevelUnsupported' },
        body: 'No such level.',
      }),
    },
    {
      providers: [
        {
          id: 'p1',
          name: 'Open Lab',
          models: [
            {
              modelId: 'm1',
              name: 'Sprout',
              thinkingLevels: ['low', 'high', 'max'],
              defaultThinkingLevel: 'low',
            },
          ],
        },
      ],
      defaultModel: { providerId: 'p1', modelId: 'm1' },
    },
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  await openChat(app);
  await app.waitFor('label:Sprout · High');
  await app.press('label:Sprout · High');
  await app.press('label:Thinking, High');
  await app.press('label:Max');
  await app.waitFor('label:Sprout · Max');
  await app.type('label:Message', 'One');
  await app.submit('label:Message');
  await app.waitUntil(() => runStarts(app).length === 1);
  await app.waitUntil(() => !app.shows('label:Sprout · Max'));
  // The next message names no level, so the chat's own applies.
  expect(app.shows('label:Sprout · High')).toBe(true);
  await app.waitUntil(() => app.enabled('label:Send'));
  await app.submit('label:Message');
  await app.waitUntil(() => runStarts(app).length === 2);
  expect('thinkingLevel' in runStarts(app)[1]).toBe(false);
});

test('a message sent again is the same one after its App was renamed', async () => {
  const chat = { ...quietChat(), providerId: 'p1', modelId: 'm1' };
  let slug = 'watering';
  const server = chatServer(
    chat,
    {},
    {
      [LIST_APPS]: () => ({
        body: { resources: [{ id: 'app2', slug, name: 'Watering plan' }] },
      }),
      'POST /api/agent/runs': () => ({
        status: 400,
        body: { code: 'invalid_argument' },
      }),
    },
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  await openChat(app);
  await app.waitFor('text:Swapped.');
  await app.type('label:Message', '@water');
  await app.waitFor('text:Watering plan');
  await app.submit('label:Message');
  await app.type('label:Message', 'today');
  await app.submit('label:Message');
  await app.waitUntil(() => runStarts(app).length === 1);
  await app.waitUntil(() => app.enabled('label:Send'));
  // Looking an App up reads the list again, with the new address.
  slug = 'irrigation';
  await app.type('label:Message', ' @');
  await app.waitFor('text:/irrigation');
  await app.keyboard.press('backspace');
  await app.keyboard.press('backspace');
  expect(app.value('label:Message')).toBe('@Watering plan today');
  await app.submit('label:Message');
  await app.waitUntil(() => runStarts(app).length === 2);
  expect(runStarts(app)[1]).toEqual(runStarts(app)[0]);
});

test('keeps what is not sent in each chat while the user is in another', async () => {
  const photo = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 3]);
  const other = {
    ...quietChat(),
    id: 'c2',
    title: 'Compost',
    updatedAt: at(4),
  };
  const server = instance([quietChat(), other]);
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  app.onPick(() => [{ name: 'leaf.png', type: 'image/png', data: photo }]);
  await openChat(app);
  await app.waitFor('text:Swapped.');
  await app.press('label:Attach');
  await app.press('text:Photos');
  await app.waitFor('text:leaf.png');
  await app.type('label:Message', 'Half a thought');
  await app.press('text:Compost');
  await app.waitUntil(() => app.value('label:Message') === '');
  expect(app.shows('text:leaf.png')).toBe(false);
  await openChat(app);
  await app.waitFor('text:leaf.png');
  expect(app.value('label:Message')).toBe('Half a thought');
  await app.press('label:Send');
  await app.waitUntil(() => runStarts(app).length === 1);
  expect(runStarts(app)[0]).toMatchObject({
    images: [
      { data: btoa(String.fromCharCode(...photo)), mimeType: 'image/png' },
    ],
  });
});

test('shows the picture sent with a message, and opens an App the chat built', async () => {
  const PIXEL =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const chat = {
    ...quietChat(),
    appIds: ['app2', 'app3', 'gone'],
    messages: [
      {
        role: 'user',
        content: [{ type: 'image', data: PIXEL, mimeType: 'image/png' }],
      },
      { role: 'assistant', content: [{ type: 'text', text: 'Swapped.' }] },
    ],
  };
  // One the chat worked on is archived: nothing to open.
  const old = { id: 'app3', slug: 'old', name: 'Old plot', status: 'archived' };
  const server = chatServer(
    chat,
    {},
    { [LIST_APPS]: () => ({ body: { resources: [...APPS.resources, old] } }) },
  );
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
  });
  await openChat(app);
  await app.waitFor('label:Image');
  await app.waitFor('text:Worked on in this chat');
  expect(app.count('text:Worked on in this chat')).toBe(1);
  await app.press('text:Watering plan');
  await app.waitFor('text:Watering plan is not deployed yet');
});

/** An instance that makes chats: `made`, and what each started run holds. */
function makesChats(
  answers: StubResponse[],
  routes: Parameters<typeof chatServer>[2] = {},
  /** What storing a file answers first. */
  puts: StubResponse[] = [],
) {
  const chats: Chat[] = [quietChat()];
  const made: string[] = [];
  /** The chat each file went to. */
  const stored = new Map<string, string>();
  const server = instance(
    chats,
    {},
    () => answers.shift() ?? started(`r${made.length}`),
  );
  const post = server.network?.[`POST ${ORIGIN}/*`] as (
    request: StubRequest,
  ) => StubResponse | Promise<StubResponse>;
  return {
    chats,
    made,
    network: {
      ...server.network,
      [`POST ${ORIGIN}/*`]: (request: StubRequest) => {
        const route = routes[`POST ${request.url.slice(ORIGIN.length)}`];
        if (route) return route(JSON.parse(request.body || '{}'));
        if (!request.url.endsWith('/CreateSession')) return post(request);
        const id = `n${made.length + 1}`;
        made.push(id);
        chats.unshift({ id, title: '', updatedAt: at(9), messages: [] });
        return { body: { id } };
      },
      [`PUT ${ORIGIN}/*`]: (request: StubRequest) => {
        const [session, , id] = request.url.split('/').slice(-3);
        const answer = puts.shift();
        if (answer) return answer;
        // One upload belongs to one chat.
        if ((stored.get(id) ?? session) !== session)
          return { status: 409, body: { error: 'Already in use.' } };
        stored.set(id, session);
        return {
          body: {
            attachment: { id, name: 'beds.csv', mimeType: 'text/csv', size: 3 },
          },
        };
      },
    },
  };
}

const desktop = { platform: 'macos', width: 1100, height: 760 } as const;

test('makes a new chat with its first message, and once', async () => {
  const server = makesChats([
    { status: 503, body: { code: 'unavailable' } },
    { status: 503, body: { code: 'unavailable' } },
  ]);
  const app = await open('./main.tsx', {
    ...desktop,
    host: host(),
    network: server.network,
  });
  // Beside the list, where no chat is open.
  await app.waitFor('text:What do you want to build?');
  await app.press('text:A daily habit tracker');
  expect(app.value('label:Message')).toBe('A daily habit tracker');
  await openChat(app);
  await app.waitFor('text:Swapped.');
  await app.press('label:New chat');
  // What was written waits; a chat that is only looked at is not made.
  await app.waitUntil(
    () => app.value('label:Message') === 'A daily habit tracker',
  );
  expect(server.made).toEqual([]);

  // Nobody knows whether it arrived: it goes again, as the same message.
  await app.press('label:Send');
  await app.waitFor('text:Could not start a chat');
  expect(app.value('label:Message')).toBe('A daily habit tracker');
  await app.press('label:Send');
  await app.waitFor('text:Describe an app to build');
  expect(server.made).toEqual(['n1']);
  const sends = runStarts(app);
  expect(sends).toHaveLength(3);
  expect(new Set(sends.map((send) => send.clientMessageId)).size).toBe(1);
  expect(sends[2]).toMatchObject({
    sessionId: 'n1',
    content: [{ type: 'text', text: 'A daily habit tracker' }],
  });
  // The next one starts empty.
  await app.press('label:New chat');
  await app.waitUntil(() => app.value('label:Message') === '');
});

test('makes another chat once the one of a failed start is opened', async () => {
  const server = makesChats([
    { status: 503, body: { code: 'unavailable' } },
    { status: 503, body: { code: 'unavailable' } },
  ]);
  const app = await open('./main.tsx', {
    ...desktop,
    host: host(),
    network: server.network,
    clock: {},
  });
  await startChat(app);
  await app.waitFor('text:Could not start a chat');
  await app.clock?.runFor(10_000);
  await app.waitFor('text:New chat');
  // The user made it, and it says nothing yet.
  expect(unreadCount(app)).toBe(0);
  await app.press('text:New chat');
  await app.waitFor('text:Describe an app to build');
  await app.press('label:New chat');
  await app.waitFor('text:What do you want to build?');
  await app.press('label:Send');
  await app.waitUntil(() => runStarts(app).length === 3);
  expect(server.made).toEqual(['n1', 'n2']);
  expect(runStarts(app)[2]).toMatchObject({ sessionId: 'n2' });
});

test('stores the files of a new chat once it is made', async () => {
  const server = makesChats([]);
  const app = await open('./main.tsx', {
    ...desktop,
    host: host(),
    network: server.network,
  });
  await app.press('label:New chat');
  app.onPick(() => [
    { name: 'beds.csv', type: 'text/csv', data: new Uint8Array([97, 44, 98]) },
  ]);
  await app.press('label:Attach');
  await app.press('text:Files');
  await app.waitFor('text:beds.csv');
  await app.type('label:Message', 'Plan these.');
  expect(server.made).toEqual([]);
  await app.press('label:Send');
  await app.waitUntil(() => runStarts(app).length === 1);
  const uploads = app
    .requests()
    .filter((request) => request.method === 'PUT')
    .map((request) => request.url);
  expect(uploads).toHaveLength(1);
  expect(uploads[0]).toContain('/api/agent/sessions/n1/attachments/');
  expect(runStarts(app)[0]).toMatchObject({
    sessionId: 'n1',
    attachmentIds: [uploads[0].split('/').at(-1)],
  });
});

test('stores the files of a failed start again for the next chat', async () => {
  const lost = { status: 503, body: { code: 'unavailable' } };
  const server = makesChats([lost, lost]);
  const app = await open('./main.tsx', {
    ...desktop,
    host: host(),
    network: server.network,
    clock: {},
  });
  await app.waitFor('text:What do you want to build?');
  app.onPick(() => [
    { name: 'beds.csv', type: 'text/csv', data: new Uint8Array([97, 44, 98]) },
  ]);
  await app.press('label:Attach');
  await app.press('text:Files');
  await app.waitFor('text:beds.csv');
  await app.type('label:Message', 'Plan these.');
  await app.press('label:Send');
  await app.waitFor('text:Could not start a chat');
  await app.clock?.runFor(10_000);
  // Opened, the chat it made is a page of its own.
  await app.waitFor('text:New chat');
  await app.press('text:New chat');
  await app.waitFor('text:Describe an app to build');
  await app.press('label:New chat');
  await app.waitFor('text:beds.csv');
  await app.press('label:Send');
  await app.waitUntil(() => runStarts(app).length === 3);
  const uploads = app
    .requests()
    .filter((request) => request.method === 'PUT')
    .map((request) => request.url.split('/'));
  expect(uploads.map((url) => url.at(-3))).toEqual(['n1', 'n2']);
  expect(runStarts(app)[2]).toMatchObject({
    sessionId: 'n2',
    attachmentIds: [uploads[1].at(-1)],
  });
});

test('leaves a file picked while a new chat is made to the next one', async () => {
  const server = makesChats([], {
    'POST /api/rpc/hatch.platform.v1.AgentService/CreateSession': () => {
      server.made.push('n1');
      server.chats.unshift({ id: 'n1', title: '', updatedAt: at(9) });
      return { body: { id: 'n1' }, delay: 1_000 };
    },
  });
  const app = await open('./main.tsx', {
    ...desktop,
    host: host(),
    network: server.network,
    clock: {},
  });
  await app.waitFor('text:Seed swap');
  app.clock?.pause();
  await startChat(app);
  await app.waitUntil(() => server.made.length === 1);
  app.onPick(() => [
    { name: 'beds.csv', type: 'text/csv', data: new Uint8Array([97, 44, 98]) },
  ]);
  await app.press('label:Attach');
  await app.press('text:Files');
  await app.waitFor('text:beds.csv');
  await app.clock?.runFor(1_000);
  await app.waitUntil(() => runStarts(app).length === 1);
  expect(runStarts(app)[0].attachmentIds).toEqual([]);
  await app.clock?.runFor(100);
  await app.press('label:New chat');
  await app.waitFor('text:beds.csv');
});

test('marks a first message that went after all as unread once it is answered', async () => {
  const lost = { status: 503, body: { code: 'unavailable' } };
  const server = makesChats([lost, lost]);
  const app = await open('./main.tsx', {
    ...desktop,
    host: host(),
    network: server.network,
    clock: {},
  });
  await startChat(app);
  await app.waitFor('text:Could not start a chat');
  await app.clock?.runFor(10_000);
  await app.waitFor('text:New chat');
  expect(unreadCount(app)).toBe(0);
  server.chats[0].messages = quietChat().messages;
  server.chats[0].updatedAt = at(12);
  await app.clock?.runFor(10_000);
  await app.waitUntil(() => unreadCount(app) === 1);
});

const pickBeds = async (app: App) => {
  app.onPick(() => [
    { name: 'beds.csv', type: 'text/csv', data: new Uint8Array([97, 44, 98]) },
  ]);
  await app.press('label:Attach');
  await app.press('text:Files');
  await app.waitFor('text:beds.csv');
};
const storedIn = (app: App) =>
  app
    .requests()
    .filter((request) => request.method === 'PUT')
    .map((request) => request.url.split('/').at(-3));

test('sends a file again that could not be stored with a first message', async () => {
  const server = makesChats([], {}, [
    { status: 503, body: { error: 'Unavailable.' } },
  ]);
  const app = await open('./main.tsx', {
    ...desktop,
    host: host(),
    network: server.network,
  });
  await app.waitFor('text:What do you want to build?');
  await pickBeds(app);
  await app.type('label:Message', 'Plan these.');
  await app.press('label:Send');
  await app.waitFor('text:Could not start a chat');
  expect(runStarts(app)).toEqual([]);
  await app.press('label:Send');
  await app.waitUntil(() => runStarts(app).length === 1);
  expect(storedIn(app)).toEqual(['n1', 'n1']);
  expect(runStarts(app)[0]).toMatchObject({ sessionId: 'n1' });
  expect(runStarts(app)[0].attachmentIds).toHaveLength(1);
});

test('makes another chat when the one of a failed start was deleted', async () => {
  const gone = { status: 404, body: { error: 'Not found.' } };
  const unavailable = { status: 503, body: { error: 'Unavailable.' } };
  const server = makesChats([], {}, [unavailable, gone]);
  const app = await open('./main.tsx', {
    ...desktop,
    host: host(),
    network: server.network,
  });
  await app.waitFor('text:What do you want to build?');
  await pickBeds(app);
  await app.type('label:Message', 'Plan these.');
  await app.press('label:Send');
  await app.waitFor('text:Could not start a chat');
  await app.press('label:Send');
  await app.waitUntil(() => storedIn(app).length === 2);
  await app.waitFor('text:Could not start a chat');
  await app.press('label:Send');
  await app.waitUntil(() => runStarts(app).length === 1);
  expect(storedIn(app)).toEqual(['n1', 'n1', 'n2']);
  expect(runStarts(app)[0]).toMatchObject({ sessionId: 'n2' });
});

test('leaves a chat to the user who opened it while its first message failed', async () => {
  const server = makesChats([], {}, [
    { status: 503, body: { error: 'Unavailable.' }, delay: 15_000 },
  ]);
  const app = await open('./main.tsx', {
    ...desktop,
    host: host(),
    network: server.network,
    clock: {},
  });
  await app.waitFor('text:What do you want to build?');
  await pickBeds(app);
  await app.type('label:Message', 'Plan these.');
  await app.press('label:Send');
  await app.waitUntil(() => storedIn(app).length === 1);
  await app.clock?.runFor(10_000);
  await app.press('text:New chat');
  await app.waitFor('text:Describe an app to build');
  await app.clock?.runFor(10_000);
  await app.press('label:New chat');
  await app.waitFor('text:Could not start a chat');
  expect(app.value('label:Message')).toBe('Plan these.');
  await app.press('label:Send');
  await app.waitUntil(() => runStarts(app).length === 1);
  expect(runStarts(app)[0]).toMatchObject({ sessionId: 'n2' });
});

test('opens a new chat after the one open before was deleted elsewhere', async () => {
  const server = makesChats([]);
  const app = await open('./main.tsx', {
    ...desktop,
    host: host(),
    network: server.network,
    clock: {},
  });
  await openChat(app);
  await app.waitFor('text:Swapped.');
  server.chats.splice(0);
  await app.clock?.runFor(10_000);
  await app.waitFor('text:What do you want to build?');
  await app.type('label:Message', 'A habit tracker');
  await app.press('label:Send');
  await app.waitUntil(() => runStarts(app).length === 1);
  await app.waitUntil(() => !app.shows('text:What do you want to build?'));
});

test('goes on sending a new chat the user left, and does not call them back', async () => {
  const server = makesChats([{ ...started(), delay: 1_000 }]);
  const app = await open('./main.tsx', {
    ...desktop,
    host: host(),
    network: server.network,
    clock: {},
  });
  await app.waitFor('text:Seed swap');
  app.clock?.pause();
  await startChat(app);
  await app.waitUntil(() => runStarts(app).length === 1);
  await openChat(app);
  await app.clock?.runFor(1_000);
  await app.clock?.runFor(100);
  await app.waitFor('text:Swapped.');
  await app.press('label:New chat');
  await app.waitUntil(() => app.value('label:Message') === '');
});

test('fills a new chat with what a link asks for, and sends nothing', async () => {
  const server = makesChats([], { [LIST_APPS]: () => ({ body: APPS }) });
  const app = await open('./main.tsx', {
    platform: 'android',
    width: 390,
    height: 844,
    host: linkHost(),
    network: server.network,
  });
  await app.waitFor('text:Agent');
  await app.host.send('hatch.host.link.open', {
    path: '/agent?prompt=Water+the%20beds%20%26+rest&appId=app2',
  });
  await app.waitUntil(
    () => app.value('label:Message') === '@Watering plan Water the beds & rest',
  );
  expect(server.made).toEqual([]);
  // The page covers the list: Android's back leads there.
  expect(app.shows('text:Seed swap')).toBe(false);
  await app.back();
  await app.waitFor('text:Seed swap');
  await app.press('label:New chat');
  await app.waitFor('label:Message');
  await app.press('label:Send');
  await app.waitUntil(() => runStarts(app).length === 1);
  expect(runStarts(app)[0]).toMatchObject({
    content: [
      { type: 'app', id: 'app2', name: 'Watering plan', slug: 'watering' },
      { type: 'text', text: ' Water the beds & rest' },
    ],
  });
  // An App the instance does not list is left out.
  await app.host.send('hatch.host.link.open', {
    path: '/agent?appId=gone&prompt=Add%20a%20chart',
  });
  await app.waitUntil(() => app.value('label:Message') === 'Add a chart');
});

test('mentions an archived App in a new chat when a link names it', async () => {
  const old = { id: 'app3', slug: 'old', name: 'Old plot', status: 'archived' };
  const server = makesChats([], {
    [LIST_APPS]: () => ({ body: { resources: [...APPS.resources, old] } }),
  });
  const app = await open('./main.tsx', {
    platform: 'android',
    width: 390,
    height: 844,
    host: linkHost(),
    network: server.network,
  });
  await app.waitFor('text:Agent');
  await app.host.send('hatch.host.link.open', {
    path: '/agent?appId=app3&prompt=Water',
  });
  await app.waitUntil(() => app.value('label:Message') === '@Old plot Water');
  await app.press('label:Send');
  await app.waitUntil(() => runStarts(app).length === 1);
  expect(runStarts(app)[0]).toMatchObject({
    content: [
      { type: 'app', id: 'app3', name: 'Old plot', slug: 'old' },
      { type: 'text', text: ' Water' },
    ],
  });
});

test('keeps what the user wrote when a link asks for a new chat', async () => {
  const lost = { status: 503, body: { code: 'unavailable' }, delay: 1_000 };
  const server = makesChats([lost, lost], {
    [LIST_APPS]: () => ({ body: APPS }),
  });
  const app = await open('./main.tsx', {
    ...desktop,
    host: linkHost(),
    network: server.network,
    clock: {},
  });
  await app.waitFor('text:Agent');
  const follow = async (path: string) => {
    await app.host.send('hatch.host.link.open', { path });
    await app.waitFor('label:Message');
    await app.clock?.runFor(100);
  };
  const message = () => app.value('label:Message');
  await follow('/agent?prompt=Add%20a%20chart');
  // Nobody wrote it: the next link has its own.
  await follow('/agent?appId=app2');
  await app.waitUntil(() => message() === '@Watering plan ');
  await app.type('label:Message', 'Water it daily');
  const written = '@Watering plan Water it daily';
  for (const query of ['appId=app2', 'appId=gone', 'prompt=Add%20a%20chart']) {
    await follow(`/agent?${query}`);
    expect(message()).toBe(written);
  }
  await app.press('label:Send');
  await app.waitUntil(() => runStarts(app).length === 1);
  await follow('/agent?prompt=Add%20a%20chart');
  await app.clock?.runFor(5_000);
  await app.waitFor('text:Could not start a chat');
  expect(message()).toBe(written);
});

test('starts a new chat from a link in a chat', async () => {
  const server = makesChats([], { [LIST_APPS]: () => ({ body: APPS }) });
  server.chats[0].messages = [
    {
      role: 'assistant',
      content: [
        {
          type: 'text',
          text: 'Or [start over](/agent?appId=app2&prompt=Again).',
        },
      ],
    },
  ];
  const app = await open('./main.tsx', {
    ...desktop,
    host: linkHost(),
    network: server.network,
  });
  await app.press('text:Agent');
  await openChat(app);
  await app.press('text:start over');
  await app.waitUntil(
    () =>
      app.shows('label:Message') &&
      app.value('label:Message') === '@Watering plan Again',
  );
  expect(
    app.host.calls().filter((call) => call.name === 'hatch.host.url.open'),
  ).toEqual([]);
});

test('leads to the providers while the instance has no model, and starts a chat once one is on', async () => {
  let enabled = false;
  const server = makesChats([], {
    'POST /api/rpc/hatch.platform.v1.AgentService/GetModelCatalog': () => ({
      body: enabled
        ? {
            providers: [{ id: 'p1', models: [{ modelId: 'm1' }] }],
            defaultModel: { providerId: 'p1', modelId: 'm1' },
          }
        : { providers: [] },
    }),
    'POST /api/rpc/hatch.platform.v1.ProviderService/ListProviders': () => ({
      body: { providers: [{ id: 'p1', name: 'Router', enabled }] },
    }),
    'POST /api/rpc/hatch.platform.v1.ProviderService/UpdateProvider': () => {
      enabled = true;
      return { body: {} };
    },
  });
  // The clock stands still, so no later read of the models helps.
  const app = await open('./main.tsx', {
    ...desktop,
    host: host(),
    network: server.network,
    clock: {},
  });
  await app.waitFor('text:Connect an AI provider to start');
  expect(app.shows('label:Message')).toBe(false);
  await app.press('label:Go to Settings');
  await app.press('label:Use Router');
  await app.waitUntil(() => enabled);
  await app.press('label:Agent');
  await app.waitFor('label:Message');
  expect(app.shows('text:Connect an AI provider to start')).toBe(false);
});

test('starts a chat once a page of the web gave the instance a model', async () => {
  let catalog: object = { providers: [] };
  const server = makesChats([], {
    'POST /api/rpc/hatch.platform.v1.AgentService/GetModelCatalog': () => ({
      body: catalog,
    }),
    'POST /api/rpc/hatch.platform.v1.AppService/GetApp': () => ({
      body: { resource: { id: 'a1', slug: 'garden', name: 'Garden' } },
    }),
  });
  const { handlers, params } = host();
  // The clock stands still, so no later read of the models helps.
  const app = await open('./main.tsx', {
    ...desktop,
    host: {
      handlers: {
        ...handlers,
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Test host', version: '1.7.0', platform: 'macos' },
          capabilities: [
            'url.open',
            'links',
            'apps.open',
            'apps.close',
            'apps.attach',
            'pages',
          ],
        },
        'hatch.host.apps.open': { sessionId: 's1', presentation: 'embedded' },
        'hatch.host.apps.attach': { attached: true },
        'hatch.host.apps.close': {},
      },
      params,
    },
    network: server.network,
    clock: {},
  });
  await app.waitFor('text:Connect an AI provider to start');
  // From a page of the web the user can get to its page of the providers.
  await app.host.send('hatch.host.link.open', { path: '/passkeys/add' });
  await app.waitUntil(() =>
    app.host.calls().some((call) => call.name === 'hatch.host.apps.attach'),
  );
  catalog = {
    providers: [{ id: 'p1', models: [{ modelId: 'm1' }] }],
    defaultModel: { providerId: 'p1', modelId: 'm1' },
  };
  await app.press('label:Back');
  await app.press('label:Agent');
  await app.waitFor('label:Message');
  expect(app.shows('text:Connect an AI provider to start')).toBe(false);
});

test('starts a chat once a model was added elsewhere', async () => {
  let catalog: object = { providers: [] };
  const server = makesChats([], {
    'POST /api/rpc/hatch.platform.v1.AgentService/GetModelCatalog': () => ({
      body: catalog,
    }),
  });
  const app = await open('./main.tsx', {
    ...desktop,
    host: host(),
    network: server.network,
    clock: {},
  });
  await app.waitFor('text:Connect an AI provider to start');
  catalog = {
    providers: [{ id: 'p1', models: [{ modelId: 'm1' }] }],
    defaultModel: { providerId: 'p1', modelId: 'm1' },
  };
  await app.clock?.runFor(10_000);
  await app.waitFor('label:Message');
});

test('starts a chat with the Agent from the Apps', async () => {
  const server = makesChats([]);
  const app = await open('./main.tsx', {
    ...desktop,
    host: host(),
    network: server.network,
  });
  await openChat(app);
  await app.waitFor('text:Swapped.');
  await app.press('label:Apps');
  await app.press('label:New App');
  // Never in the chat that was open: what is typed would go there.
  await app.waitFor('text:What do you want to build?');
  expect(app.shows('text:Swapped.')).toBe(false);
  expect(server.made).toEqual([]);
});

for (const [chosen, other] of [
  ['steer', 'queue'],
  ['queue', 'steer'],
] as const)
  test(`Command+Return sends the other way than "${chosen}" while the Agent works`, async () => {
    const user = { role: 'user', content: [{ type: 'text', text: 'Sort.' }] };
    const tray: { messages: ReturnType<typeof waiting>[] } = { messages: [] };
    const run = {
      id: 'r1',
      status: 'running',
      startedAt: at(5),
      userTurn: 0,
    } as const;
    const chat: Chat & { pending: typeof tray } = {
      id: 'c1',
      title: 'Seed swap',
      updatedAt: at(5),
      activity: 'working',
      providerId: 'p1',
      modelId: 'm1',
      messages: [user],
      activeRun: run,
      runs: [run],
      pending: tray,
    };
    const PENDING = '/api/agent/sessions/c1/pending';
    let refuse = true;
    const server = chatServer(
      chat,
      {
        r1: (after) =>
          sse(
            after < 1
              ? [{ seq: 1, event: { type: 'text', delta: 'Sorting.' } }]
              : [],
          ),
      },
      {
        'POST /api/rpc/hatch.platform.v1.PreferenceService/GetAgentPreferences':
          () => ({ body: { preferences: { messageMode: chosen } } }),
        [`POST ${PENDING}`]: (body) => {
          if (refuse) {
            refuse = false;
            return { status: 400, body: { code: 'invalid_argument' } };
          }
          const [{ text }] = body.content as { text: string }[];
          tray.messages.push(waiting(`p${tray.messages.length}`, text));
          return { body: { pending: tray, startedRunId: null } };
        },
      },
    );
    const app = await open('./main.tsx', {
      platform: 'macos',
      width: 1100,
      height: 760,
      network: server.network,
      host: host(),
    });
    await openChat(app);
    await app.waitUntil(() =>
      app.texts().some((text) => text.startsWith('Sorting.')),
    );
    const sent = () => requestsTo(app, 'POST', PENDING);
    await app.type('label:Message', 'Water them.');
    await app.keyboard.press('mod+enter');
    await app.waitUntil(() => sent().length === 1);
    // Refused: the draft stays, and Return sends it the user's own way.
    await app.waitUntil(() => app.enabled('label:Send'));
    expect(app.value('label:Message')).toBe('Water them.');
    await app.submit('label:Message');
    await app.waitUntil(() => app.value('label:Message') === '');
    await app.type('label:Message', 'Then rest.');
    await app.keyboard.press('mod+enter');
    await app.waitUntil(() => app.value('label:Message') === '');
    expect(sent().map((body) => body.mode)).toEqual([other, undefined, other]);
  });

test('finds a model by its name, and leads to the page of the models', async () => {
  const chat = { ...quietChat(), providerId: 'p1', modelId: 'm1' };
  const server = chatServer(
    chat,
    {},
    {},
    {
      providers: [
        {
          id: 'p1',
          name: 'Open Lab',
          models: [
            { modelId: 'm1', name: 'Sprout' },
            { modelId: 'm2', name: 'Bloom' },
          ],
        },
      ],
      defaultModel: { providerId: 'p1', modelId: 'm1' },
    },
  );
  const app = await open('./main.tsx', {
    ...desktop,
    host: host(),
    network: server.network,
  });
  await openChat(app);
  await app.press('label:Sprout');
  await app.type('label:Search models', 'blo');
  await app.waitUntil(() => !app.shows('text:Open Lab · Sprout'));
  await app.type('label:Search models', 'x');
  await app.waitFor('text:No matching models');
  await app.clear('label:Search models');
  await app.type('label:Search models', 'lab bloom');
  await app.keyboard.press('down');
  await app.keyboard.press('enter');
  await app.waitFor('label:Bloom');
  await app.press('label:Bloom');
  await app.press('text:Manage models');
  await app.waitFor('text:AI Providers');
});

test('the menu of the models follows a change of the language', async () => {
  const model = { providerId: 'p1', modelId: 'm1' };
  const server = chatServer(
    { ...quietChat(), ...model },
    {},
    {},
    {
      providers: [
        {
          id: 'p1',
          name: 'Open Lab',
          models: [{ modelId: 'm1', name: 'Sprout' }],
        },
      ],
      defaultModel: model,
    },
  );
  const app = await open('./main.tsx', {
    ...desktop,
    host: host(),
    network: server.network,
  });
  await openChat(app);
  await app.waitFor('label:Sprout');
  await app.setLocaleSettings({ languages: ['zh-Hans-CN'] });
  await app.waitFor('label:发送');
  await app.press('label:Sprout');
  await app.waitFor('label:搜索模型');
  expect(app.shows('text:管理模型')).toBe(true);
});

test('Command+Return sends the other way while a retry is starting too', async () => {
  const PENDING = '/api/agent/sessions/c1/pending';
  const tray: { messages: ReturnType<typeof waiting>[] } = { messages: [] };
  const chat = {
    ...quietChat(),
    providerId: 'p1',
    modelId: 'm1',
    pending: tray,
    runs: [
      {
        id: 'r1',
        status: 'failed',
        startedAt: at(5),
        userTurn: 0,
        error: 'The provider is overloaded.',
      } as const,
    ],
    retry: { runId: 'r1', attempt: 1, maxAttempts: 3 },
  };
  const server = chatServer(
    chat,
    {},
    {
      'POST /api/agent/runs': () => ({
        delay: 60_000,
        body: { runId: 'r2', startedAt: at(6), userTurn: 0 },
      }),
      'POST /api/rpc/hatch.platform.v1.PreferenceService/GetAgentPreferences':
        () => ({ body: { preferences: { messageMode: 'steer' } } }),
      [`POST ${PENDING}`]: () => {
        tray.messages.push(waiting('p1', 'Water them.'));
        return { body: { pending: tray, startedRunId: null } };
      },
    },
    THREE_MODELS,
  );
  const app = await open('./main.tsx', {
    ...desktop,
    host: host(),
    network: server.network,
    clock: {},
  });
  await openChat(app);
  await app.press('text:Retry');
  await app.waitUntil(() => runStarts(app).length === 1);
  await app.type('label:Message', 'Water them.');
  await app.keyboard.press('mod+enter');
  await app.waitUntil(() => requestsTo(app, 'POST', PENDING).length === 1);
  expect(requestsTo(app, 'POST', PENDING)[0]).toMatchObject({ mode: 'queue' });
});

test('the send button names the way a message goes after the user changes it', async () => {
  let messageMode = 'steer';
  const run = {
    id: 'r1',
    status: 'running',
    startedAt: at(5),
    userTurn: 0,
  } as const;
  const server = chatServer(
    { ...quietChat(), activity: 'working', activeRun: run, runs: [run] },
    { r1: () => sse([]) },
    {
      'POST /api/rpc/hatch.platform.v1.PreferenceService/GetAgentPreferences':
        () => ({ body: { preferences: { messageMode } } }),
      'POST /api/rpc/hatch.platform.v1.PreferenceService/UpdateAgentPreferences':
        (body) => {
          messageMode = String(body.messageMode);
          return { body: { preferences: { messageMode } } };
        },
    },
  );
  const app = await open('./main.tsx', {
    ...desktop,
    host: host(),
    network: server.network,
  });
  await openChat(app);
  await app.type('label:Message', 'Water them.');
  await app.hover('label:Send');
  await app.waitFor('text:/to queue as the next message/');
  await app.press('text:Me');
  await app.press('text:Steer');
  await app.press('text:Queue');
  await app.waitUntil(() => messageMode === 'queue');
  await app.press('text:Agent');
  await app.hover('label:Message');
  await app.hover('label:Send');
  await app.waitFor('text:/to steer/');
});

test('Return saves a waiting message whose words are only a mention, when it has a photo', async () => {
  const photo = {
    ...waiting('p1', 'Water them.'),
    images: [{ mimeType: 'image/png' }],
  };
  const tray = { paused: false, messages: [photo] };
  const chat = { ...quietChat(), pending: tray };
  const PATCH = '/api/agent/sessions/c1/pending/p1';
  const server = chatServer(
    chat,
    {},
    {
      [LIST_APPS]: () => ({ body: APPS }),
      [`PATCH ${PATCH}`]: () => ({ body: { pending: tray } }),
    },
  );
  const app = await open('./main.tsx', {
    ...desktop,
    host: host(),
    network: server.network,
  });
  await openChat(app);
  await app.press('label:Message actions');
  await app.press('text:Edit message');
  await app.clear('label:Message text');
  await app.type('label:Message text', '@Seed');
  await app.waitFor('text:/^Seed Shelf/');
  await app.keyboard.press('enter');
  await app.waitUntil(() => app.value('label:Message text') === '@Seed Shelf ');
  await app.keyboard.press('enter');
  await app.waitUntil(() => requestsTo(app, 'PATCH', PATCH).length === 1);
});
