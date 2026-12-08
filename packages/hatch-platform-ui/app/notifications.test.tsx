/**
 * The Notifications section of the built-in bundle (`main.tsx`) against an
 * instance stubbed here, with invented notifications shaped as the
 * instance sends them: the stream with its unread marker and badge, cards
 * and reply forms answered from here, an edit redrawing a card while a
 * reload keeps a draft, reading through the newest, deleting, a link
 * opening an App, push settings through `hatch.host.push.*` (1.3) and the
 * notification of a push the user opened.
 */
import { expect, open, test } from 'nsh/test';
import type { App, OpenOptions, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';
const USER = { id: 'u1', name: 'Avery Example', email: null };
const GARDEN = { sourceType: 'channel', sourceId: 'ch1', sourceName: 'Garden' };

const at = (minute: number) =>
  new Date(Date.UTC(2026, 11, 7, 9, minute)).toISOString();

type Item = Record<string, unknown> & { id: string; activityAt: string };

/** The water card, asking its question inline. */
function card(title = 'Bed 2 soil moisture is 11%'): string {
  return JSON.stringify({
    type: 'Card',
    props: {
      flag: 'Urgent',
      icon: 'alert',
      tone: 'warning',
      status: 'Dry soil',
    },
    children: [
      { type: 'Title', children: [title] },
      {
        type: 'Choice',
        props: { id: 'slot', label: 'When should I water?', required: true },
        children: [
          {
            type: 'Option',
            props: {
              id: 'now',
              'then-status': 'Watering',
              'then-tone': 'working',
            },
            children: ['Now'],
          },
          { type: 'Option', props: { id: 'dusk' }, children: ['At dusk'] },
        ],
      },
      {
        type: 'Input',
        props: { id: 'note', label: 'Note for the gardener' },
      },
      {
        type: 'Row',
        props: { justify: 'end' },
        children: [{ type: 'Submit', children: ['Confirm'] }],
      },
    ],
  });
}

const CARD_REPLY = {
  fields: [
    {
      id: 'slot',
      type: 'single',
      label: 'When should I water?',
      required: true,
      options: [
        { id: 'now', label: 'Now' },
        { id: 'dusk', label: 'At dusk' },
      ],
    },
    {
      id: 'note',
      type: 'text',
      label: 'Note for the gardener',
      required: false,
    },
  ],
  submitLabel: 'Confirm',
};

/** The stream, oldest first. */
function items(): Item[] {
  return [
    {
      ...GARDEN,
      id: 'n1',
      kind: 'report',
      kindName: 'Report',
      format: 'markdown',
      summary: 'Weekly report: 5 waterings',
      contentJson: JSON.stringify({
        type: 'Document',
        children: [
          { type: 'Heading', props: { level: 2 }, children: ['Weekly report'] },
          { type: 'Paragraph', children: ['Five waterings this week.'] },
        ],
      }),
      markdown: '## Weekly report\n\nFive waterings this week.',
      occurredAt: at(1),
      activityAt: at(1),
      status: 'delivered',
      revision: 1,
      replyRound: 1,
    },
    {
      ...GARDEN,
      id: 'n2',
      kind: 'watering',
      kindName: 'Watering',
      format: 'card',
      summary: 'Soil is dry in bed 2: water now?',
      contentJson: card(),
      reply: CARD_REPLY,
      occurredAt: at(2),
      activityAt: at(2),
      status: 'delivered',
      revision: 1,
      replyRound: 1,
    },
    {
      ...GARDEN,
      id: 'n3',
      kind: 'harvest',
      kindName: 'Harvest',
      format: 'text',
      title: 'Pick the beans?',
      body: 'The runner beans are long enough.',
      reply: {
        fields: [
          {
            id: 'pick',
            type: 'buttons',
            required: true,
            options: [
              { id: 'yes', label: 'Pick today', primary: true },
              { id: 'later', label: 'Wait a week' },
            ],
          },
        ],
      },
      occurredAt: at(3),
      activityAt: at(3),
      status: 'delivered',
      revision: 1,
      replyRound: 1,
    },
    {
      ...GARDEN,
      id: 'n4',
      kind: 'harvest',
      kindName: 'Harvest',
      format: 'text',
      title: 'Tomatoes are ripe',
      body: 'Bed 3 has 16 ripe tomatoes.',
      url: 'hatch://app/seed-swap#plots/3',
      editedAt: at(4),
      earlierVersions: 1,
      occurredAt: at(4),
      activityAt: at(4),
      status: 'delivered',
      revision: 2,
      replyRound: 1,
    },
  ];
}

type Server = {
  items: Item[];
  unread: number;
  /** Event data the next connection to `/api/events` sends. */
  events: string[];
  rpc: (method: string) => Record<string, unknown>[];
  network: OpenOptions['network'];
  /** Answers are refused as stale (answered elsewhere, or changed). */
  refuseAnswers?: boolean;
  /** Marking read fails this many more times. */
  markFails?: number;
  /** Reading a notification fails. */
  detailFails?: boolean;
  /** The versions' pages, where a test pages them. */
  revisions?: (request: Record<string, unknown>) => StubResponse;
  /** The next read of the App answers this late, in real time (the
   * network's, which a test step does not wait for). */
  appDelay?: number;
  /** The next read of the stream answers this late, in real time. */
  listDelay?: number;
  /** The first unread one, where it is not the `unread`th from the end
   * (rows the instance does not count lie between). */
  firstUnread?: string;
};

function instance(unread = 4): Server {
  const server: Server = {
    items: items(),
    unread,
    events: [],
    rpc: (method) =>
      calls.filter((call) => call.method === method).map((call) => call.body),
    network: {},
  };
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  let connections = 0;
  const readState = () => {
    const first =
      server.unread > 0
        ? (server.firstUnread ?? server.items.at(-server.unread)?.id)
        : undefined;
    // Read through the one before the first unread, or through all.
    const index = first
      ? server.items.findIndex((item) => item.id === first)
      : server.items.length;
    const through = server.items[index - 1];
    return {
      state: {
        unreadCount: server.unread,
        readThroughAt: through?.activityAt ?? at(-120),
        ...(through ? { readThroughId: through.id } : {}),
        ...(first ? { firstUnreadId: first } : {}),
      },
    };
  };
  const find = (id: unknown) => server.items.find((item) => item.id === id);
  server.network = {
    [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => {
      const method = request.url.split('/').at(-1) ?? '';
      const body = JSON.parse(request.body ?? '{}') as Record<string, unknown>;
      calls.push({ method, body });
      switch (method) {
        case 'ListSessions':
          return { body: { sessions: [] } };
        case 'GetModelCatalog':
          return { body: { providers: [] } };
        case 'ListApps':
          return {
            body: {
              resources: [
                {
                  id: 'a1',
                  slug: 'seed-swap',
                  name: 'Seed swap',
                  status: 'deployed',
                  updatedAt: at(0),
                  view: { currentVersion: 4 },
                },
              ],
            },
          };
        case 'GetApp': {
          const delay = server.appDelay ?? 0;
          server.appDelay = 0;
          return {
            delay,
            body: {
              resource: {
                id: 'a1',
                slug: 'seed-swap',
                name: 'Seed swap',
                status: 'deployed',
                updatedAt: at(0),
                view: { currentVersion: 4, frontend: { runtime: 'native' } },
              },
            },
          };
        }
        case 'ListNotifications': {
          // Pages newest first; the cursor is where the next one starts.
          const newest = [...server.items].reverse();
          const from = Number(body.cursor ?? 0);
          const to = from + Number(body.limit ?? newest.length);
          const delay = server.listDelay ?? 0;
          server.listDelay = 0;
          return {
            delay,
            body: {
              notifications: newest.slice(from, to),
              ...(to < newest.length ? { nextCursor: String(to) } : {}),
            },
          };
        }
        case 'GetNotification': {
          if (server.detailFails)
            return {
              status: 500,
              body: { code: 'internal', message: 'The instance failed.' },
            };
          const item = find(body.id);
          return item
            ? {
                body: {
                  notification: {
                    summary: item,
                    ...(item.response ? { response: item.response } : {}),
                    deliveries: [
                      {
                        id: 'd1',
                        destinationType: 'device',
                        destinationName: 'Avery’s phone',
                        status: 'succeeded',
                        attempts: 1,
                      },
                      {
                        id: 'd2',
                        destinationType: 'webhook',
                        destinationName: 'Garden log',
                        status: 'failed',
                        attempts: 3,
                        lastError: 'The webhook answered 502.',
                      },
                    ],
                  },
                },
              }
            : { status: 404, body: { code: 'not_found', message: 'Gone.' } };
        }
        case 'ListNotificationRevisions':
          if (server.revisions) return server.revisions(body);
          return {
            body: {
              revisions: [
                {
                  revision: 1,
                  format: 'text',
                  title: 'Tomatoes are ripe',
                  body: 'Bed 3 has 14 ripe tomatoes.',
                  url: 'hatch://app/seed-swap#plots/3',
                  replyRound: 1,
                  activityAt: at(0),
                  replacedAt: at(4),
                },
              ],
            },
          };
        case 'GetNotificationReadState':
          return { body: readState() };
        case 'MarkNotificationsRead':
          if (server.markFails) {
            server.markFails -= 1;
            return {
              status: 500,
              body: { code: 'internal', message: 'The instance failed.' },
            };
          }
          server.unread = 0;
          return { body: readState() };
        case 'RespondToNotification': {
          const item = find(body.id);
          if (!item) return { status: 404, body: { code: 'not_found' } };
          if (server.refuseAnswers)
            return {
              status: 409,
              body: { code: 'aborted', message: 'Already answered.' },
            };
          const response = {
            answers: body.answers,
            respondedByUserId: USER.id,
            respondedByName: USER.name,
            via: body.via,
            respondedAt: at(30),
            round: body.round,
          };
          Object.assign(item, {
            response,
            respondedAt: response.respondedAt,
            revision: (item.revision as number) + 1,
          });
          return { body: { response } };
        }
        case 'DeleteNotification':
          server.items = server.items.filter((item) => item.id !== body.id);
          return { body: {} };
        case 'GetCurrentDevice':
          return {
            body: {
              destination: { id: 'dev1', name: 'Avery’s Mac', enabled: true },
            },
          };
        case 'UpdateDestination':
          return { body: {} };
        default:
          return { status: 501, body: { code: 'unimplemented' } };
      }
    },
    [`GET ${ORIGIN}/api/events`]: (): StubResponse => {
      connections += 1;
      const lines =
        connections === 1
          ? ['event: resync\ndata: {}\n\n']
          : server.events
              .splice(0)
              .map((data) => `event: platform\ndata: ${data}\n\n`);
      return {
        headers: { 'content-type': 'text/event-stream' },
        body: lines.join(''),
      };
    },
  };
  return server;
}

function host(
  capabilities: string[] = [],
  handlers: Record<string, unknown> = {},
): OpenOptions['host'] {
  return {
    handlers: {
      'hatch.host.hello': {
        contract: { min: 1, max: 1 },
        host: { name: 'Test host', version: '1.3.0', platform: 'macos' },
        capabilities,
      },
      'hatch.host.session.get': { origin: ORIGIN, token: 't0k3n', user: USER },
      'hatch.host.session.expired': null,
      ...handlers,
    },
  };
}

/** Older notifications than the stream's first page holds, oldest first. */
function readings(): Item[] {
  return Array.from({ length: 56 }, (_, index) => ({
    ...GARDEN,
    id: `old${index}`,
    kind: 'reading',
    kindName: 'Reading',
    format: 'text',
    title: `Reading ${index}`,
    occurredAt: at(index - 60),
    activityAt: at(index - 60),
    status: 'delivered',
    revision: 1,
    replyRound: 1,
  }));
}

/** Opens the Notifications section without waiting for its stream. */
async function showSection(server: Server): Promise<App> {
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
    clock: {},
  });
  await app.waitFor('text:Notifications');
  await app.press('text:Notifications');
  return app;
}

