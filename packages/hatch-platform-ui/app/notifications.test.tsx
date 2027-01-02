/**
 * The Notifications section of the built-in bundle (`main.tsx`) against an
 * instance stubbed here, with invented notifications shaped as the
 * instance sends them: the stream with its unread marker and badge, cards
 * and reply forms answered from here, an edit redrawing a card while a
 * reload keeps a draft, reading through the newest, deleting, a link
 * opening an App, push settings through `hatch.host.push.*` and the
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

/** A question the tomatoes ask in the history tests. */
const PICK_REPLY = {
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
};

/** The user's answer to it, from the desktop app. */
const pickedToday = () => ({
  answers: { pick: { value: 'yes' } },
  respondedByUserId: USER.id,
  respondedByName: USER.name,
  via: 'desktop',
  respondedAt: at(30),
  round: 1,
});

/** A point in timeline order: activity time, then id. */
type Position = { at: string; id: string };

type Server = {
  items: Item[];
  /** The reader's read position, as the instance keeps it: everything at
   * or before it is read. */
  readThrough: Position;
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
  /** Looking up this device fails, this late in real time. */
  deviceFails?: { delay: number };
  /** The versions' pages, where a test pages them. */
  revisions?: (request: Record<string, unknown>) => StubResponse;
  /** The next read of the App answers this late, in real time (the
   * network's, which a test step does not wait for). */
  appDelay?: number;
  /** The next read of the stream answers this late, in real time. */
  listDelay?: number;
  /** Runs as a read of the stream is answered: `before` it reads the
   * notifications, and `after`, before the answer is sent. */
  onList?: (request: Record<string, unknown>, when: 'before' | 'after') => void;
  /** Deliveries tried again, by id. */
  retried: string[];
  /** Runs as the read state is asked for, before it is counted. */
  onReadState?: () => void;
  /** Reading the read state from a position given (the unread marker)
   * fails this many more times. */
  markerFails?: number;
  /** The next read of the marker answers this late, in real time. */
  markerDelay?: number;
};

const positionOf = (item: Item): Position => ({
  at: item.activityAt,
  id: item.id,
});
const isAfter = (a: Position, b: Position) =>
  a.at === b.at ? a.id > b.id : a.at > b.at;

/** Whether the instance counts `item` as unread past the read position:
 * never a recalled one, nor one the user sent. */
const counted = (item: Item) =>
  !item.recalledAt &&
  !(item.sourceType === 'user' && item.sourceId === USER.id);

/** What the instance counts unread after `from` (the read position when
 * not given), in timeline order. */
function unreadAfter(server: Server, from = server.readThrough): Item[] {
  return server.items
    .filter((item) => counted(item) && isAfter(positionOf(item), from))
    .sort((a, b) => (isAfter(positionOf(a), positionOf(b)) ? 1 : -1));
}

/** Nothing read: before every notification. */
const NOTHING_READ: Position = { at: '', id: '' };

function inOrder(server: Server): Item[] {
  return [...server.items].sort((a, b) =>
    isAfter(positionOf(a), positionOf(b)) ? 1 : -1,
  );
}

/** Moves the read position through the notification before `id`: it and
 * what follows are unread. */
function readUntil(server: Server, id: string) {
  const sorted = inOrder(server);
  const before = sorted[sorted.findIndex((item) => item.id === id) - 1];
  server.readThrough = before ? positionOf(before) : NOTHING_READ;
}

/** Moves the read position so the last `count` notifications the instance
 * counts are unread. */
function readAllBut(server: Server, count: number) {
  const first = unreadAfter(server, NOTHING_READ).at(-count);
  if (count > 0 && first) readUntil(server, first.id);
  else {
    const last = inOrder(server).at(-1);
    server.readThrough = last ? positionOf(last) : NOTHING_READ;
  }
}

