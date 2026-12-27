/**
 * The Notifications section's data: reply forms and answers read from the
 * instance's JSON exactly as the platform reads its own messages, and the
 * section's state in the orderings an NSH test cannot reach (each of its
 * steps waits until the app is quiet): reads and marks of the read state
 * while another is out, a jump while the marker is asked again or its
 * reads fail, the marker let go with a read out or to be asked again, a
 * reload over every page loaded, notifications a reload no
 * longer lists, an instance from before answers could say `desktop`, and
 * the event stream following a refused token.
 */
import { create, fromJson, toJson } from '@bufbuild/protobuf';
import type { JsonValue } from '@bufbuild/protobuf';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NotificationAnswerSchema,
  NotificationReplySchema,
} from '../../hatch-platform-api/gen/hatch/platform/v1/notification_pb';
import {
  answersFromMessages,
  replyFromMessage,
} from '../../hatch-platform-api/notification-reply-proto';
import { UiError } from '../app/core/errors';
import {
  answersFromJson,
  answersToJson,
  contentRevision,
  replyFromJson,
} from '../app/core/notifications';
import type {
  NotificationEvent,
  NotificationReadState,
  NotificationSummary,
} from '../app/core/notifications';
import type { Ctx } from '../app/screens/ctx';
import {
  createNotifications,
  mergeReloaded,
  missingFromPage,
} from '../app/screens/notifications-state';

vi.mock('nsh', () => ({
  signal<T>(initial: T) {
    let value = initial;
    const read = () => value;
    read.set = (next: T) => {
      value = next;
    };
    return read;
  },
  untracked: <T>(read: () => T) => read(),
}));

/** Reply forms as senders write them, edge cases included. */
const REPLIES = [
  {
    fields: [
      {
        id: 'pick',
        type: 'buttons',
        options: [
          { id: 'yes', label: 'Pick today', primary: true },
          { id: 'no', label: 'Skip', destructive: true },
        ],
      },
    ],
  },
  {
    submitLabel: 'Confirm',
    fields: [
      {
        id: 'slot',
        type: 'single',
        label: 'When?',
        description: 'Bed 2',
        defaults: ['dusk'],
        options: [
          { id: 'now', label: 'Now', badge: 'Fast' },
          { id: 'dusk', label: 'At dusk', note: 'after 7 pm' },
        ],
      },
      {
        id: 'beds',
        type: 'multiple',
        required: false,
        defaults: ['b1'],
        minSelected: 1,
        maxSelected: 2,
        options: [
          { id: 'b1', label: 'Bed 1' },
          { id: 'b2', label: 'Bed 2' },
          { id: 'b3', label: 'Bed 3' },
        ],
      },
      {
        id: 'note',
        type: 'text',
        required: false,
        placeholder: 'Optional',
        multiline: true,
        maxLength: 200,
      },
      { id: 'why', type: 'text' },
      // A type this build does not know.
      { id: 'when', type: 'date', options: [{ id: 'a', label: 'A' }] },
    ],
  },
];

describe('reply forms and answers', () => {
  it('read as the platform reads its own messages', () => {
    for (const input of REPLIES) {
      const message = create(
        NotificationReplySchema,
        input as Parameters<typeof create<typeof NotificationReplySchema>>[1],
      );
      expect(replyFromJson(toJson(NotificationReplySchema, message))).toEqual(
        replyFromMessage(message),
      );
    }
  });

  it('go to the instance and come back as they were', () => {
    const answers = { slot: 'now', beds: ['b1', 'b3'], note: 'Use the can' };
    const wire = answersToJson(answers) as Record<string, JsonValue>;
    const messages = Object.fromEntries(
      Object.entries(wire).map(([id, value]) => [
        id,
        fromJson(NotificationAnswerSchema, value),
      ]),
    );
    expect(answersFromMessages(messages)).toEqual(answers);
    expect(
      answersFromJson(
        Object.fromEntries(
          Object.entries(messages).map(([id, message]) => [
            id,
            toJson(NotificationAnswerSchema, message),
          ]),
        ),
      ),
    ).toEqual(answers);
  });
});