async function openNotifications(
  server: Server,
  options: OpenOptions = {},
): Promise<App> {
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(),
    clock: {},
    ...options,
  });
  await app.waitFor('text:Notifications');
  await app.press('text:Notifications');
  await app.waitFor('text:Tomatoes are ripe');
  return app;
}

test('shows the stream as the phone does, with what was unread marked', async () => {
  const server = instance(2);
  const app = await openNotifications(server);
  // A Markdown document, a card with its status and flag, a text with its
  // reply buttons behind "Answer", and an edited text.
  expect(app.shows('text:Weekly report')).toBe(true);
  expect(app.shows('text:Bed 2 soil moisture is 11%')).toBe(true);
  expect(app.shows('text:Dry soil')).toBe(true);
  expect(app.shows('text:Urgent')).toBe(true);
  expect(app.shows('text:Pick the beans?')).toBe(true);
  expect(app.shows('text:Edited once · View history')).toBe(true);
  expect(app.shows('text:2 unread below')).toBe(true);
});

test('answers a card inline as the desktop app, and shows the answer', async () => {
  const server = instance();
  const app = await openNotifications(server);
  await app.press('text:Now');
  await app.press('text:Confirm');
  await app.waitUntil(() => server.rpc('RespondToNotification').length === 1);
  expect(server.rpc('RespondToNotification')[0]).toMatchObject({
    id: 'n2',
    round: 1,
    via: 'desktop',
    answers: { slot: { value: 'now' } },
  });
  // The card takes the status its answer chose.
  await app.waitFor('text:Watering');
  // Who answered, and where, as on the phone and the web.
  expect(
    app.shows('text:Avery Example answered “Now” in the desktop app'),
  ).toBe(true);
});

