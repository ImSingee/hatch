/**
 * The Notifications section's state, made once per signed-in user beside
 * the layout (the navigation's badge reads it too): the stream as loaded so
 * far, the read state every device shares, the unread marker while the
 * section shows, and the platform events that keep them current. Screens
 * that show one notification follow the same events through `onEvent`.
 *
 * The marker is the instance's read state counted from the read position
 * the section opened with: what it counts and its first unread one are
 * the instance's, asked again after every change that may move them.
 * Nothing about it is worked out here.
 */
import { signal, untracked } from 'nsh';
import {
  REFUSED_RETRY_MS,
  UiError,
  abortError,
  isCancelled,
} from '../core/errors';
import { nextMovedMarkers } from '../core/shared/timeline.gen';
import type { MovedMarker } from '../core/shared/timeline.gen';
import { readFromState } from '../core/notifications';
import type {
  NotificationEvent,
  NotificationReadState,
  NotificationSummary,
  ReadFrom,
} from '../core/notifications';
import type { ReplyAnswers } from '../core/shared/reply.gen';
import { oneAtATime } from '../core/promises';
import type { Ctx } from './ctx';

/** Notifications per page, as the phone reads them. */
export const PAGE = 50;
/** Older pages a jump to the first unread one loads at most. */
export const JUMP_PAGES = 20;
/** The event stream's first wait before it connects again, and its
 * longest. */
const RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;
/** The unread marker's first wait before it is asked again after a
 * failed read, and its longest. */
const MARKER_RETRY_MS = 1_000;
const MAX_MARKER_RETRY_MS = 30_000;
/** How many times a jump asks the marker again when its answer names one
 * the stream already knows was deleted (the answer was read before). */
const DELETED_ASKS = 2;
/** How often a refused token is checked for the host's replacement. */
const TOKEN_POLL_MS = 2_000;

/** Where an answer was given, as the instance records it. */
export type AnswerVia = 'mobile' | 'desktop' | 'web';

/**
 * The stream after a reload, newest first: each notification once, where it
 * now is. A notification whose revision, activity and status are unchanged
 * keeps its object, so the row showing it keeps its draft and is not drawn
 * again.
 */
export function mergeReloaded(
  previous: readonly NotificationSummary[],
  next: readonly NotificationSummary[],
): NotificationSummary[] {
  const before = new Map(previous.map((item) => [item.id, item]));
  const seen = new Set<string>();
  const merged: NotificationSummary[] = [];
  for (const item of next) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const old = before.get(item.id);
    merged.push(
      old &&
        old.revision === item.revision &&
        old.activityAt === item.activityAt &&
        old.status === item.status
        ? old
        : item,
    );
  }
  return merged;
}

/**
 * The notifications of `previous` (newest first) that one page read again
 * (`page`, newest first, one answer) lacks where it covers them: newer than
 * its oldest, or any when it was the last page. Activity only moves
 * forward, so one of them still there would be in it: it was deleted. One
 * older is only past the page, not gone.
 */
export function missingFromPage(
  previous: readonly NotificationSummary[],
  page: readonly NotificationSummary[],
  last: boolean,
): string[] {
  const read = new Set(page.map((item) => item.id));
  const oldest = page.at(-1);
  const from = oldest ? Date.parse(oldest.activityAt) : Number.NaN;
  return previous
    .filter(
      (item) =>
        !read.has(item.id) && (last || Date.parse(item.activityAt) > from),
    )
    .map((item) => item.id);
}

/** Waits `ms`, or less when `signal` aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

export type NotificationsState = ReturnType<typeof createNotifications>;

/** `onAppsChanged` hears from the same event stream that the instance's
 * Apps may have changed. */