function instance(unread = 4): Server {
  const server: Server = {
    items: items(),
    readThrough: NOTHING_READ,
    events: [],
    retried: [],
    rpc: (method) =>
      calls.filter((call) => call.method === method).map((call) => call.body),
    network: {},
  };
  readAllBut(server, unread);
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  let connections = 0;
  /** The read state, counted from the position the request names, if any
   * (`after`, or `afterTime` with none read at it). */
  const readState = (request: Record<string, unknown> = {}) => {
    const after = request.after as Record<string, unknown> | undefined;
    const from = after
      ? { at: String(after.activityAt), id: String(after.notificationId) }
      : typeof request.afterTime === 'string'
        ? { at: request.afterTime, id: '' }
        : server.readThrough;
    const unread = unreadAfter(server, from);
    const { readThrough } = server;
    return {
      state: {
        unreadCount: unread.length,
        readThroughAt: readThrough.at || at(-120),
        ...(readThrough.id ? { readThroughId: readThrough.id } : {}),
        ...(unread[0] ? { firstUnreadId: unread[0].id } : {}),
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
          // Pages newest first; the cursor is the last one's position, and
          // the next page starts past it, as the instance's does. The
          // delivery log asks by what a notification is.
          server.onList?.(body, 'before');
          const asked = (item: Item) =>
            ['sourceType', 'sourceId', 'kind', 'status'].every(
              (name) => body[name] === undefined || body[name] === item[name],
            );
          const [cursorAt, cursorId] = String(body.cursor ?? '').split('|');
          const newest = inOrder(server)
            .reverse()
            .filter(
              (item) =>
                asked(item) &&
                (!body.cursor ||
                  isAfter({ at: cursorAt!, id: cursorId! }, positionOf(item))),
            );
          const page = newest.slice(0, Number(body.limit ?? newest.length));
          const last = page.at(-1);
          const delay = server.listDelay ?? 0;
          server.listDelay = 0;
          server.onList?.(body, 'after');
          return {
            delay,
            body: {
              notifications: page,
              ...(last && page.length < newest.length
                ? { nextCursor: `${last.activityAt}|${last.id}` }
                : {}),
            },
          };
        }
        case 'ListNotificationSources':
          return {
            body: {
              apps: [
                {
                  id: 'a1',
                  slug: 'seed-swap',
                  name: 'Seed swap',
                  kinds: [{ kind: 'offer', name: 'Offer' }],
                },
              ],
              channels: [
                {
                  id: 'ch1',
                  name: 'Garden',
                  kinds: [
                    { kind: 'report', name: 'Report' },
                    { kind: 'watering', name: 'Watering' },
                  ],
                },
              ],
            },
          };
        // Nothing is set up: the settings' own tests have more.
        case 'ListDestinations':
        case 'ListGroups':
        case 'ListChannels':
        case 'ListRoutes':
        case 'ListResponseRoutes':
        case 'ListApnsCredentials':
          return { body: {} };
        case 'RetryDelivery':
          server.retried.push(String(body.deliveryId));
          return { body: {} };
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
                    ...(item.id === 'n1'
                      ? {
                          dataJson: '{"bed":2}',
                          dedupeKey: 'week-49',
                          responseDeliveries: [
                            {
                              id: 'r1',
                              destinationType: 'agent',
                              destinationName: 'Garden chat',
                              status: server.retried.includes('r1')
                                ? 'pending'
                                : 'failed',
                              attempts: 1,
                            },
                            {
                              id: 'r2',
                              destinationType: 'webhook',
                              destinationName: 'Old hook',
                              status: 'failed',
                              attempts: 1,
                            },
                          ],
                        }
                      : {}),
                    deliveries: [
                      {
                        id: 'd1',
                        destinationType: 'device',
                        destinationName: 'Avery’s phone',
                        destinationId: 'p1',
                        status: 'succeeded',
                        attempts: 1,
                      },
                      {
                        id: 'd2',
                        destinationType: 'webhook',
                        destinationName: 'Garden log',
                        destinationId: 'w1',
                        status: server.retried.includes('d2')
                          ? 'in_progress'
                          : 'failed',
                        attempts: 3,
                        httpStatus: 502,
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
              responses: answerOf(find(body.id)),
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
        case 'GetNotificationReadState': {
          const marker = Boolean(body.after || body.afterTime);
          const delay = marker ? (server.markerDelay ?? 0) : 0;
          if (marker) server.markerDelay = 0;
          if (marker && server.markerFails) {
            server.markerFails -= 1;
            return {
              delay,
              status: 503,
              body: { code: 'unavailable', message: 'The instance failed.' },
            };
          }
          server.onReadState?.();
          return { delay, body: readState(body) };
        }
        case 'MarkNotificationsRead':
          if (server.markFails) {
            server.markFails -= 1;
            return {
              status: 500,
              body: { code: 'internal', message: 'The instance failed.' },
            };
          }
          {
            // Never past the notification itself, nor backwards.
            const item = find(body.notificationId);
            if (!item) return { status: 404, body: { code: 'not_found' } };
            const seen = {
              at:
                typeof body.activityAt === 'string' &&
                body.activityAt < item.activityAt
                  ? body.activityAt
                  : item.activityAt,
              id: item.id,
            };
            if (isAfter(seen, server.readThrough)) server.readThrough = seen;
          }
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
          if (server.deviceFails)
            return {
              delay: server.deviceFails.delay,
              status: 500,
              body: { code: 'internal', message: 'The instance failed.' },
            };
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

test('marks nothing read while the app is not in use', async () => {
  const server = instance(2);
  const app = await openNotifications(server);
  await app.waitUntil(() => server.rpc('MarkNotificationsRead').length === 1);
  await app.setLifecycle('inactive');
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
  await app.waitUntil(() => server.rpc('ListNotifications').length >= 2);
  await app.wait(2_000);
  expect(server.rpc('MarkNotificationsRead')).toHaveLength(1);
  // In use again, but with an App over the whole UI.
  await app.host.send('hatch.host.covered', { covered: true });
  await app.setLifecycle('active');
  await app.wait(2_000);
  expect(server.rpc('MarkNotificationsRead')).toHaveLength(1);
  await app.host.send('hatch.host.covered', { covered: false });
  await app.waitUntil(() => server.rpc('MarkNotificationsRead').length === 2);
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
  for (let step = 0; step < 20 && unreadAfter(server).length > 0; step += 1)
    await app.wait(500);
  expect(server.rpc('MarkNotificationsRead')).toHaveLength(3);
  expect(unreadAfter(server)).toHaveLength(0);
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
  expect(unreadAfter(server)).toHaveLength(2);
  // Back online: showing the stream again asks once more.
  await app.press('text:Agent');
  await app.press('text:Notifications');
  for (let step = 0; step < 20 && unreadAfter(server).length > 0; step += 1)
    await app.wait(500);
  expect(unreadAfter(server)).toHaveLength(0);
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
  server.events.push(
    JSON.stringify({ type: 'notification.deleted', notificationId: 'n3' }),
  );
  await app.wait(40_000);
  await app.waitFor('text:Tomatoes are ripe');
  await app.waitFor('text:1 unread below');
  expect(app.shows('text:Pick the beans?')).toBe(false);
});

/** 58 unread, the first of them (Reading 2) in a page the stream does not
 * load first. */
function olderUnread(): Server {
  const server = instance(0);
  server.items.unshift(...readings());
  readAllBut(server, 58);
  return server;
}

/** Deletes `id` elsewhere, and waits for its event. */
async function deleteElsewhere(app: App, server: Server, id: string) {
  server.items = server.items.filter((item) => item.id !== id);
  server.events.push(
    JSON.stringify({ type: 'notification.deleted', notificationId: id }),
  );
  await app.wait(40_000);
}

/** The first reading the stream lists under `divider`. */
function readingBelow(app: App, divider: string): string | undefined {
  const texts = app.texts();
  return texts
    .slice(texts.indexOf(divider))
    .find((text) => text.startsWith('Reading '));
}

test('follows the read state as an unread one moves to the newest and the first is deleted', async () => {
  const server = olderUnread();
  const app = await openNotifications(server);
  await app.waitFor('text:58 unread · Jump to where you left off');
  // Reading 5, unread in a page not loaded, is edited: it moves to the
  // newest, and is still unread.
  Object.assign(
    server.items.find((item) => item.id === 'old5')!,
    {
      activityAt: at(20),
      editedAt: at(20),
      revision: 2,
      earlierVersions: 1,
    },
  );
  server.events.push(
    JSON.stringify({ type: 'notification.updated', notificationId: 'old5' }),
  );
  await app.wait(40_000);
  await app.waitFor('text:Reading 5');
  await app.press('text:58 unread · Jump to where you left off');
  await app.waitFor('text:58 unread below');
  await deleteElsewhere(app, server, 'old2');
  await app.waitFor('text:57 unread below');
  expect(readingBelow(app, '57 unread below')).toBe('Reading 3');
});

test('counts an unread one deleted in a page not loaded, and jumps past a deleted first one', async () => {
  const server = olderUnread();
  const app = await openNotifications(server);
  await app.waitFor('text:58 unread · Jump to where you left off');
  await deleteElsewhere(app, server, 'old5');
  await app.waitFor('text:57 unread · Jump to where you left off');
  await app.press('text:57 unread · Jump to where you left off');
  await app.waitFor('text:57 unread below');
  await deleteElsewhere(app, server, 'old2');
  await app.waitFor('text:56 unread below');
  expect(readingBelow(app, '56 unread below')).toBe('Reading 3');
});

/** 24 notifications on one page, the last 20 unread, from Reading 4. */
function oneFullPage(): Server {
  const server = instance(0);
  server.items.unshift(...readings().slice(0, 20));
  readAllBut(server, 20);
  return server;
}

test('asks the marker again after failed reads, and jumps past a first one deleted then', async () => {
  const server = oneFullPage();
  const app = await openNotifications(server);
  await app.waitFor('text:20 unread · Jump to where you left off');
  // This device's mark has landed: only the marker still counts them.
  await app.waitUntil(() => server.rpc('MarkNotificationsRead').length > 0);
  // The marker's reads after the deletion fail.
  server.markerFails = 2;
  await deleteElsewhere(app, server, 'old4');
  await app.waitFor('text:19 unread · Jump to where you left off');
  await app.press('text:19 unread · Jump to where you left off');
  await app.waitFor('text:19 unread below');
  expect(readingBelow(app, '19 unread below')).toBe('Reading 5');
  expect(
    app.shows('text:The first unread notification is too far back to load.'),
  ).toBe(false);
});

test('jumps past a first one deleted while the marker is asked again', async () => {
  const server = oneFullPage();
  const app = await openNotifications(server);
  await app.waitFor('text:20 unread · Jump to where you left off');
  await app.waitUntil(() => server.rpc('MarkNotificationsRead').length > 0);
  // The marker answers late (within the request timeout) after the
  // deletion; the stream already left Reading 4 out.
  server.markerDelay = 20_000;
  server.items = server.items.filter((item) => item.id !== 'old4');
  server.events.push(
    JSON.stringify({ type: 'notification.deleted', notificationId: 'old4' }),
  );
  const lists = server.rpc('ListNotifications').length;
  for (
    let step = 0;
    step < 80 && server.rpc('ListNotifications').length === lists;
    step += 1
  )
    await app.wait(500);
  await app.press('text:20 unread · Jump to where you left off');
  // The jump waits for the marker's late answer.
  await app.wait(25_000);
  await app.waitFor('text:19 unread below');
  expect(readingBelow(app, '19 unread below')).toBe('Reading 5');
  expect(
    app.shows('text:The first unread notification is too far back to load.'),
  ).toBe(false);
});

test('keeps the divider after failed marker reads when the first unread is deleted', async () => {
  const server = instance(3);
  const app = await openNotifications(server);
  await app.waitFor('text:3 unread below');
  server.markerFails = 2;
  await deleteElsewhere(app, server, 'n2');
  await app.waitFor('text:2 unread below');
  // Still above the first unread one left, not above the next.
  const texts = app.texts();
  const divider = texts.indexOf('2 unread below');
  expect(texts.slice(divider + 1).find((text) => text.endsWith('?'))).toBe(
    'Pick the beans?',
  );
  expect(texts.indexOf('Pick the beans?')).toBeGreaterThan(divider);
  expect(texts.indexOf('Weekly report')).toBeLessThan(divider);
});

test('says a jump could not load when its marker reads fail, and jumps on Try again', async () => {
  const server = oneFullPage();
  const app = await openNotifications(server);
  await app.waitFor('text:20 unread · Jump to where you left off');
  await app.waitUntil(() => server.rpc('MarkNotificationsRead').length > 0);
  // Reading 4, the first unread one, is deleted, and every read of the
  // marker fails from then on: it still names Reading 4.
  server.markerFails = 1_000;
  server.items = server.items.filter((item) => item.id !== 'old4');
  server.events.push(
    JSON.stringify({ type: 'notification.deleted', notificationId: 'old4' }),
  );
  const lists = server.rpc('ListNotifications').length;
  for (
    let step = 0;
    step < 80 && server.rpc('ListNotifications').length === lists;
    step += 1
  )
    await app.wait(500);
  await app.press('text:20 unread · Jump to where you left off');
  await app.waitFor("text:Couldn't load notifications");
  expect(
    app.shows('text:The first unread notification is too far back to load.'),
  ).toBe(false);
  server.markerFails = 0;
  await app.press('text:Try again');
  await app.waitFor('text:19 unread below');
  expect(readingBelow(app, '19 unread below')).toBe('Reading 5');
  expect(
    app.shows('text:The first unread notification is too far back to load.'),
  ).toBe(false);
});

// Nothing reaches the instance after sign-out. Its Instance refuses every
// request once let go, so this cannot tell whether the marker still asks
// it; the section state's tests show it does not.
test('asks the marker no more once signed out while its reads fail or are out', async () => {
  const server = instance(3);
  const app = await openNotifications(server);
  await app.waitFor('text:3 unread below');
  const markerAsks = () =>
    server
      .rpc('GetNotificationReadState')
      .filter((body) => Boolean(body.after || body.afterTime)).length;
  // The marker's reads after the deletion fail, and it is asked again.
  server.markerFails = 1_000;
  await deleteElsewhere(app, server, 'n2');
  // One more read is out when the user signs out.
  server.markerFails = 0;
  server.markerDelay = 20_000;
  const asked = markerAsks();
  for (let step = 0; step < 80 && markerAsks() === asked; step += 1)
    await app.wait(500);
  expect(markerAsks()).toBe(asked + 1);
  await app.host.send('hatch.host.session.changed', null);
  await app.waitFor(
    'text:Sign in to your Hatch instance in the app to see your chats.',
  );
  const after = markerAsks();
  await app.wait(120_000);
  expect(markerAsks()).toBe(after);
});

test('drops what a jump answers once a detail covers the stream', async () => {
  const server = oneFullPage();
  const app = await openNotifications(server);
  await app.waitFor('text:20 unread · Jump to where you left off');
  await app.waitUntil(() => server.rpc('MarkNotificationsRead').length > 0);
  // The jump's read of the marker fails late (within the request timeout).
  server.markerFails = 1;
  server.markerDelay = 20_000;
  await app.press('text:20 unread · Jump to where you left off');
  await app.press('text:Details >> nth=0');
  await app.wait(25_000);
  expect(app.shows("text:Couldn't load notifications")).toBe(false);
  expect(app.shows('text:Try again')).toBe(false);
});

test('counts once a deletion made between the stream and read state reads', async () => {
  const server = olderUnread();
  // Deleted after the stream was first read, as the read state is asked
  // for; its event comes later.
  let listed = false;
  server.onList = () => {
    listed = true;
  };
  server.onReadState = () => {
    if (!listed) return;
    server.onReadState = undefined;
    server.items = server.items.filter((item) => item.id !== 'n3');
    server.events.push(
      JSON.stringify({ type: 'notification.deleted', notificationId: 'n3' }),
    );
  };
  const app = await openNotifications(server);
  await app.waitFor('text:57 unread · Jump to where you left off');
  await app.wait(40_000);
  await app.waitUntil(() => !app.shows('text:Pick the beans?'));
  await app.wait(1_000);
  expect(app.shows('text:57 unread · Jump to where you left off')).toBe(true);
});

test('jumps past the first unread one deleted while its page loads', async () => {
  const server = olderUnread();
  const app = await openNotifications(server);
  await app.waitFor('text:58 unread · Jump to where you left off');
  // Deleted elsewhere as the jump asks for the page that held it.
  server.onList = (request, when) => {
    if (!request.cursor || when !== 'before') return;
    server.onList = undefined;
    server.items = server.items.filter((item) => item.id !== 'old2');
    server.events.push(
      JSON.stringify({ type: 'notification.deleted', notificationId: 'old2' }),
    );
  };
  await app.press('text:58 unread · Jump to where you left off');
  await app.waitFor('text:57 unread below');
  expect(readingBelow(app, '57 unread below')).toBe('Reading 3');
  expect(
    app.shows('text:The first unread notification is too far back to load.'),
  ).toBe(false);
});

test('counts two deletions at once, and one made here while a reload is out', async () => {
  const server = instance(4);
  const app = await openNotifications(server);
  await app.waitFor('text:4 unread below');
  server.items = server.items.filter(
    (item) => item.id !== 'n1' && item.id !== 'n2',
  );
  server.events.push(
    JSON.stringify({ type: 'notification.deleted', notificationId: 'n1' }),
    JSON.stringify({ type: 'notification.deleted', notificationId: 'n2' }),
  );
  await app.wait(40_000);
  await app.waitFor('text:2 unread below');
  // An edit elsewhere reloads the stream, slowly; Pick the beans? is
  // deleted here meanwhile.
  server.listDelay = 20_000;
  server.events.push(
    JSON.stringify({ type: 'notification.updated', notificationId: 'n4' }),
  );
  const lists = server.rpc('ListNotifications').length;
  for (
    let step = 0;
    step < 80 && server.rpc('ListNotifications').length === lists;
    step += 1
  )
    await app.wait(500);
  await app.press('label:More for “Pick the beans?”');
  await app.press('text:Details >> nth=2');
  await app.waitFor('text:Deliveries (2)');
  await app.waitUntil(() => !app.shows('text:Details'));
  await app.press('label:Delete');
  await app.waitFor('text:Delete “Pick the beans?”?');
  await app.press('text:Delete');
  await app.waitUntil(() => !app.shows('text:Pick the beans?'));
  await app.wait(30_000);
  await app.waitFor('text:1 unread below');
  const texts = app.texts();
  expect(texts[texts.indexOf('1 unread below') + 1]).toBeDefined();
  expect(app.shows('text:Tomatoes are ripe')).toBe(true);
});

test('deletes a notification from its detail after asking, and unmarks it', async () => {
  // It is the first of two unread.
  const server = instance(2);
  const app = await openNotifications(server, {
    host: host(['commands', 'notifications.deleted'], {
      'hatch.host.notifications.deleted': null,
    }),
  });
  await app.press('label:More for “Pick the beans?”');
  // The menu's, after the four notifications' own buttons.
  await app.press('text:Details >> nth=4');
  await app.waitFor('text:Deliveries (2)');
  // The row menu has finished closing.
  await app.waitUntil(() => !app.shows('text:Details'));
  await app.press('label:Delete');
  await app.waitFor('text:Delete “Pick the beans?”?');
  // The app's menu goes back from no page under a dialog.
  await app.host.send('hatch.host.command', { command: 'back' });
  expect(app.shows('text:Delete “Pick the beans?”?')).toBe(true);
  expect(app.shows('text:Deliveries (2)')).toBe(true);
  await app.host.send('hatch.host.command', { command: 'toggleSidebar' });
  expect(app.shows('label:Show sidebar')).toBe(false);
  await app.press('text:Delete');
  await app.waitUntil(() => server.rpc('DeleteNotification').length === 1);
  expect(server.rpc('DeleteNotification')[0]).toEqual({ id: 'n3' });
  await app.waitUntil(() => !app.shows('text:Pick the beans?'));
  // The one left unread is marked, and counted, alone.
  await app.waitFor('text:1 unread below');
  // The host hears of it once, and of those deleted elsewhere, for the pushes
  // the device still shows: one the stream names, and one it missed, which
  // the list read next no longer has.
  await deleteElsewhere(app, server, 'n2');
  server.items = server.items.filter((item) => item.id !== 'n1');
  server.events.push(
    JSON.stringify({ type: 'notification.updated', notificationId: 'n4' }),
  );
  await app.wait(40_000);
  expect(
    app.host
      .posts()
      .filter((post) => post.name === 'hatch.host.notifications.deleted')
      .map((post) => post.data),
  ).toEqual([
    { notificationIds: ['n3'] },
    { notificationIds: ['n2'] },
    { notificationIds: ['n1'] },
  ]);
});

test('offers no Delete on a detail deleted elsewhere', async () => {
  const server = instance();
  const app = await openNotifications(server);
  await app.press('label:More for “Pick the beans?”');
  await app.press('text:Details >> nth=4');
  await app.waitFor('text:Deliveries (2)');
  await app.waitUntil(() => !app.shows('text:Details'));
  expect(app.shows('label:Delete')).toBe(true);
  server.items = server.items.filter((item) => item.id !== 'n3');
  server.events.push(
    JSON.stringify({ type: 'notification.deleted', notificationId: 'n3' }),
  );
  for (
    let step = 0;
    step < 80 && !app.shows('text:Notification not found');
    step += 1
  )
    await app.wait(500);
  expect(app.shows('text:Notification not found')).toBe(true);
  expect(app.shows('label:Delete')).toBe(false);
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
  for (const options of [{}, { platform: 'ios', width: 390, height: 844 }]) {
    const server = instance();
    server.revisions = () => ({
      body: {
        revisions: [
          {
            revision: 1,
            format: 'text',
            title: 'Tomatoes are nearly ripe',
            body: 'Bed 3 has 14 ripe tomatoes.',
            activityAt: at(0),
            replacedAt: at(4),
          },
        ],
      },
    });
    const app = await openNotifications(server, options as OpenOptions);
    await app.press('text:Edited once · View history');
    await app.waitFor('text:Original');
    expect(app.shows('text:Bed 3 has 14 ripe tomatoes.')).toBe(true);
    // Its own title: the page names only the current version's.
    expect(app.shows('text:Tomatoes are nearly ripe')).toBe(true);
    expect(app.shows('text:/^Changed from the version before: .*Text/i')).toBe(
      true,
    );
  }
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

/** The answers a page of versions carries for `item`, as the instance
 * gives them. */
const answerOf = (item: Item | undefined) =>
  item?.response ? [item.response] : [];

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
        // The first page carries the current round's answer too.
        responses: cursor ? [] : answerOf(tomatoes),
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
  Object.assign(tomatoes, {
    revision: 4,
    reply: PICK_REPLY,
    respondedAt: at(30),
    response: pickedToday(),
  });
  server.events.push(
    JSON.stringify({ type: 'notification.updated', notificationId: 'n4' }),
  );
  const reads = server.rpc('GetNotification').length;
  await app.wait(40_000);
  await app.waitUntil(() => server.rpc('GetNotification').length > reads);
  await app.waitFor(
    'text:Avery Example answered “Pick today” in the desktop app',
  );
  expect(app.shows('text:Version 1 of the tomatoes.')).toBe(true);
  expect(app.shows('text:Show earlier versions')).toBe(false);
});

test('reads the history again when its page answers a version it did not list', async () => {
  const server = instance();
  const tomatoes = pagedHistory(server, 3);
  Object.assign(tomatoes, { reply: PICK_REPLY });
  const pages = server.revisions!;
  let edited = false;
  server.revisions = (request) => {
    if (edited) return pages(request);
    // The instance reads the versions before an edit that keeps the
    // question and the answer to it, and the answers after both.
    edited = true;
    const before = pages(request);
    Object.assign(tomatoes, {
      revision: 5,
      earlierVersions: 3,
      body: 'Bed 3 has 20 ripe tomatoes.',
      respondedAt: at(30),
      response: pickedToday(),
    });
    return {
      ...before,
      body: {
        ...(before.body as Record<string, unknown>),
        responses: answerOf(tomatoes),
      },
    };
  };
  const app = await openNotifications(server);
  await app.press('text:Edited 2 times · View history');
  await app.waitFor('text:Bed 3 has 20 ripe tomatoes.');
  await app.waitFor('text:Version 3 of the tomatoes.');
  expect(
    app.shows('text:Avery Example answered “Pick today” in the desktop app'),
  ).toBe(true);
  expect(server.rpc('ListNotificationRevisions')).toHaveLength(2);
});

test('reads the history again when an earlier page answers a version it did not list', async () => {
  const server = instance();
  const tomatoes = pagedHistory(server, 3);
  Object.assign(tomatoes, { reply: PICK_REPLY });
  const pages = server.revisions!;
  const app = await openNotifications(server);
  await app.press('text:Edited 2 times · View history');
  await app.waitFor('text:Version 2 of the tomatoes.');
  server.revisions = (request) => {
    const page = pages(request);
    if (!request.cursor) return page;
    // The round spans pages: an older page read after an edit that kept
    // the question, and an answer to it, carries that answer.
    server.revisions = pages;
    Object.assign(tomatoes, {
      revision: 5,
      earlierVersions: 3,
      body: 'Bed 3 has 20 ripe tomatoes.',
      respondedAt: at(30),
      response: pickedToday(),
    });
    return {
      ...page,
      body: {
        ...(page.body as Record<string, unknown>),
        responses: answerOf(tomatoes),
      },
    };
  };
  await app.press('text:Show earlier versions');
  await app.waitFor('text:Bed 3 has 20 ripe tomatoes.');
  await app.waitFor('text:Version 3 of the tomatoes.');
  expect(
    app.shows('text:Avery Example answered “Pick today” in the desktop app'),
  ).toBe(true);
});

test('shows the earlier page once the history is read again for an answer it carried', async () => {
  const server = instance();
  const tomatoes = pagedHistory(server, 3);
  Object.assign(tomatoes, { reply: PICK_REPLY });
  const pages = server.revisions!;
  const app = await openNotifications(server);
  await app.press('text:Edited 2 times · View history');
  await app.waitFor('text:Version 2 of the tomatoes.');
  server.revisions = (request) => {
    const page = pages(request);
    if (!request.cursor) return page;
    // The older page is read after an answer to the round it spans: a
    // revision, but no version, so the pages stay as they were.
    server.revisions = pages;
    Object.assign(tomatoes, {
      revision: 4,
      respondedAt: at(30),
      response: pickedToday(),
    });
    return {
      ...page,
      body: {
        ...(page.body as Record<string, unknown>),
        responses: answerOf(tomatoes),
      },
    };
  };
  await app.press('text:Show earlier versions');
  // Without pressing Show earlier again.
  await app.waitFor('text:Version 1 of the tomatoes.');
  expect(
    app.shows('text:Avery Example answered “Pick today” in the desktop app'),
  ).toBe(true);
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
  await app.type('label:Search Apps', 'compost');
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
  expect(app.value('label:Search Apps')).toBe('');
});

test('opens a page of the settings a notification links to', async () => {
  const server = instance();
  for (const item of server.items)
    if (item.id === 'n4') item.url = 'hatch://settings/backends';
  const app = await openNotifications(server, {
    host: host(['url.open'], { 'hatch.host.url.open': { opened: true } }),
  });
  await app.press('text:Open link');
  await app.waitUntil(() => server.rpc('ListAppBackends').length > 0);
  expect(
    app.host.calls().some((call) => call.name === 'hatch.host.url.open'),
  ).toBe(false);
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
  // The dialog's, not the note's under the switch: a selector looks in the
  // top modal first.
  await app.press('text:Open settings >> nth=0');
  await app.waitUntil(() => !app.shows('text:Notifications are off'));
  await app.waitUntil(() =>
    app.host
      .calls()
      .some((call) => call.name === 'hatch.host.push.openSettings'),
  );
});

test('drops a device lookup once push turns off', async () => {
  const server = instance();
  const app = await openNotifications(server, {
    host: host(['push'], {
      'hatch.host.push.get': { enabled: true, permission: 'granted' },
    }),
  });
  // A lookup that fails while push is on shows, with Try again.
  server.deviceFails = { delay: 0 };
  await app.press('label:Notification settings');
  await app.waitFor("text:Couldn't load this device from the instance");
  // Turning push off takes it away: there is no device to look up.
  await app.host.send('hatch.host.push.changed', {
    enabled: false,
    permission: 'granted',
  });
  await app.waitUntil(
    () => !app.shows("text:Couldn't load this device from the instance"),
  );
  // One asked while push was on and failing after it turned off shows
  // nothing either.
  // (Long enough on the test's clock that it is still out when push turns
  // off, and within the UI's request timeout.)
  server.deviceFails = { delay: 20_000 };
  await app.host.send('hatch.host.push.changed', {
    enabled: true,
    permission: 'granted',
  });
  await app.waitUntil(() => server.rpc('GetCurrentDevice').length === 2);
  await app.host.send('hatch.host.push.changed', {
    enabled: false,
    permission: 'granted',
  });
  await app.wait(25_000);
  expect(app.shows("text:Couldn't load this device from the instance")).toBe(
    false,
  );
});

test('closes the rename dialog when push turns off', async () => {
  const server = instance();
  const app = await openNotifications(server, {
    host: host(['push'], {
      'hatch.host.push.get': { enabled: true, permission: 'granted' },
    }),
  });
  await app.press('label:Notification settings');
  await app.press('text:Avery’s Mac');
  await app.waitFor('text:Name this device');
  await app.host.send('hatch.host.push.changed', {
    enabled: false,
    permission: 'granted',
  });
  await app.waitUntil(() => !app.shows('text:Name this device'));
});

test('starts no device lookup queued while push was on once it is off', async () => {
  const server = instance();
  const app = await openNotifications(server, {
    host: host(['push'], {
      'hatch.host.push.get': { enabled: true, permission: 'granted' },
    }),
  });
  // The first lookup is slow (on the test's clock, within the request
  // timeout); a second waits behind it, and push turns off before it
  // starts.
  server.deviceFails = { delay: 20_000 };
  await app.press('label:Notification settings');
  await app.waitUntil(() => server.rpc('GetCurrentDevice').length === 1);
  await app.host.send('hatch.host.push.changed', {
    enabled: true,
    permission: 'granted',
  });
  await app.host.send('hatch.host.push.changed', {
    enabled: false,
    permission: 'granted',
  });
  await app.wait(45_000);
  expect(server.rpc('GetCurrentDevice')).toHaveLength(1);
  expect(app.shows("text:Couldn't load this device from the instance")).toBe(
    false,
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

test('says push is not available where the host has none', async () => {
  const app = await open('./main.tsx', {
    platform: 'ios',
    network: instance(3).network,
    host: host(),
    clock: {},
  });
  await app.waitFor('label:Notifications, 3');
  await app.press('label:Notifications, 3');
  await app.press('label:Notification settings');
  await app.waitFor("text:/^Push isn't available here$/i");
});

test('says on a computer that notifications show while the app runs', async () => {
  const app = await openNotifications(instance());
  await app.press('label:Notification settings');
  await app.waitFor('text:Notifications show while Hatch runs');
  expect(app.shows("text:Push isn't available here")).toBe(false);
});

test('draws the unread count on the tabs at the top of a narrow window', async () => {
  for (const platform of ['macos', 'windows'] as const) {
    const app = await open('./main.tsx', {
      platform,
      width: 520,
      height: 700,
      network: instance(3).network,
      host: host(),
      clock: {},
    });
    await app.waitFor('label:Notifications, 3');
    expect(app.texts()).toContain('3');
  }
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

test('shows the notification and the App links name, on a host without push', async () => {
  const server = instance();
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: server.network,
    host: host(['links', 'apps.open', 'apps.close'], {
      'hatch.host.apps.open': { sessionId: 's1' },
      'hatch.host.apps.close': {},
    }),
    clock: {},
  });
  // From the Desk, before Notifications ever showed.
  await app.host.send('hatch.host.link.open', {
    path: '/notifications/log/n3',
  });
  await app.waitFor('text:Wait a week');
  expect(app.shows('text:Deliveries (2)')).toBe(true);
  // An App at its route, as a pinned App opens.
  await app.host.send('hatch.host.link.open', {
    path: '/app/seed-swap#plots/3',
  });
  await app.waitUntil(() =>
    app.host.calls().some((call) => call.name === 'hatch.host.apps.open'),
  );
  const call = app.host
    .calls()
    .find((entry) => entry.name === 'hatch.host.apps.open');
  expect(call?.data).toMatchObject({ slug: 'seed-swap', route: 'plots/3' });
});

test('tells a phone to read the theme again when it may have changed elsewhere', async () => {
  for (const platform of ['ios', 'macos'] as const) {
    const server = instance();
    const app = await openNotifications(server, {
      platform,
      ...(platform === 'ios' ? { width: 390, height: 844 } : {}),
      host: host(['theme'], { 'hatch.host.theme.changed': null }),
    });
    const told = () =>
      app.host
        .posts()
        .filter((post) => post.name === 'hatch.host.theme.changed').length;
    // The desktop host follows its user's theme by itself.
    const expected = platform === 'ios' ? 1 : 0;
    await app.wait(100);
    const before = told();
    for (const [index, type] of [
      'theme.updated',
      'themes.updated',
      'app.updated',
    ].entries()) {
      server.events.push(JSON.stringify({ type }));
      await app.wait(40_000);
      expect(told()).toBe(before + expected * Math.min(index + 1, 2));
    }
  }
});

test('lists deliveries by source, kind and state in the log, and retries those that failed', async () => {
  const server = instance();
  Object.assign(server.items[0]!, { status: 'failed' });
  const app = await openNotifications(server);
  const asked = () =>
    server.rpc('ListNotifications').filter((body) => body.order === 'created');
  await app.press('label:Delivery log');
  await app.waitFor('text:Weekly report: 5 waterings');
  expect(asked()[0]).toEqual({ limit: 50, order: 'created' });

  // Another source has other kinds, and none of the kind chosen before.
  await app.press('label:Kind');
  await app.press('text:Offer · offer');
  await app.waitFor('text:No matching notifications');
  await app.press('label:Source');
  expect(app.shows('text:Sent by people')).toBe(true);
  await app.press('text:Garden');
  await app.waitFor('text:Weekly report: 5 waterings');
  expect(asked().at(-1)).toEqual({
    limit: 50,
    order: 'created',
    sourceType: 'channel',
    sourceId: 'ch1',
  });
  await app.press('label:Kind');
  expect(app.shows('text:Offer · offer')).toBe(false);
  await app.press('text:Report · report');
  await app.press('label:Delivery');
  // The list's badge reads the same.
  await app.press('text:Failed >> nth=1');
  await app.waitUntil(() => asked().at(-1)?.status === 'failed');
  expect(asked().at(-1)).toMatchObject({ sourceId: 'ch1', kind: 'report' });
  await app.press('label:Reply');
  await app.press('text:Answered');
  await app.waitUntil(() => asked().at(-1)?.replyState === 'answered');
  await app.press('label:Clear Reply');
  await app.waitUntil(() => !('replyState' in asked().at(-1)!));

  await app.press('text:Weekly report: 5 waterings');
  await app.waitFor('text:Answer deliveries (2)');
  expect(app.shows('text:week-49')).toBe(true);
  expect(app.shows('text:Webhook · 3 attempts · HTTP 502')).toBe(true);
  // A destination that is gone takes no retry; an Agent chat does.
  expect(app.shows('text:Webhook · removed')).toBe(true);
  await app.press('text:Retry >> nth=0');
  await app.waitUntil(() => server.retried.length === 1);
  await app.waitUntil(() => !app.shows('text:Retry >> nth=1'));
  await app.press('text:Retry');
  await app.waitUntil(() => server.retried.length === 2);
  await app.waitUntil(() => !app.shows('text:Retry'));
  expect(server.retried).toEqual(['r1', 'd2']);

  // Back to the log as it was left.
  await app.back();
  await app.waitFor('text:Weekly report: 5 waterings');
  expect(app.shows('text:Report · report')).toBe(true);
});

test('opens the delivery log a link names, over the stream', async () => {
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 760,
    network: instance().network,
    host: host(['links']),
    clock: {},
  });
  await app.host.send('hatch.host.link.open', { path: '/notifications/log' });
  await app.waitFor('text:Weekly report: 5 waterings');
  await app.back();
  await app.waitFor('text:Tomatoes are ripe');
  expect(app.shows('label:Delivery log')).toBe(true);
});

test('deletes a notification from the log, and offers the settings where it lists none', async () => {
  const server = instance();
  const app = await openNotifications(server);
  server.items = server.items.filter((item) => item.id === 'n1');
  await app.press('label:Delivery log');
  await app.rightClick('text:Weekly report: 5 waterings');
  await app.press('text:Delete');
  await app.waitFor('text:Delete “Weekly report: 5 waterings”?');
  // The row's menu has closed: only the dialog's button is left.
  await app.waitUntil(() => !app.shows('text:Delete >> nth=1'));
  await app.press('text:Delete');
  // Before the platform's event says so.
  await app.waitUntil(() => server.rpc('DeleteNotification').length === 1);
  await app.waitUntil(() => !app.shows('text:Weekly report: 5 waterings'));
  await app.press('text:Set up delivery');
  await app.waitFor('text:Notification settings');
  await app.back();
  await app.waitFor('text:Set up delivery');
});