test('keeps the card asking when the instance refuses its answer as stale', async () => {
  const server = instance();
  server.refuseAnswers = true;
  const app = await openNotifications(server);
  await app.press('text:Now');
  await app.press('text:Confirm');
  await app.waitUntil(() => server.rpc('RespondToNotification').length === 1);
  await app.waitFor(
    'text:This question was answered elsewhere or changed. Showing it as it is now.',
  );
  // Not shown as answered: no status from the refused choice, and the card
  // still takes an answer.
  await app.wait(1_000);
  expect(app.shows('text:Watering')).toBe(false);
  expect(app.shows('text:Confirm')).toBe(true);
});

test('keeps what a card was given outside its row, for the same card elsewhere', async () => {
  const server = instance();
  const app = await openNotifications(server);
  await app.press('text:At dusk');
  await app.type('label:Note for the gardener', 'Use the can');
  // The detail draws the card anew, as a row that scrolled away is made
  // again, and starts from what the row's card was given.
  // The card's own Details button: the second row's.
  await app.press('text:Details >> nth=1');
  await app.waitFor('text:Deliveries (2)');
  expect(app.value('label:Note for the gardener')).toBe('Use the can');
  // Changed there and left unsent, the row's card shows the change too.
  await app.press('text:Now');
  await app.type('label:Note for the gardener', ' and the hose');
  const note = app.value('label:Note for the gardener');
  expect(note).toContain('the hose');
  await app.back();
  await app.waitFor('text:4 unread below');
  expect(app.value('label:Note for the gardener')).toBe(note);
  await app.press('text:Confirm');
  await app.waitUntil(() => server.rpc('RespondToNotification').length === 1);
  expect(server.rpc('RespondToNotification')[0]).toMatchObject({
    answers: { slot: { value: 'now' }, note: { value: note } },
  });
});

test('answers a reply form on the detail, and lists its deliveries', async () => {
  const server = instance();
  const app = await openNotifications(server);
  await app.press('text:Answer');
  await app.waitFor('text:Wait a week');
  expect(app.shows('text:Garden log')).toBe(true);
  expect(app.shows('text:The webhook answered 502.')).toBe(true);
  await app.press('text:Pick today');
  await app.waitUntil(() => server.rpc('RespondToNotification').length === 1);
  expect(server.rpc('RespondToNotification')[0]).toMatchObject({
    id: 'n3',
    round: 1,
    via: 'desktop',
    answers: { pick: { value: 'yes' } },
  });
  await app.waitFor(
    'text:Avery Example answered “Pick today” in the desktop app',
  );
});

test('says when the detail or history shown could not be read again, and reads it on Retry', async () => {
  const server = instance();
  const app = await openNotifications(server);
  await app.press('text:Answer');
  await app.waitFor('text:Wait a week');
  const refresh = async () => {
    server.detailFails = true;
    server.events.push(
      JSON.stringify({
        type: 'notification.delivery.updated',
        notificationId: 'n3',
      }),
    );
    await app.wait(40_000);
    await app.waitFor("text:Couldn't read this notification again");
  };
  await refresh();
  // What was read stays, under the error.
  expect(app.shows('text:Wait a week')).toBe(true);
  server.detailFails = false;
  await app.press('text:Try again');
  await app.waitUntil(
    () => !app.shows("text:Couldn't read this notification again"),
  );
  await app.back();
  await app.press('text:Edited once · View history');
  await app.waitFor('text:Original');
  server.events.push(
    JSON.stringify({
      type: 'notification.delivery.updated',
      notificationId: 'n4',
    }),
  );
  server.detailFails = true;
  await app.wait(40_000);
  await app.waitFor("text:Couldn't read this notification again");
  expect(app.shows('text:Original')).toBe(true);
  server.detailFails = false;
  await app.press('text:Try again');
  await app.waitUntil(
    () => !app.shows("text:Couldn't read this notification again"),
  );
});

test('keeps a draft while the stream reloads, and redraws a card an edit changed', async () => {
  const server = instance();
  const app = await openNotifications(server);
  await app.type('label:Note for the gardener', 'Use the can');
  // Something else changed: the stream reads everything again.
  server.events.push(
    JSON.stringify({ type: 'notification.created', notificationId: 'n9' }),
  );
  await app.wait(5_000);
  await app.waitUntil(() => server.rpc('ListNotifications').length >= 2);
  expect(app.value('label:Note for the gardener')).toBe('Use the can');
  // The sender edits the card: the new version shows.
  const watering = server.items.find((item) => item.id === 'n2')!;
  Object.assign(watering, {
    revision: 2,
    editedAt: at(20),
    contentJson: card('Bed 2 soil moisture is 9%'),
  });
  server.events.push(
    JSON.stringify({ type: 'notification.updated', notificationId: 'n2' }),
  );
  await app.wait(10_000);
  await app.waitFor('text:Bed 2 soil moisture is 9%');
});

