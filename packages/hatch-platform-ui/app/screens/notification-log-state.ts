/**
 * The delivery log's list, kept while its page is on the stack: the pages
 * read so far for the filters chosen, and who sends notifications. It
 * follows the platform events through the section's state.
 */
import { signal, untracked } from 'nsh';
import { isCancelled } from '../core/errors';
import type {
  NotificationFilters,
  NotificationSources,
  NotificationSummary,
} from '../core/notifications';
import { oneAtATime } from '../core/promises';
import type { Ctx } from './ctx';
import type { NotificationsState } from './notifications-state';

/** Notifications per page. */
export const LOG_PAGE = 50;

export const NO_FILTERS: NotificationFilters = {
  source: null,
  kind: null,
  status: null,
  replyState: null,
};

export type NotificationLog = ReturnType<typeof createNotificationLog>;

export function createNotificationLog(ctx: Ctx, state: NotificationsState) {
  const filters = signal<NotificationFilters>(NO_FILTERS);
  /** Last received first. */
  const items = signal<NotificationSummary[]>([]);
  /** The cursor past the last page read; `null` when none is left. */
  const cursor = signal<string | null>(null);
  /** The first page for the filters is not here yet. */
  const loading = signal(true);
  const failed = signal<unknown>(null);
  const loadingMore = signal(false);
  const sources = signal<NotificationSources | null>(null);
  /** Pages read for the filters: a reload reads them all again. */
  let pages = 1;
  /** Aborted as the filters change, and as the page leaves. */
  let controller = new AbortController();

  /** Reads one at a time, so a page never lands on a list it does not
   * continue. */
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  };

  const reload = oneAtATime(() =>
    serial(async () => {
      const { signal: stopped } = controller;
      if (stopped.aborted) return;
      const wanted = untracked(filters);
      try {
        const read: NotificationSummary[] = [];
        let next: string | null = null;
        let count = 0;
        do {
          const page = await ctx.instance.notificationLog(
            wanted,
            { limit: LOG_PAGE, cursor: next },
            stopped,
          );
          read.push(...page.items);
          next = page.nextCursor;
          count += 1;
        } while (next && count < pages);
        if (stopped.aborted) return;
        pages = count;
        cursor.set(next);
        items.set(read);
        failed.set(null);
        loading.set(false);
      } catch (error) {
        if (stopped.aborted || isCancelled(error)) return;
        failed.set(error);
        loading.set(false);
      }
    }),
  );

  /** Reads the next page; a failure rejects. */
  const loadMore = async (): Promise<void> => {
    const { signal: stopped } = controller;
    if (untracked(loadingMore) || !untracked(cursor)) return;
    loadingMore.set(true);
    try {
      await serial(async () => {
        const from = untracked(cursor);
        if (stopped.aborted || !from) return;
        const page = await ctx.instance.notificationLog(
          untracked(filters),
          { limit: LOG_PAGE, cursor: from },
          stopped,
        );
        if (stopped.aborted) return;
        const listed = new Set(untracked(items).map((item) => item.id));
        items.set([
          ...untracked(items),
          ...page.items.filter((item) => !listed.has(item.id)),
        ]);
        cursor.set(page.nextCursor);
        pages += 1;
      });
    } catch (error) {
      if (!stopped.aborted) throw error;
    } finally {
      if (!stopped.aborted) loadingMore.set(false);
    }
  };

  /** Without them the filters offer fewer choices: asked again with the
   * next resync. */
  const loadSources = () =>
    ctx.instance.notificationSources().then(
      (read) => sources.set(read),
      () => undefined,
    );

  const unlisten = state.onEvent((event) => {
    if (event.type === 'notification.read') return;
    if (event.type === 'resync') void loadSources();
    void reload();
  });
  void loadSources();
  void reload();

  return {
    filters,
    /** Without those deleted since they were read. */
    items: () => items().filter((item) => !state.isDeleted(item.id)),
    loading,
    failed,
    loadingMore,
    sources,
    hasMore: () => cursor() !== null,
    filtered: () => Object.values(filters()).some((value) => value !== null),
    /** Lists what the changed filters leave. Another source has other
     * kinds. */
    filter(change: Partial<NotificationFilters>) {
      controller.abort();
      controller = new AbortController();
      filters.set({
        ...untracked(filters),
        ...('source' in change ? { kind: null } : {}),
        ...change,
      });
      pages = 1;
      items.set([]);
      cursor.set(null);
      failed.set(null);
      loadingMore.set(false);
      loading.set(true);
      void reload();
    },
    reload,
    loadMore,
    dispose() {
      unlisten();
      controller.abort();
    },
  };
}