const ITEM: NotificationSummary = {
  id: 'n1',
  sourceType: 'channel',
  sourceId: 'ch1',
  sourceName: 'Garden',
  kind: 'harvest',
  kindName: 'Harvest',
  format: 'text',
  title: 'Tomatoes are ripe',
  body: null,
  summary: null,
  markdown: null,
  content: null,
  text: null,
  url: null,
  occurredAt: '2026-12-07T09:00:00.000Z',
  status: 'delivered',
  priority: 0,
  editedAt: null,
  revision: 1,
  earlierVersions: 0,
  recalledAt: null,
  reply: null,
  replyRound: 1,
  respondedAt: null,
  response: null,
  activityAt: '2026-12-07T09:00:00.000Z',
  createdAt: '2026-12-07T09:00:00.000Z',
  autoOpenUrl: false,
};

const item = (id: string, changes: Partial<NotificationSummary> = {}) => ({
  ...ITEM,
  id,
  ...changes,
});

describe('the revision of the content', () => {
  it('leaves out the one an answer adds, while that is the latest change', () => {
    const at = (minute: number) => `2026-12-07T09:0${minute}:00.000Z`;
    const revision = (changes: Partial<NotificationSummary>) =>
      contentRevision(item('n1', changes));
    expect(revision({})).toBe(1);
    expect(revision({ revision: 2, respondedAt: at(1) })).toBe(1);
    const edited = { revision: 3, editedAt: at(1), activityAt: at(1) };
    expect(revision({ ...edited, revision: 2 })).toBe(2);
    expect(revision({ ...edited, respondedAt: at(2) })).toBe(2);
    // Answered, then sent again as it was: a revision, but no edit.
    expect(
      revision({ revision: 3, respondedAt: at(1), activityAt: at(2) }),
    ).toBe(3);
    // Nothing answers a recalled one, whatever the times say: a recall that
    // waited for an answer is dated before it.
    for (const recalledAt of [at(3), at(1)])
      expect(revision({ ...edited, respondedAt: at(2), recalledAt })).toBe(3);
  });
});

describe('a reloaded stream', () => {
  it('keeps each unchanged notification, once, and takes changed ones', () => {
    const kept = item('n1');
    const edited = item('n2');
    const merged = mergeReloaded(
      [kept, edited],
      [item('n2', { revision: 2 }), item('n1'), item('n1')],
    );
    expect(merged.map((entry) => entry.id)).toEqual(['n2', 'n1']);
    expect(merged[1]).toBe(kept);
    expect(merged[0]).not.toBe(edited);
    expect(merged[0].revision).toBe(2);
  });
});

describe('notifications a reload no longer lists', () => {
  const minute = (value: number) =>
    new Date(Date.UTC(2026, 11, 7, 9, value)).toISOString();
  const listed = [
    item('n4', { activityAt: minute(4) }),
    item('n3', { activityAt: minute(3) }),
    item('n2', { activityAt: minute(2) }),
    item('n1', { activityAt: minute(1) }),
  ];

  it('are deleted only where the page read again covers them', () => {
    // n5 arrived and n3 was deleted; the page of two ends at n4, so n2 and
    // n1 are only past it.
    const page = [
      item('n5', { activityAt: minute(5) }),
      item('n4', { activityAt: minute(4) }),
    ];
    expect(missingFromPage(listed, page, false)).toEqual([]);
    expect(
      missingFromPage(
        listed,
        [...page, item('n2', { activityAt: minute(2) })],
        false,
      ),
    ).toEqual(['n3']);
  });

  it('are all deleted when the page read again was the last', () => {
    expect(
      missingFromPage(listed, [item('n4', { activityAt: minute(4) })], true),
    ).toEqual(['n3', 'n2', 'n1']);
  });
});