test('marks read only once a new notification below has shown', async () => {
  const server = instance(1);
  // Enough to scroll.
  server.items.unshift(
    ...Array.from({ length: 20 }, (_, index) => ({
      ...GARDEN,
      id: `old${index}`,
      kind: 'reading',
      kindName: 'Reading',
      format: 'text',
      title: `Reading ${index}`,
      occurredAt: at(index - 60),
      activityAt: at(index - 60),
      status: 'delivered',
      revision: 1,
      replyRound: 1,
    })),
  );
  const app = await openNotifications(server);
  await app.waitUntil(() => server.rpc('MarkNotificationsRead').length === 1);
  // Scrolled up a little: the newest still shows, and a new one arrives
  // below the screen.
  await app.scroll('label:Notifications >> nth=1', -120);
  server.items.push({
    ...GARDEN,
    id: 'n5',
    kind: 'harvest',
    kindName: 'Harvest',
    format: 'text',
    title: 'Harvest n5',
    body: 'A long note.\n'.repeat(40),
    occurredAt: at(10),
    activityAt: at(10),
    status: 'delivered',
    revision: 1,
    replyRound: 1,
  });
  server.unread = 1;
  server.events.push(
    JSON.stringify({ type: 'notification.created', notificationId: 'n5' }),
  );
  await app.wait(40_000);
  await app.waitUntil(() => server.rpc('ListNotifications').length >= 2);
  await app.wait(2_000);
  expect(server.rpc('MarkNotificationsRead')).toHaveLength(1);
  // It shows: read.
  await app.scroll('label:Notifications >> nth=1', 4_000);
  await app.waitUntil(() => server.rpc('MarkNotificationsRead').length === 2);
  expect(server.rpc('MarkNotificationsRead')[1]).toEqual({
    notificationId: 'n5',
    activityAt: at(10),
  });
});

test('marks the stream read once the newest has shown for a moment', async () => {
  const server = instance(2);
  const app = await openNotifications(server);
  await app.wait(1_000);
  await app.waitUntil(() => server.rpc('MarkNotificationsRead').length === 1);
  expect(server.rpc('MarkNotificationsRead')[0]).toEqual({
    notificationId: 'n4',
    activityAt: at(4),
  });
});

test('marks the stream read again after the instance failed to', async () => {
  const server = instance(2);
  server.markFails = 2;
  const app = await openNotifications(server);
  for (let step = 0; step < 20 && server.unread > 0; step += 1)
    await app.wait(500);
  expect(server.rpc('MarkNotificationsRead')).toHaveLength(3);
  expect(server.unread).toBe(0);
});

test('marks the stream read again when it shows again after the marks ran out', async () => {
  const server = instance(2);
  server.markFails = 5;
  const app = await openNotifications(server);
  for (
    let step = 0;
    step < 80 && server.rpc('MarkNotificationsRead').length < 5;
    step += 1
  )
    await app.wait(500);
  await app.wait(40_000);
  expect(server.rpc('MarkNotificationsRead')).toHaveLength(5);
  expect(server.unread).toBe(2);
  // Back online: showing the stream again asks once more.
  await app.press('text:Agent');
  await app.press('text:Notifications');
  for (let step = 0; step < 20 && server.unread > 0; step += 1)
    await app.wait(500);
  expect(server.unread).toBe(0);
});

test('marks nothing read while the section or the stream is hidden', async () => {
  const server = instance(0);
  const app = await openNotifications(server);
  await app.wait(1_000);
  const arrive = async (id: string, minute: number) => {
    server.items.push({
      ...GARDEN,
      id,
      kind: 'harvest',
      kindName: 'Harvest',
      format: 'text',
      title: `Harvest ${id}`,
      occurredAt: at(minute),
      activityAt: at(minute),
      status: 'delivered',
      revision: 1,
      replyRound: 1,
    });
    server.unread += 1;
    server.events.push(
      JSON.stringify({ type: 'notification.created', notificationId: id }),
    );
    await app.wait(40_000);
  };
  // Another section shows.
  await app.press('text:Agent');
  await arrive('n5', 10);
  // A notification's detail covers the stream.
  await app.press('text:Notifications');
  await app.press('label:More for “Tomatoes are ripe”');
  await app.press('text:Details >> nth=4');
  await app.waitFor('text:Deliveries (2)');
  await arrive('n6', 11);
  expect(server.rpc('MarkNotificationsRead')).toEqual([]);
  // Back on the stream, the newest is read.
  await app.back();
  await app.waitFor('text:Harvest n6');
  await app.wait(1_000);
  await app.waitUntil(() => server.rpc('MarkNotificationsRead').length === 1);
  expect(server.rpc('MarkNotificationsRead')[0]).toEqual({
    notificationId: 'n6',
    activityAt: at(11),
  });
});

test('keeps counting unread ones a reload no longer lists', async () => {
  const server = instance(0);
  // More unread than a page: the first of them is older than the stream
  // loads.
  server.items.unshift(...readings());
  server.unread = 58;
  // The section shows while the stream's first read is still out.
  server.listDelay = 3_000;
  const app = await showSection(server);
  await app.wait(10_000);
  await app.waitFor('text:58 unread · Jump to where you left off');
  // A new one pushes the oldest listed past the page read again.
  server.items.push({
    ...GARDEN,
    id: 'n5',
    kind: 'harvest',
    kindName: 'Harvest',
    format: 'text',
    title: 'Harvest n5',
    occurredAt: at(10),
    activityAt: at(10),
    status: 'delivered',
    revision: 1,
    replyRound: 1,
  });
  server.events.push(
    JSON.stringify({ type: 'notification.created', notificationId: 'n5' }),
  );
  await app.wait(40_000);
  await app.waitFor('text:Harvest n5');
  expect(app.shows('text:58 unread · Jump to where you left off')).toBe(true);
});

