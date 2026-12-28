/**
 * The delivery log's list where reads overlap, which an NSH test cannot
 * order: a filter changed with a page still out, a next page asked during a
 * reload, and a reload over every page read.
 */
import { describe, expect, it, vi } from 'vitest';
import type {
  NotificationEvent,
  NotificationFilters,
  NotificationPage,
  NotificationSummary,
} from '../app/core/notifications';
import type { Ctx } from '../app/screens/ctx';
import { createNotificationLog } from '../app/screens/notification-log-state';
import type { NotificationsState } from '../app/screens/notifications-state';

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

type Read = {
  filters: NotificationFilters;
  cursor: string | null;
  answer: (ids: string[], nextCursor?: string) => void;
  fail: (error: Error) => void;
};

async function log() {
  const reads: Read[] = [];
  let listener: (event: NotificationEvent) => void = () => undefined;
  const ctx = {
    instance: {
      notificationSources: () => Promise.reject(new Error('offline')),
      // An answer lands even when its request was let go.
      notificationLog: (
        filters: NotificationFilters,
        { cursor }: { cursor: string | null },
      ) =>
        new Promise<NotificationPage>((resolve, reject) => {
          reads.push({
            filters,
            cursor,
            answer: (ids, nextCursor) =>
              resolve({
                items: ids.map((id) => ({ id }) as NotificationSummary),
                nextCursor: nextCursor ?? null,
              }),
            fail: reject,
          });
        }),
    },
  } as unknown as Ctx;
  const state = {
    isDeleted: () => false,
    onEvent: (next: typeof listener) => {
      listener = next;
      return () => undefined;
    },
  } as unknown as NotificationsState;
  const created = createNotificationLog(ctx, state);
  await settle();
  return {
    log: created,
    reads,
    changed: () =>
      listener({ type: 'notification.updated', notificationId: 'n1' }),
    ids: () => created.items().map((item) => item.id),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the delivery log', () => {
  it('shows only what the last filters list, whenever the others answer', async () => {
    const { log: shown, reads, ids } = await log();
    shown.filter({ status: 'failed' });
    reads[0]!.answer(['any']);
    await settle();
    expect([ids(), shown.loading()]).toEqual([[], true]);
    reads[1]!.answer(['failed'], 'c1');
    await settle();
    expect(ids()).toEqual(['failed']);
    // A next page out as the filter changes is dropped, its failure too.
    const more = shown.loadMore();
    await settle();
    shown.filter({ status: null });
    reads[2]!.fail(new Error('late'));
    await more;
    await settle();
    reads[3]!.answer(['all'], 'c2');
    await settle();
    expect(ids()).toEqual(['all']);
    expect(reads[3]!.filters.status).toBe(null);
    // Its own next page still loads.
    void shown.loadMore();
    await settle();
    expect(reads[4]!.cursor).toBe('c2');
  });

  it('continues a reload with the page after it, and reads every page again', async () => {
    const { log: shown, reads, ids, changed } = await log();
    reads[0]!.answer(['n2'], 'after n2');
    await settle();
    changed();
    void shown.loadMore();
    await settle();
    reads[1]!.answer(['n3'], 'after n3');
    await settle();
    expect(reads[2]!.cursor).toBe('after n3');
    reads[2]!.answer(['n2']);
    await settle();
    expect(ids()).toEqual(['n3', 'n2']);
    changed();
    await settle();
    reads[3]!.answer(['n4'], 'after n4');
    await settle();
    reads[4]!.answer(['n3', 'n2']);
    await settle();
    expect(ids()).toEqual(['n4', 'n3', 'n2']);
  });

  it('leaves a next page that failed to the user', async () => {
    const { log: shown, reads, ids, changed } = await log();
    reads[0]!.answer(['n2'], 'after n2');
    await settle();
    shown.reachedEnd();
    await settle();
    reads[1]!.fail(new Error('down'));
    await settle();
    expect([shown.moreFailed(), shown.loadingMore()]).toEqual([
      new Error('down'),
      false,
    ]);
    shown.reachedEnd();
    await settle();
    expect(reads).toHaveLength(2);
    // Still so once the page before it was read again.
    changed();
    await settle();
    reads[2]!.answer(['n2'], 'after n2');
    await settle();
    expect(shown.moreFailed()).not.toBeNull();
    void shown.loadMore();
    await settle();
    expect(shown.moreFailed()).toBeNull();
    reads[3]!.answer(['n1']);
    await settle();
    expect(ids()).toEqual(['n2', 'n1']);
  });

  it('keeps what it lists when a reload fails', async () => {
    const { log: shown, reads, ids, changed } = await log();
    reads[0]!.answer(['n1']);
    await settle();
    changed();
    await settle();
    reads[1]!.fail(new Error('offline'));
    await settle();
    expect(ids()).toEqual(['n1']);
    expect(shown.failed()).toBeInstanceOf(Error);
  });
});