/** A promise and the hands that settle it. */
function held<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const settle = () => new Promise((done) => setTimeout(done, 0));

const readState = (unreadCount: number): NotificationReadState => ({
  readThroughId: null,
  readThroughAt: '2026-12-07T09:00:00.000Z',
  unreadCount,
  firstUnreadId: unreadCount > 0 ? 'n1' : null,
});

function state(instance: Record<string, unknown>, token = () => 't1') {
  const ctx = { host: {}, instance, token } as unknown as Ctx;
  return createNotifications(ctx, 'desktop');
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the section state', () => {
  it('reads every page loaded so far again', async () => {
    const cursors: (string | null)[] = [];
    const notifications = state({
      listNotifications: async (page: { cursor: string | null }) => {
        cursors.push(page.cursor);
        return page.cursor
          ? { items: [item('n1')], nextCursor: null }
          : { items: [item('n2')], nextCursor: 'c1' };
      },
    });
    await notifications.reload();
    await notifications.loadEarlier();
    cursors.length = 0;
    await notifications.reload();
    expect(cursors).toEqual([null, 'c1']);
    expect(notifications.items().map((entry) => entry.id)).toEqual([
      'n1',
      'n2',
    ]);
  });

  it('never lists a deleted one again from a read that began before', async () => {
    type Page = { items: NotificationSummary[]; nextCursor: string | null };
    const before = [item('n4'), item('n3'), item('n2'), item('n1')];
    const after = before.filter((entry) => entry.id !== 'n2');
    const late = held<Page>();
    const next = held<Page>();
    let reads = 0;
    let follow: ((event: NotificationEvent) => void) | null = null;
    const notifications = state({
      listNotifications: () => {
        reads += 1;
        // The second read began before the deletion and answers after it;
        // the third is still out when it does.
        if (reads === 2) return late.promise;
        if (reads === 3) return next.promise;
        return Promise.resolve({ items: before, nextCursor: null });
      },
      deleteNotification: async () => null,
      notificationReadState: async () => readState(1),
      followEvents: async (options: {
        signal: AbortSignal;
        onEvent: (event: NotificationEvent) => void;
      }) => {
        follow = options.onEvent;
        await new Promise((done) =>
          options.signal.addEventListener('abort', done),
        );
      },
    });
    const ids = () => notifications.items().map((entry) => entry.id);
    await notifications.reload();
    const stop = notifications.follow();
    await settle();
    void notifications.reload();
    await notifications.remove('n2');
    // The instance's own event for the same deletion.
    follow!({ type: 'notification.deleted', notificationId: 'n2' });
    late.resolve({ items: before, nextCursor: null });
    for (let turn = 0; turn < 10; turn += 1) await settle();
    expect(reads).toBe(3);
    expect(ids()).toEqual(['n1', 'n3', 'n4']);
    next.resolve({ items: after, nextCursor: null });
    for (let turn = 0; turn < 10; turn += 1) await settle();
    expect(ids()).toEqual(['n1', 'n3', 'n4']);
    stop();
  });

  it('never lists a deleted one from an older page asked for before', async () => {
    type Page = { items: NotificationSummary[]; nextCursor: string | null };
    const older = held<Page>();
    const again = held<Page>();
    let reads = 0;
    const notifications = state({
      listNotifications: (page: { cursor: string | null }) => {
        reads += 1;
        if (page.cursor) return older.promise;
        if (reads > 1) return again.promise;
        return Promise.resolve({
          items: [item('n4'), item('n3')],
          nextCursor: 'c1',
        });
      },
      deleteNotification: async () => null,
      notificationReadState: async () => readState(1),
    });
    const ids = () => notifications.items().map((entry) => entry.id);
    await notifications.reload();
    const loaded = notifications.loadEarlier();
    await settle();
    // Deleted while the older page that lists it is out; the reload after
    // it is still out when that page answers.
    await notifications.remove('n2');
    older.resolve({ items: [item('n2'), item('n1')], nextCursor: null });
    await loaded;
    await settle();
    expect(ids()).toEqual(['n1', 'n3', 'n4']);
    again.resolve({ items: [item('n4'), item('n3')], nextCursor: 'c1' });
    for (let turn = 0; turn < 10; turn += 1) await settle();
    expect(ids()).toEqual(['n1', 'n3', 'n4']);
  });

  it('reads and marks the read state one at a time, showing the last answer', async () => {
    const reads: ReturnType<typeof held<NotificationReadState>>[] = [];
    const marks: ReturnType<typeof held<NotificationReadState>>[] = [];
    const notifications = state({
      notificationReadState: () => {
        reads.push(held());
        return reads.at(-1)!.promise;
      },
      markNotificationsRead: () => {
        marks.push(held());
        return marks.at(-1)!.promise;
      },
    });
    notifications.readState.set(readState(3));
    // A read asked while a mark is out waits for it: sent at once, it could
    // read the position before the mark lands and answer after it.
    const marking = notifications.markRead(item('n9'));
    void notifications.refreshRead();
    await settle();
    expect(reads).toHaveLength(0);
    marks[0]!.resolve(readState(0));
    expect(await marking).toBe(true);
    await settle();
    expect(notifications.unread()).toBe(0);
    expect(reads).toHaveLength(1);
    reads[0]!.resolve(readState(0));
    await settle();
    // A mark asked while a read is out goes after it, so the read's older
    // answer never lands over the mark's.
    notifications.readState.set(readState(2));
    void notifications.refreshRead();
    await settle();
    const again = notifications.markRead(item('n10'));
    await settle();
    expect(marks).toHaveLength(1);
    reads[1]!.resolve(readState(2));
    await settle();
    expect(marks).toHaveLength(2);
    marks[1]!.resolve(readState(0));
    await again;
    await settle();
    expect(notifications.unread()).toBe(0);
  });

  it('asks the read state again when a reload finds a notification deleted', async () => {
    let listed = [item('n2'), item('n1')];
    let asked = 0;
    const notifications = state({
      listNotifications: async () => ({ items: listed, nextCursor: null }),
      notificationReadState: async () => {
        asked += 1;
        return readState(listed.length);
      },
    });
    await notifications.reload();
    expect(asked).toBe(0);
    // Deleted while the event stream was down: only the reload tells.
    listed = [item('n1')];
    await notifications.reload();
    await settle();
    expect(asked).toBe(1);
    expect(notifications.unread()).toBe(1);
    // A reload that finds nothing gone asks nothing.
    await notifications.reload();
    await settle();
    expect(asked).toBe(1);
  });

  it('jumps to the next unread one when the first left and no page remains', async () => {
    const marked: ReturnType<typeof held<NotificationReadState>>[] = [];
    let listed = [item('n3'), item('n2'), item('n1')];
    const notifications = state({
      listNotifications: async () => ({ items: listed, nextCursor: null }),
      notificationReadState: (from?: unknown) => {
        if (!from) return Promise.resolve(readState(1));
        marked.push(held());
        return marked.at(-1)!.promise;
      },
    });
    await notifications.reload();
    notifications.openMarker({ ...readState(2), firstUnreadId: 'n2' });
    marked[0]!.resolve({ ...readState(2), firstUnreadId: 'n2' });
    await settle();
    // n2 is deleted: the list drops it before the marker is asked again.
    listed = [item('n3'), item('n1')];
    await notifications.reload();
    expect(notifications.items().map((entry) => entry.id)).toEqual([
      'n1',
      'n3',
    ]);
    const jump = notifications.loadUntilUnread();
    await settle();
    for (const ask of marked.slice(1))
      ask.resolve({ ...readState(1), firstUnreadId: 'n3' });
    await settle();
    for (const ask of marked.slice(1))
      ask.resolve({ ...readState(1), firstUnreadId: 'n3' });
    expect(await jump).toBe('n3');
  });

  it('jumps to the unread one the marker names now, though the one it named is still listed', async () => {
    let first = 'n2';
    const notifications = state({
      listNotifications: async () => ({
        items: [item('n3'), item('n2'), item('n1')],
        nextCursor: null,
      }),
      notificationReadState: async () => ({
        ...readState(2),
        firstUnreadId: first,
      }),
    });
    await notifications.reload();
    notifications.openMarker({ ...readState(2), firstUnreadId: 'n2' });
    await settle();
    // n2 is deleted; the stream has not heard yet and still lists it.
    first = 'n3';
    expect(await notifications.loadUntilUnread()).toBe('n3');
  });

  it('asks the marker again once no page is left before calling it too far back', async () => {
    // Opened, read again by the reload, and the jump's first read.
    const answers = ['n2', 'n2', 'n2', 'n3'];
    let listed = [item('n3'), item('n2'), item('n1')];
    const notifications = state({
      listNotifications: async () => ({ items: listed, nextCursor: null }),
      // The marker's reads count from a position; the stream's do not.
      notificationReadState: async (from?: unknown) => ({
        ...readState(1),
        firstUnreadId: from ? (answers.shift() ?? 'n3') : 'n1',
      }),
    });
    await notifications.reload();
    notifications.openMarker({ ...readState(2), firstUnreadId: 'n2' });
    await settle();
    listed = [item('n3'), item('n1')];
    await notifications.reload();
    await settle();
    // The jump's first read still names n2, read before the deletion
    // landed; the one after the last page names n3.
    expect(await notifications.loadUntilUnread()).toBe('n3');
  });

  it('fails a jump whose marker reads fail, and jumps once they answer', async () => {
    let fails = 0;
    let first = 'n2';
    let listed = [item('n3'), item('n2'), item('n1')];
    const notifications = state({
      listNotifications: async () => ({ items: listed, nextCursor: null }),
      notificationReadState: async (from?: unknown) => {
        // Only the marker's reads (counted from a position) fail.
        if (from && fails > 0) {
          fails -= 1;
          throw new UiError('server', 'Try later.', 503);
        }
        return { ...readState(1), firstUnreadId: from ? first : 'n1' };
      },
    });
    await notifications.reload();
    notifications.openMarker({ ...readState(2), firstUnreadId: 'n2' });
    await settle();
    // n2 is deleted: the reload drops it, and its read of the marker
    // fails, so the marker still names n2.
    listed = [item('n3'), item('n1')];
    first = 'n3';
    fails = 1;
    await notifications.reload();
    await settle();
    expect(notifications.items().map((entry) => entry.id)).toEqual([
      'n1',
      'n3',
    ]);
    expect(notifications.marker()?.firstUnreadId).toBe('n2');
    // The jump's own two reads fail.
    fails = 2;
    await expect(notifications.loadUntilUnread()).rejects.toMatchObject({
      code: 'server',
    });
    // Try again, once the instance answers.
    fails = 0;
    expect(await notifications.loadUntilUnread()).toBe('n3');
    notifications.dispose();
  });

  it('answers a jump with its own read when one asked before it fails', async () => {
    const reads: ReturnType<typeof held<NotificationReadState>>[] = [];
    const notifications = state({
      listNotifications: async () => ({
        items: [item('n3'), item('n1')],
        nextCursor: null,
      }),
      notificationReadState: (from?: unknown) => {
        if (!from) return Promise.resolve(readState(1));
        reads.push(held());
        return reads.at(-1)!.promise;
      },
    });
    await notifications.reload();
    notifications.openMarker({ ...readState(2), firstUnreadId: 'n2' });
    await settle();
    // The marker's read (asked as the section opened) is still out.
    const jump = notifications.loadUntilUnread();
    await settle();
    expect(reads).toHaveLength(1);
    reads[0]!.reject(new UiError('server', 'Try later.', 503));
    await settle();
    // The jump's own read goes after it, and answers.
    expect(reads).toHaveLength(2);
    reads[1]!.resolve({ ...readState(1), firstUnreadId: 'n3' });
    expect(await jump).toBe('n3');
    notifications.dispose();
  });

  it('ends a jump, cancelled, once the marker it began with closes', async () => {
    const reads: ReturnType<typeof held<NotificationReadState>>[] = [];
    const notifications = state({
      listNotifications: async () => ({
        items: [item('n3'), item('n1')],
        nextCursor: null,
      }),
      notificationReadState: (from?: unknown) => {
        if (!from) return Promise.resolve(readState(1));
        reads.push(held());
        return reads.at(-1)!.promise;
      },
    });
    await notifications.reload();
    const opened = { ...readState(2), firstUnreadId: 'n2' };
    notifications.openMarker(opened);
    reads[0]!.resolve(opened);
    await settle();
    // The section hides while the jump's read is out, and the read fails:
    // nothing is left to report it to.
    const hidden = notifications.loadUntilUnread();
    await settle();
    notifications.closeMarker();
    reads[1]!.reject(new UiError('server', 'Try later.', 503));
    await expect(hidden).rejects.toMatchObject({ code: 'cancelled' });
    // It shows again from a new position while a jump's read is out: the
    // new opening's marker is not the old jump's to follow.
    notifications.openMarker(opened);
    await settle();
    const old = notifications.loadUntilUnread();
    await settle();
    notifications.closeMarker();
    notifications.openMarker({ ...readState(1), firstUnreadId: 'n3' });
    for (const read of reads.slice(2))
      read.resolve({ ...readState(1), firstUnreadId: 'n3' });
    await settle();
    for (const read of reads.slice(2))
      read.resolve({ ...readState(1), firstUnreadId: 'n3' });
    await expect(old).rejects.toMatchObject({ code: 'cancelled' });
    notifications.dispose();
  });

  it('asks the marker again when it names one the stream knows was deleted', async () => {
    const reads: ReturnType<typeof held<NotificationReadState>>[] = [];
    const notifications = state({
      listNotifications: async () => ({
        items: [item('n4'), item('n3'), item('n1')],
        nextCursor: null,
      }),
      notificationReadState: (from?: unknown) => {
        if (!from) return Promise.resolve(readState(1));
        reads.push(held());
        return reads.at(-1)!.promise;
      },
      deleteNotification: async () => null,
    });
    const answer = (id: string) => ({ ...readState(1), firstUnreadId: id });
    await notifications.reload();
    // The marker still names n2, deleted before the section opened.
    notifications.openMarker(answer('n2'));
    reads[0]!.resolve(answer('n2'));
    await settle();
    const jump = notifications.loadUntilUnread();
    await settle();
    reads[1]!.resolve(answer('n2'));
    await settle();
    // No page is left: the last read is out when n3 is deleted, and it
    // answers as read before the deletion.
    expect(reads).toHaveLength(3);
    await notifications.remove('n3');
    reads[2]!.resolve(answer('n3'));
    await settle();
    for (const read of reads.slice(3)) read.resolve(answer('n4'));
    await settle();
    for (const read of reads.slice(3)) read.resolve(answer('n4'));
    expect(await jump).toBe('n4');
    notifications.dispose();
  });

  it('asks the marker again after a failed read, but not after a cancelled one', async () => {
    vi.useFakeTimers();
    let asks = 0;
    let failure = new UiError('server', 'Try later.', 503);
    const notifications = state({
      notificationReadState: async () => {
        asks += 1;
        throw failure;
      },
    });
    notifications.openMarker(readState(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(asks).toBe(1);
    expect(vi.getTimerCount()).toBe(1);
    // The instance was let go (signed out): the read asked again ends
    // cancelled, and is not asked again.
    failure = new UiError('cancelled', 'The request was cancelled.');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(asks).toBe(2);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(asks).toBe(2);
  });

  it('asks the marker no more once the state is let go', async () => {
    vi.useFakeTimers();
    const reads: ReturnType<typeof held<NotificationReadState>>[] = [];
    const notifications = state({
      notificationReadState: () => {
        reads.push(held());
        return reads.at(-1)!.promise;
      },
    });
    notifications.openMarker(readState(1));
    await vi.advanceTimersByTimeAsync(0);
    // A read failed: it is to be asked again.
    reads[0]!.reject(new UiError('server', 'Try later.', 503));
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    notifications.dispose();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reads).toHaveLength(1);
    expect(notifications.openMarker(readState(1))).toBe(false);

    // Let go with a read out, which then fails as the instance is let go.
    const other = state({
      notificationReadState: () => {
        reads.push(held());
        return reads.at(-1)!.promise;
      },
    });
    other.openMarker(readState(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toHaveLength(2);
    other.dispose();
    reads[1]!.reject(new UiError('cancelled', 'The request was cancelled.'));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(reads).toHaveLength(2);
  });

  it('answers as mobile where the instance does not know desktop', async () => {
    const vias: string[] = [];
    const notifications = state({
      respondToNotification: async (_id: string, answer: { via: string }) => {
        vias.push(answer.via);
        if (answer.via === 'desktop')
          throw new UiError('invalid', 'via: value must be in list');
        return null;
      },
      listNotifications: async () => ({ items: [], nextCursor: null }),
      notificationReadState: async () => readState(0),
    });
    await notifications.respond('n1', 1, { pick: 'yes' });
    await notifications.respond('n2', 1, { pick: 'no' });
    expect(vias).toEqual(['desktop', 'mobile', 'mobile']);
  });

  it('keeps answering as desktop when the answer itself was refused', async () => {
    const vias: string[] = [];
    const notifications = state({
      respondToNotification: async (_id: string, answer: { via: string }) => {
        vias.push(answer.via);
        throw new UiError('invalid', 'answers: pick is required');
      },
    });
    await expect(notifications.respond('n1', 1, {})).rejects.toThrow(
      'pick is required',
    );
    await expect(notifications.respond('n1', 1, {})).rejects.toThrow(
      'pick is required',
    );
    expect(vias).toEqual(['desktop', 'mobile', 'desktop', 'mobile']);
  });

  // The host keeps a session whose refusal was not the instance's.
  it('follows the events again after a while with a token the host kept', async () => {
    vi.useFakeTimers();
    let asked = 0;
    const notifications = state({
      followEvents: async (options: { signal: AbortSignal }) => {
        asked += 1;
        if (asked === 1) throw new UiError('unauthenticated', 'Refused.');
        await new Promise((done) =>
          options.signal.addEventListener('abort', done),
        );
      },
    });
    const stop = notifications.follow();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(asked).toBe(1);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(asked).toBe(2);
    stop();
  });

  it('follows the events again at once when the host replaced a refused token', async () => {
    vi.useFakeTimers();
    let token = 't1';
    const tokens: string[] = [];
    const events: NotificationEvent[] = [];
    const notifications = state(
      {
        followEvents: async (options: {
          signal: AbortSignal;
          onEvent: (event: NotificationEvent) => void;
        }) => {
          tokens.push(token);
          if (token === 't1') throw new UiError('unauthenticated', 'Expired.');
          options.onEvent({ type: 'notification.read' });
          // Open until stopped.
          await new Promise((done) =>
            options.signal.addEventListener('abort', done),
          );
        },
        notificationReadState: async () => readState(0),
      },
      () => token,
    );
    notifications.onEvent((event) => events.push(event));
    const stop = notifications.follow();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(tokens).toEqual(['t1']);
    token = 't2';
    await vi.advanceTimersByTimeAsync(2_000);
    expect(tokens).toEqual(['t1', 't2']);
    expect(events).toEqual([{ type: 'notification.read' }]);
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tokens).toEqual(['t1', 't2']);
  });
});