test('unmarks only notifications that were unread, as others delete them', async () => {
  const server = instance(2);
  const app = await openNotifications(server);
  await app.waitFor('text:2 unread below');
  const send = async (type: string, notificationId: string) => {
    server.events.push(JSON.stringify({ type, notificationId }));
    await app.wait(40_000);
  };
  // One arrives after the section showed, and is deleted elsewhere: it was
  // never counted.
  server.items.push({
    ...GARDEN,
    id: 'n5',
    kind: 'harvest',
    kindName: 'Harvest',
    format: 'text',
    title: 'Harvest n5',
    occurredAt: at(10),
    activityAt: at(10),
    status: 'delivered',
    revision: 1,
    replyRound: 1,
  });
  await send('notification.created', 'n5');
  await app.waitFor('text:Harvest n5');
  server.items = server.items.filter((item) => item.id !== 'n5');
  await send('notification.deleted', 'n5');
  await app.waitUntil(() => !app.shows('text:Harvest n5'));
  expect(app.shows('text:2 unread below')).toBe(true);
  // The first of the two unread is deleted elsewhere.
  server.items = server.items.filter((item) => item.id !== 'n3');
  await send('notification.deleted', 'n3');
  await app.waitUntil(() => !app.shows('text:Pick the beans?'));
  await app.waitFor('text:1 unread below');
});

test('unmarks nothing for deleted notifications the instance never counted', async () => {
  const server = instance(2);
  const row = (id: string, minute: number, extra: Record<string, unknown>) => ({
    ...GARDEN,
    id,
    kind: 'harvest',
    kindName: 'Harvest',
    format: 'text',
    title: `Harvest ${id}`,
    occurredAt: at(minute),
    activityAt: at(minute),
    status: 'delivered',
    revision: 1,
    replyRound: 1,
    ...extra,
  });
  // Between the two unread ones: one the user sent and one recalled.
  server.items.splice(
    3,
    0,
    row('own', 3, {
      sourceType: 'user',
      sourceId: USER.id,
      sourceName: USER.name,
    }),
    row('gone', 3, { recalledAt: at(5) }),
  );
  server.firstUnread = 'n3';
  const app = await openNotifications(server);
  await app.waitFor('text:2 unread below');
  const remove = async (id: string) => {
    server.items = server.items.filter((item) => item.id !== id);
    server.events.push(
      JSON.stringify({ type: 'notification.deleted', notificationId: id }),
    );
    await app.wait(40_000);
  };
  // The first unread is deleted: the marker moves past the two the
  // instance never counted, and deleting those leaves it.
  await remove('n3');
  await app.waitFor('text:1 unread below');
  await remove('gone');
  await remove('own');
  await app.waitUntil(() => server.rpc('ListNotifications').length >= 4);
  expect(app.shows('text:1 unread below')).toBe(true);
  expect(app.shows('text:Harvest own')).toBe(false);
});

test('unmarks only unread ones as others delete notifications in older pages', async () => {
  const server = instance(0);
  // More unread than a page, and among the older ones one the user sent.
  server.items.unshift(
    ...readings().map((item) =>
      item.id === 'old5'
        ? {
            ...item,
            sourceType: 'user',
            sourceId: USER.id,
            sourceName: USER.name,
          }
        : item,
    ),
  );
  server.firstUnread = 'old2';
  server.unread = 57;
  const app = await openNotifications(server);
  await app.press('text:57 unread · Jump to where you left off');
  await app.waitFor('text:57 unread below');
  const remove = async (id: string) => {
    server.items = server.items.filter((item) => item.id !== id);
    server.events.push(
      JSON.stringify({ type: 'notification.deleted', notificationId: id }),
    );
    await app.wait(40_000);
    await app.waitUntil(() => !app.shows(`text:Reading ${id.slice(3)}`));
  };
  // Read before the section showed, and the user's own.
  await remove('old0');
  await remove('old5');
  expect(app.shows('text:57 unread below')).toBe(true);
  await remove('old3');
  await app.waitFor('text:56 unread below');
});

test('unmarks an unread one deleted before the stream first lists it', async () => {
  const server = instance(2);
  // The stream's first read is still out when the section shows.
  // (The test's clock: the event stream connects again after one second.)
  server.listDelay = 3_000;
  const app = await showSection(server);
  await app.waitUntil(() => server.rpc('GetNotificationReadState').length > 0);
  // The first of the two unread is deleted elsewhere before that read,
  // which still lists it, answers.
  server.items = server.items.filter((item) => item.id !== 'n3');
  server.unread = 1;
  server.events.push(
    JSON.stringify({ type: 'notification.deleted', notificationId: 'n3' }),
  );
  await app.wait(40_000);
  await app.waitFor('text:Tomatoes are ripe');
  await app.waitFor('text:1 unread below');
  expect(app.shows('text:Pick the beans?')).toBe(false);
});

test('unmarks an unread one deleted before the stream first lists it, past its first page', async () => {
  const server = instance(0);
  server.items.unshift(...readings());
  server.unread = 58;
  // (The test's clock: the event stream connects again after one second.)
  server.listDelay = 3_000;
  const app = await showSection(server);
  await app.waitUntil(() => server.rpc('GetNotificationReadState').length > 0);
  // Deleted elsewhere while the read that still lists it is out.
  server.items = server.items.filter((item) => item.id !== 'n3');
  server.unread = 57;
  server.events.push(
    JSON.stringify({ type: 'notification.deleted', notificationId: 'n3' }),
  );
  await app.wait(40_000);
  await app.waitFor('text:Tomatoes are ripe');
  await app.waitFor('text:57 unread · Jump to where you left off');
});

test('unmarks the first unread one deleted in older pages, and jumps to the next', async () => {
  const server = instance(0);
  server.items.unshift(...readings());
  // The first unread one is Reading 2, pages before the first.
  server.unread = 58;
  const app = await openNotifications(server);
  await app.waitFor('text:58 unread · Jump to where you left off');
  server.items = server.items.filter((item) => item.id !== 'old2');
  server.unread = 57;
  server.events.push(
    JSON.stringify({ type: 'notification.deleted', notificationId: 'old2' }),
  );
  await app.wait(40_000);
  await app.waitFor('text:57 unread · Jump to where you left off');
  await app.press('text:57 unread · Jump to where you left off');
  await app.waitFor('text:57 unread below');
  // The divider stands over the next unread one, not over the oldest one
  // loaded before.
  const texts = app.texts();
  const divider = texts.indexOf('57 unread below');
  expect(texts.slice(divider).find((text) => text.startsWith('Reading '))).toBe(
    'Reading 3',
  );
});