export function createNotifications(
  ctx: Ctx,
  via: AnswerVia,
  onAppsChanged?: () => void,
) {
  /** Newest first, as the instance pages them. */
  const list = signal<NotificationSummary[]>([]);
  /** The cursor past the last page read, `null` when none is left. */
  const cursor = signal<string | null>(null);
  /** Pages read so far: a reload reads them all again. */
  let pages = 0;
  const loading = signal(true);
  const loadFailed = signal<unknown>(null);
  const loadingEarlier = signal(false);
  const readState = signal<NotificationReadState | null>(null);
  /** Where notifications were before their source moved them, while the
   * section shows. */
  const markers = signal<MovedMarker[]>([]);
  const listeners = new Set<(event: NotificationEvent) => void>();

  /** Reads and page loads one at a time, so a reload never races a page
   * that lands under it. */
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  };

  const setList = (next: NotificationSummary[]) => {
    const before = untracked(list);
    if (before.length > 0)
      markers.set(
        nextMovedMarkers(
          [...before].reverse(),
          [...next].reverse(),
          untracked(markers),
        ),
      );
    list.set(next);
  };

  /** Notifications known to be deleted. Ids are never used again, so a
   * read that began before a deletion and answers after it never lists
   * one again. (Only the lists read it: the marker is the instance's.) */
  const deleted = signal<ReadonlySet<string>>(new Set());
  const kept = (items: readonly NotificationSummary[]) => {
    const known = untracked(deleted);
    return items.filter((item) => !known.has(item.id));
  };

  /** The read state is read and marked one request at a time, and the
   * answer shown is the last one's: a read never overlaps a mark here, so
   * none that began before a mark landed answers after it. */
  let reads: Promise<unknown> = Promise.resolve();
  const showRead = (load: () => Promise<NotificationReadState>) => {
    const run = reads.then(load, load).then((state) => {
      readState.set(state);
    });
    reads = run.catch(() => undefined);
    return run;
  };
  const refreshRead = oneAtATime(() =>
    showRead(() => ctx.instance.notificationReadState()).catch(() => undefined),
  );

  /** The section shows, and its marker is open. */
  let markerOpen = false;
  /** Counts the times the marker opened or closed: a jump belongs to the
   * opening it began in. */
  let opening = 0;
  /** The read position the section opened with, while it shows; `null`
   * when the instance did not say, and the marker stays as it opened. */
  let markFrom: ReadFrom | null = null;
  /** The read state counted from it: the unread marker. */
  const marker = signal<NotificationReadState | null>(null);
  /** A failed marker read is asked again after this long, longer each
   * time, until one answers or the marker closes. */
  let markerWait = MARKER_RETRY_MS;
  let markerRetry: ReturnType<typeof setTimeout> | undefined;
  const stopMarkerRetry = () => {
    clearTimeout(markerRetry);
    markerRetry = undefined;
  };
  /** The state is gone (signed out, or another user or instance): the
   * marker opens no more. */
  let disposed = false;
  /** Asks the marker again; one at a time, so the newest answer lands
   * last. Rejects when the read failed, so a caller that acts on the
   * answer (the jump) can tell; others use `refreshMarker`. */
  const askMarker: () => Promise<void> = oneAtATime(async () => {
    const from = markFrom;
    if (!from) return;
    try {
      const state = await ctx.instance.notificationReadState(from);
      if (markFrom !== from) return;
      marker.set(state);
      stopMarkerRetry();
      markerWait = MARKER_RETRY_MS;
    } catch (error) {
      // What it shows may be out of date (a deletion it missed): asked
      // again, without waiting for the next change. Not once the marker
      // closed, or the read was cancelled (the instance was let go).
      if (
        markFrom === from &&
        markerRetry === undefined &&
        !isCancelled(error)
      ) {
        markerRetry = setTimeout(() => {
          markerRetry = undefined;
          void refreshMarker();
        }, markerWait);
        markerWait = Math.min(markerWait * 2, MAX_MARKER_RETRY_MS);
      }
      throw error;
    }
  });
  const refreshMarker = () => askMarker().catch(() => undefined);
  /** The section shows: the marker counts from where the reader's read
   * state stands now, until it is closed. Whether it opened now (`false`
   * when it was open). */
  const openMarker = (read: NotificationReadState): boolean => {
    if (markerOpen || disposed) return false;
    markerOpen = true;
    opening += 1;
    markFrom = readFromState(read);
    marker.set(read);
    void refreshMarker();
    return true;
  };
  const closeMarker = () => {
    if (markerOpen) opening += 1;
    markerOpen = false;
    markFrom = null;
    marker.set(null);
    stopMarkerRetry();
    markerWait = MARKER_RETRY_MS;
  };
  /** Asks every read state shown again. */
  const refreshReads = () => {
    void refreshRead();
    void refreshMarker();
  };

  /** Takes notifications known to be deleted out of the stream, and their
   * pushes off the device: whether any was not known yet. */
  const forget = (ids: readonly string[]): boolean => {
    const known = untracked(deleted);
    const fresh = ids.filter((id) => !known.has(id));
    if (fresh.length === 0) return false;
    deleted.set(new Set([...known, ...fresh]));
    ctx.host.notificationsDeleted?.(fresh);
    const gone = new Set(fresh);
    if (untracked(list).some((item) => gone.has(item.id)))
      setList(untracked(list).filter((item) => !gone.has(item.id)));
    return true;
  };

  const reload = oneAtATime(() =>
    serial(async () => {
      try {
        const read: NotificationSummary[] = [];
        let next: string | null = null;
        let count = 0;
        let gone: string[] = [];
        do {
          const page = await ctx.instance.listNotifications({
            limit: PAGE,
            cursor: next,
          });
          // Only the first page is one answer: a later one is read after
          // edits may have moved notifications past it.
          if (count === 0)
            gone = missingFromPage(
              untracked(list),
              page.items,
              page.nextCursor === null,
            );
          read.push(...page.items);
          next = page.nextCursor;
          count += 1;
        } while (next && count < Math.max(1, pages));
        pages = count;
        // A deletion no event told of (the stream was down) moves the
        // badge too.
        if (forget(gone)) void refreshRead();
        // The cursor first: what the stream lists is read with whether
        // older pages remain.
        cursor.set(next);
        setList(mergeReloaded(untracked(list), kept(read)));
        loadFailed.set(null);
        // What it found gone, or newly there, may move the marker.
        void refreshMarker();
      } catch (error) {
        if (!isCancelled(error)) loadFailed.set(error);
      } finally {
        loading.set(false);
      }
    }),
  );

  /** Reads the next older page; `false` when there is none. Failures
   * reject. */
  const loadEarlier = (): Promise<boolean> =>
    serial(async () => {
      const from = untracked(cursor);
      if (!from) return false;
      loadingEarlier.set(true);
      try {
        const page = await ctx.instance.listNotifications({
          limit: PAGE,
          cursor: from,
        });
        const listed = new Set(untracked(list).map((item) => item.id));
        list.set([
          ...untracked(list),
          ...kept(page.items).filter((item) => !listed.has(item.id)),
        ]);
        cursor.set(page.nextCursor);
        pages += 1;
        return true;
      } finally {
        loadingEarlier.set(false);
      }
    });

  /**
   * Loads older pages until the marker's first unread one is listed, at
   * most `JUMP_PAGES`, asking the marker first and again after each page:
   * one deleted meanwhile (or before, with the answer still out) gives way
   * to the next. Its id; `null` when none is left unread, `undefined` when
   * it lies further back than the pages loaded.
   */
  const loadUntilUnread = async (): Promise<string | null | undefined> => {
    // The jump ends, cancelled, once the marker it began with closes (the
    // section hid, or showed again from a new position).
    const began = opening;
    const step = async <T>(work: () => Promise<T>): Promise<T> => {
      let value: T;
      try {
        value = await work();
      } catch (error) {
        throw opening === began ? error : abortError();
      }
      if (opening !== began) throw abortError();
      return value;
    };
    const named = () => untracked(marker)?.firstUnreadId ?? null;
    // A read that fails rejects: the marker may name one since deleted,
    // and saying it is too far back would be a guess. An answer read
    // before a deletion the stream already knows of is asked again.
    const ask = async () => {
      await step(askMarker);
      for (
        let again = 0;
        again < DELETED_ASKS && untracked(deleted).has(named() ?? '');
        again += 1
      )
        await step(askMarker);
    };
    await ask();
    const listed = () => {
      const id = named();
      return id === null || untracked(list).some((item) => item.id === id)
        ? id
        : undefined;
    };
    for (let page = 0; ; page += 1) {
      const id = listed();
      if (id !== undefined) return id;
      const more = page < JUMP_PAGES && (await step(loadEarlier));
      // Asked again either way: with no page left, the one the marker named
      // may have been deleted, and the next one already listed.
      await ask();
      if (!more) return listed();
    }
  };

  let marking: string | null = null;
  /** Marks the stream read through `newest`, as shown: `false` when the
   * instance could not be asked, so the caller may ask again. */
  const markRead = async (newest: NotificationSummary): Promise<boolean> => {
    const key = `${newest.id} ${newest.activityAt}`;
    if ((untracked(readState)?.unreadCount ?? 0) === 0 || marking === key)
      return true;
    marking = key;
    try {
      await showRead(() =>
        ctx.instance.markNotificationsRead({
          id: newest.id,
          activityAt: newest.activityAt,
        }),
      );
      return true;
    } catch {
      return false;
    } finally {
      if (marking === key) marking = null;
    }
  };

  /** Answers the round the notification asked when it was shown. A
   * `conflict` (answered elsewhere, or a new question) reloads before it
   * rejects, so the answer or the new question shows. */
  /** Where answers are recorded as given: an instance from before
   * `desktop` was known refuses it, and takes `mobile` instead. */
  let answerVia: AnswerVia = via;
  const send = async (id: string, round: number, answers: ReplyAnswers) => {
    try {
      await ctx.instance.respondToNotification(id, {
        round,
        answers,
        via: answerVia,
      });
    } catch (error) {
      if (
        answerVia !== 'desktop' ||
        !(error instanceof UiError && error.code === 'invalid')
      )
        throw error;
      // Asked once more as `mobile`: an answer it refuses too was refused
      // for itself, and `desktop` is tried again next time.
      await ctx.instance.respondToNotification(id, {
        round,
        answers,
        via: 'mobile',
      });
      answerVia = 'mobile';
    }
  };

  const respond = async (
    id: string,
    round: number,
    answers: ReplyAnswers,
  ): Promise<void> => {
    try {
      await send(id, round, answers);
    } catch (error) {
      if (error instanceof UiError && error.code === 'conflict')
        handle({ type: 'notification.updated', notificationId: id });
      throw error;
    }
    // As the event this answer causes would: every screen showing it reads
    // it again, without waiting for the event stream.
    handle({ type: 'notification.updated', notificationId: id });
  };

  /** Deletes a notification for everyone; one already gone counts as
   * deleted. */
  const remove = async (id: string): Promise<void> => {
    try {
      await ctx.instance.deleteNotification(id);
    } catch (error) {
      if (!(error instanceof UiError && error.code === 'not_found'))
        throw error;
    }
    forget([id]);
    void reload();
    refreshReads();
  };

  /** Queues a failed delivery of the notification `id` again. */
  const retry = async (id: string, deliveryId: string): Promise<void> => {
    try {
      await ctx.instance.retryDelivery(deliveryId);
    } finally {
      // Refused, it changed elsewhere: read again either way.
      handle({ type: 'notification.delivery.updated', notificationId: id });
    }
  };

  const handle = (event: NotificationEvent) => {
    if (event.type === 'notification.deleted') forget([event.notificationId]);
    if (event.type !== 'notification.delivery.updated') {
      if (event.type !== 'notification.read') void reload();
      refreshReads();
    }
    for (const listener of listeners) listener(event);
  };

  /**
   * Follows the platform events until `stop`: connects again after a
   * failure, waiting longer each time, and after a refused token only once
   * the host replaced it. Each connection starts with a `resync`, which
   * reads everything again.
   */
  const follow = (options: { onThemeChanged?: () => void } = {}) => {
    const controller = new AbortController();
    const stopped = controller.signal;
    void (async () => {
      let wait = RETRY_MS;
      while (!stopped.aborted) {
        const token = ctx.token();
        try {
          await ctx.instance.followEvents({
            signal: stopped,
            onThemeChanged: options.onThemeChanged,
            onAppsChanged,
            onEvent: (event) => {
              wait = RETRY_MS;
              handle(event);
            },
          });
        } catch (error) {
          if (stopped.aborted) return;
          if (error instanceof UiError && error.code === 'unauthenticated') {
            const refused = Date.now();
            while (
              !stopped.aborted &&
              ctx.token() === token &&
              Date.now() - refused < REFUSED_RETRY_MS
            )
              await pause(TOKEN_POLL_MS, stopped);
            continue;
          }
        }
        await pause(wait, stopped);
        wait = Math.min(wait * 2, MAX_RETRY_MS);
      }
    })();
    return () => controller.abort();
  };

  return {
    via,
    /** Oldest first, as the stream shows them. */
    items: () => [...list()].reverse(),
    hasEarlier: () => cursor() !== null,
    loading,
    loadFailed,
    loadingEarlier,
    readState,
    unread: () => readState()?.unreadCount ?? 0,
    /** The unread marker while the section shows: the instance's read
     * state counted from where the section opened. */
    marker: () => marker(),
    openMarker,
    closeMarker,
    refreshMarker,
    /** The state is let go: the marker closes, and asks no more. */
    dispose: () => {
      disposed = true;
      closeMarker();
    },
    markers,
    /** The section shows again: notifications moved before now stay where
     * they are. */
    clearMarkers: () => markers.set([]),
    reload,
    refreshRead,
    loadEarlier,
    loadUntilUnread,
    markRead,
    respond,
    remove,
    /** Whether it is known to be deleted, here or elsewhere. */
    isDeleted: (id: string) => deleted().has(id),
    retry,
    follow,
    onEvent(listener: (event: NotificationEvent) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