test('deletes a notification from its detail after asking, and unmarks it', async () => {
  // It is the first of two unread.
  const server = instance(2);
  const app = await openNotifications(server);
  await app.press('label:More for “Pick the beans?”');
  // The menu's, after the four notifications' own buttons.
  await app.press('text:Details >> nth=4');
  await app.waitFor('text:Deliveries (2)');
  // The row menu has finished closing.
  await app.waitUntil(() => !app.shows('text:Details'));
  await app.press('label:Delete');
  await app.waitFor('text:Delete “Pick the beans?”?');
  await app.press('text:Delete');
  await app.waitUntil(() => server.rpc('DeleteNotification').length === 1);
  expect(server.rpc('DeleteNotification')[0]).toEqual({ id: 'n3' });
  await app.waitUntil(() => !app.shows('text:Pick the beans?'));
  // The one left unread is marked, and counted, alone.
  await app.waitFor('text:1 unread below');
});

test('leaves the page a push opened over a notification deleted under it', async () => {
  const server = instance();
  const app = await openNotifications(server, { host: host(['push']) });
  await app.press('label:More for “Pick the beans?”');
  await app.press('text:Details >> nth=4');
  await app.waitFor('text:Deliveries (2)');
  await app.waitUntil(() => !app.shows('text:Details'));
  await app.press('label:Delete');
  await app.waitFor('text:Delete “Pick the beans?”?');
  // A push the user opens meanwhile shows another notification.
  await app.host.send('hatch.host.push.opened', { notificationId: 'n4' });
  await app.waitFor('text:View earlier versions');
  await app.press('text:Delete');
  await app.waitUntil(() => server.rpc('DeleteNotification').length === 1);
  await app.wait(1_000);
  expect(app.shows('text:View earlier versions')).toBe(true);
  // Back goes to the stream, past the deleted one.
  await app.back();
  await app.waitUntil(() => !app.shows('text:View earlier versions'));
  expect(app.shows('text:Deliveries (2)')).toBe(false);
  expect(app.shows('text:Pick the beans?')).toBe(false);
  expect(app.shows('text:Weekly report')).toBe(true);
});

test('shows earlier versions with what changed', async () => {
  const server = instance();
  const app = await openNotifications(server);
  await app.press('text:Edited once · View history');
  await app.waitFor('text:Original');
  expect(app.shows('text:Bed 3 has 14 ripe tomatoes.')).toBe(true);
  expect(app.shows('text:Changed from the version before: Text')).toBe(true);
});

test('draws the current version again when the sender edits it', async () => {
  const server = instance();
  const app = await openNotifications(server);
  await app.press('text:Edited once · View history');
  await app.waitFor('text:Original');
  const tomatoes = server.items.find((item) => item.id === 'n4')!;
  Object.assign(tomatoes, {
    revision: 3,
    earlierVersions: 2,
    body: 'Bed 3 has 20 ripe tomatoes.',
  });
  server.events.push(
    JSON.stringify({ type: 'notification.updated', notificationId: 'n4' }),
  );
  await app.wait(40_000);
  await app.waitFor('text:Bed 3 has 20 ripe tomatoes.');
});

test('pages earlier versions on from a history read again meanwhile', async () => {
  const server = instance();
  const tomatoes = server.items.find((item) => item.id === 'n4')!;
  Object.assign(tomatoes, { revision: 3, earlierVersions: 2 });
  const version = (revision: number) => ({
    revision,
    format: 'text',
    title: 'Tomatoes are ripe',
    body: `Version ${revision} of the tomatoes.`,
    replyRound: 1,
    activityAt: at(revision),
    replacedAt: at(revision + 1),
  });
  // A page a version long; after the edit, the first page ends a version
  // later, so the old cursor's page skips one.
  // The page asked before the edit answers (in real time: the network's)
  // after the history reloaded.
  const LATE_MS = 2_000;
  let askedAt = 0;
  let pages = 0;
  server.revisions = (request) => {
    const latest = tomatoes.revision as number;
    if (!request.cursor)
      return {
        body: {
          revisions: [version(latest - 1)],
          nextCursor: `r${latest - 1}`,
        },
      };
    const before = Number(String(request.cursor).slice(1)) - 1;
    const late = ++pages === 1;
    if (late) askedAt = Date.now();
    return {
      delay: late ? LATE_MS : 0,
      body: {
        revisions: [version(before)],
        ...(before > 1 ? { nextCursor: `r${before}` } : {}),
      },
    };
  };
  const app = await openNotifications(server);
  await app.press('text:Edited 2 times · View history');
  await app.waitFor('text:Version 2 of the tomatoes.');
  await app.press('text:Show earlier versions');
  Object.assign(tomatoes, {
    revision: 4,
    earlierVersions: 3,
    body: 'Bed 3 has 20 ripe tomatoes.',
  });
  server.events.push(
    JSON.stringify({ type: 'notification.updated', notificationId: 'n4' }),
  );
  await app.wait(40_000);
  await app.waitFor('text:Version 3 of the tomatoes.');
  // The page from before the edit arrives, and is left out.
  await app.waitUntil(() => Date.now() - askedAt > LATE_MS + 500, {
    timeout: 60_000,
  });
  expect(app.shows('text:Version 1 of the tomatoes.')).toBe(false);
  await app.press('text:Show earlier versions');
  await app.waitFor('text:Version 2 of the tomatoes.');
  await app.press('text:Show earlier versions');
  await app.waitFor('text:Version 1 of the tomatoes.');
});

/** The tomatoes' history a version a page, at `revision`, for the paging
 * tests: `delay` (in real time: the network's) for each read. */
function pagedHistory(
  server: Server,
  revision: number,
  delay: (cursor: string | null) => number = () => 0,
) {
  const tomatoes = server.items.find((item) => item.id === 'n4')!;
  Object.assign(tomatoes, { revision, earlierVersions: revision - 1 });
  const version = (revision: number) => ({
    revision,
    format: 'text',
    title: 'Tomatoes are ripe',
    body: `Version ${revision} of the tomatoes.`,
    replyRound: 1,
    activityAt: at(revision),
    replacedAt: at(revision + 1),
  });
  server.revisions = (request) => {
    const cursor = request.cursor ? String(request.cursor) : null;
    const before = cursor
      ? Number(cursor.slice(1)) - 1
      : (tomatoes.earlierVersions as number);
    return {
      delay: delay(cursor),
      body: {
        revisions: [version(before)],
        ...(before > 1 ? { nextCursor: `r${before}` } : {}),
      },
    };
  };
  return tomatoes;
}

test('leaves out an earlier page asked while the history was being read again', async () => {
  const server = instance();
  // Once the edit lands, the first page answers late, and the page Show
  // earlier asks meanwhile later still (on the test's clock).
  let slow = false;
  const tomatoes = pagedHistory(server, 3, (cursor) =>
    !slow ? 0 : cursor ? 20_000 : 10_000,
  );
  const app = await openNotifications(server);
  await app.press('text:Edited 2 times · View history');
  await app.waitFor('text:Version 2 of the tomatoes.');
  slow = true;
  Object.assign(tomatoes, {
    revision: 4,
    earlierVersions: 3,
    body: 'Bed 3 has 20 ripe tomatoes.',
  });
  server.events.push(
    JSON.stringify({ type: 'notification.updated', notificationId: 'n4' }),
  );
  const firstPages = () =>
    server.rpc('ListNotificationRevisions').filter((body) => !body.cursor)
      .length;
  // Until the event stream reconnects and the history is read again.
  for (let step = 0; step < 80 && firstPages() < 2; step += 1)
    await app.wait(500);
  expect(firstPages()).toBe(2);
  // Show earlier while the history is read again: it asks from the old
  // first page's cursor.
  await app.press('text:Show earlier versions');
  expect(server.rpc('ListNotificationRevisions').at(-1)?.cursor).toBe('r2');
  await app.wait(12_000);
  await app.waitFor('text:Version 3 of the tomatoes.');
  await app.wait(12_000);
  // That page (versions before 2) is left out; Show earlier goes on from
  // the new first page.
  expect(app.shows('text:Version 1 of the tomatoes.')).toBe(false);
  slow = false;
  await app.press('text:Show earlier versions');
  await app.waitFor('text:Version 2 of the tomatoes.');
  await app.press('text:Show earlier versions');
  await app.waitFor('text:Version 1 of the tomatoes.');
});

test('keeps the earlier versions shown when the history is read again unchanged', async () => {
  const server = instance();
  pagedHistory(server, 3);
  const app = await openNotifications(server);
  await app.press('text:Edited 2 times · View history');
  await app.waitFor('text:Version 2 of the tomatoes.');
  await app.press('text:Show earlier versions');
  await app.waitFor('text:Version 1 of the tomatoes.');
  expect(app.shows('text:Show earlier versions')).toBe(false);
  server.events.push(
    JSON.stringify({
      type: 'notification.delivery.updated',
      notificationId: 'n4',
    }),
  );
  const reads = server.rpc('GetNotification').length;
  await app.wait(40_000);
  await app.waitUntil(() => server.rpc('GetNotification').length > reads);
  await app.wait(500);
  expect(app.shows('text:Version 1 of the tomatoes.')).toBe(true);
  expect(app.shows('text:Show earlier versions')).toBe(false);
});

test('keeps the earlier versions shown when an answer changes the notification', async () => {
  const server = instance();
  const tomatoes = pagedHistory(server, 3);
  const app = await openNotifications(server);
  await app.press('text:Edited 2 times · View history');
  await app.waitFor('text:Version 2 of the tomatoes.');
  await app.press('text:Show earlier versions');
  await app.waitFor('text:Version 1 of the tomatoes.');
  // An answer saves a new revision, not a new version.
  Object.assign(tomatoes, { revision: 4 });
  server.events.push(
    JSON.stringify({ type: 'notification.updated', notificationId: 'n4' }),
  );
  const reads = server.rpc('GetNotification').length;
  await app.wait(40_000);
  await app.waitUntil(() => server.rpc('GetNotification').length > reads);
  await app.wait(500);
  expect(app.shows('text:Version 1 of the tomatoes.')).toBe(true);
  expect(app.shows('text:Show earlier versions')).toBe(false);
});

test('reads the history again when an edit lands between its two reads', async () => {
  const server = instance();
  const tomatoes = pagedHistory(server, 3);
  const pages = server.revisions!;
  let edited = false;
  server.revisions = (request) => {
    // The edit saves version 3 after the notification was read at it.
    if (!edited) {
      edited = true;
      Object.assign(tomatoes, {
        revision: 4,
        earlierVersions: 3,
        body: 'Bed 3 has 20 ripe tomatoes.',
      });
    }
    return pages(request);
  };
  const app = await openNotifications(server);
  await app.press('text:Edited 2 times · View history');
  await app.waitFor('text:Version 3 of the tomatoes.');
  await app.waitFor('text:Bed 3 has 20 ripe tomatoes.');
  expect(app.shows('text:4 versions')).toBe(true);
});

test('keeps the history shown when edits land between each pair of its reads', async () => {
  const server = instance();
  const tomatoes = pagedHistory(server, 3);
  const pages = server.revisions!;
  let editing = false;
  server.revisions = (request) => {
    // Each time, an edit saves the version the notification was just read
    // at.
    if (editing && !request.cursor) {
      const revision = (tomatoes.revision as number) + 1;
      Object.assign(tomatoes, {
        revision,
        earlierVersions: revision - 1,
        body: `Edit ${revision} of the tomatoes.`,
      });
    }
    return pages(request);
  };
  const app = await openNotifications(server);
  await app.press('text:Edited 2 times · View history');
  await app.waitFor('text:Version 2 of the tomatoes.');
  editing = true;
  const reads = server.rpc('GetNotification').length;
  server.events.push(
    JSON.stringify({ type: 'notification.updated', notificationId: 'n4' }),
  );
  for (
    let step = 0;
    step < 80 && server.rpc('GetNotification').length < reads + 3;
    step += 1
  )
    await app.wait(500);
  await app.waitFor('text:Try again');
  // No mixed pair: what was read before stays.
  expect(app.shows('text:Bed 3 has 16 ripe tomatoes.')).toBe(true);
  expect(app.shows('text:3 versions')).toBe(true);
  expect(app.shows('text:Version 6 of the tomatoes.')).toBe(false);
  editing = false;
  await app.press('text:Try again');
  await app.waitFor('text:Edit 6 of the tomatoes.');
  expect(app.shows('text:Version 5 of the tomatoes.')).toBe(true);
  expect(app.shows('text:Try again')).toBe(false);
});

test('opens an App a notification links to, at its route, past a search', async () => {
  const server = instance();
  const app = await openNotifications(server, {
    host: host(['apps.open', 'apps.close'], {
      'hatch.host.apps.open': { sessionId: 's1' },
      'hatch.host.apps.close': {},
    }),
  });
  // A search left in Apps that the linked App does not match.
  await app.press('text:Apps');
  await app.type('label:Search apps', 'compost');
  await app.waitUntil(() => !app.shows('text:Seed swap'));
  await app.press('text:Notifications');
  await app.press('text:Open link');
  await app.waitUntil(() =>
    app.host.calls().some((call) => call.name === 'hatch.host.apps.open'),
  );
  const call = app.host
    .calls()
    .find((entry) => entry.name === 'hatch.host.apps.open');
  expect(call?.data).toMatchObject({ slug: 'seed-swap', route: 'plots/3' });
  // Shown, with the search cleared.
  await app.waitFor('text:Seed swap');
  expect(app.value('label:Search apps')).toBe('');
});

test('shows the notification of a push the user opened, first thing or later', async () => {
  const server = instance();
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(['push']),
    clock: {},
  });
  // The push that launched the app: the Notifications section has not
  // shown yet.
  await app.host.send('hatch.host.push.opened', { notificationId: 'n3' });
  await app.waitFor('text:Wait a week');
  expect(app.shows('text:Deliveries (2)')).toBe(true);
  // Another while the Agent shows opens over the detail left open.
  await app.press('text:Agent');
  await app.waitUntil(() => !app.shows('text:Wait a week'));
  await app.host.send('hatch.host.push.opened', { notificationId: 'n4' });
  await app.waitFor('text:View earlier versions');
  await app.back();
  await app.waitFor('text:Wait a week');
});

test('turns push on through the host, and offers the settings when refused', async () => {
  const server = instance();
  let permission = 'prompt';
  const app = await openNotifications(server, {
    host: host(['push'], {
      'hatch.host.push.get': () => ({ enabled: false, permission }),
      'hatch.host.push.set': () => {
        permission = 'denied';
        return {
          error: { code: 'permission_denied', message: 'Refused.' },
        };
      },
      'hatch.host.push.openSettings': { opened: true },
    }),
  });
  await app.press('label:Notification settings');
  await app.waitFor('text:Push notifications');
  await app.press('label:Push notifications from this instance');
  await app.waitFor('text:Notifications are off');
  // The dialog's, not the note's under the switch.
  await app.press('text:Open settings >> nth=1');
  await app.waitUntil(() =>
    app.host
      .calls()
      .some((call) => call.name === 'hatch.host.push.openSettings'),
  );
});

test('keeps a push change the host reported over an older read', async () => {
  // Push turns on while the read is out; then the read answers as before.
  const app: App = await openNotifications(instance(), {
    host: host(['push'], {
      'hatch.host.push.get': async () => {
        await app.host.send('hatch.host.push.changed', {
          enabled: true,
          permission: 'granted',
        });
        return { enabled: false, permission: 'prompt' };
      },
    }),
  });
  await app.press('label:Notification settings');
  await app.waitFor('text:Avery’s Mac');
  await app.wait(500);
  expect(app.shows('text:Avery’s Mac')).toBe(true);
});

test('keeps a push change the host reported over an older read that failed', async () => {
  // Push turns on while the read is out; then the read fails.
  const app: App = await openNotifications(instance(), {
    host: host(['push'], {
      'hatch.host.push.get': async () => {
        await app.host.send('hatch.host.push.changed', {
          enabled: true,
          permission: 'granted',
        });
        throw new Error('The host failed.');
      },
    }),
  });
  await app.press('label:Notification settings');
  await app.waitFor('text:Avery’s Mac');
  await app.wait(500);
  expect(app.shows("text:Couldn't read push settings on this device")).toBe(
    false,
  );
});

test('reads push settings again on Try again after the host failed', async () => {
  let fails = true;
  const app = await openNotifications(instance(), {
    host: host(['push'], {
      'hatch.host.push.get': () => {
        if (fails) throw new Error('The host failed.');
        return { enabled: true, permission: 'granted' };
      },
    }),
  });
  await app.press('label:Notification settings');
  await app.waitFor("text:Couldn't read push settings on this device");
  fails = false;
  await app.press('text:Try again');
  await app.waitFor('text:Avery’s Mac');
});

test('says push needs another build where the host has none', async () => {
  const app = await openNotifications(instance());
  await app.press('label:Notification settings');
  await app.waitFor("text:Push isn't available here");
});

test('answers as the phone app, with the unread count on its tab', async () => {
  const server = instance(3);
  const app = await open('./main.tsx', {
    platform: 'ios',
    network: server.network,
    host: host(),
    clock: {},
  });
  await app.waitFor('label:Notifications, 3');
  await app.press('label:Notifications, 3');
  await app.waitFor('text:Pick the beans?');
  await app.press('text:Answer');
  await app.press('text:Pick today');
  await app.waitUntil(() => server.rpc('RespondToNotification').length === 1);
  expect(server.rpc('RespondToNotification')[0]).toMatchObject({
    id: 'n3',
    via: 'mobile',
  });
});
