/**
 * A list the instance answers a page at a time, kept while its page is on
 * the stack: the pages read so far, reading them again, and the next one.
 */
import { signal, untracked } from 'nsh';
import { isCancelled } from '../core/errors';
import { oneAtATime } from '../core/promises';

export type PageRequest = { limit: number; cursor: string | null };
export type PageAnswer<T> = {
  items: readonly T[];
  nextCursor: string | null;
};

export type Paged<T> = {
  /** In the instance's order. */
  items: () => readonly T[];
  /** The first page is not here yet. */
  loading: () => boolean;
  /** Why the last read failed; `null` once one answers. */
  failed: () => unknown;
  loadingMore: () => boolean;
  /** Why the next page did not come, while there is one: the user asks for
   * it again. */
  moreFailed: () => unknown;
  hasMore: () => boolean;
  /** Reads the pages read so far again. */
  reload: () => Promise<void>;
  /** Reads the next page. */
  loadMore: () => Promise<void>;
  /** The list's end is on screen: reads the next page, unless that failed. */
  reachedEnd: () => void;
  /** Drops what was read and starts over: `read` asks for something else. */
  restart: () => void;
  dispose: () => void;
};

export function createPaged<T extends { id: string }>(
  read: (page: PageRequest, stop: AbortSignal) => Promise<PageAnswer<T>>,
  /** Entries per page. */
  limit: number,
): Paged<T> {
  const items = signal<readonly T[]>([]);
  /** The cursor past the last page read; `null` when none is left. */
  const cursor = signal<string | null>(null);
  const loading = signal(true);
  const failed = signal<unknown>(null);
  const loadingMore = signal(false);
  const moreFailed = signal<unknown>(null);
  /** Pages read: a reload reads them all again. */
  let pages = 1;
  /** Aborted as the list starts over, and as the page leaves. */
  let controller = new AbortController();

  /** Reads one at a time, so a page never lands on a list it does not
   * continue. */
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <R>(task: () => Promise<R>): Promise<R> => {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  };

  const reload = oneAtATime(() =>
    serial(async () => {
      const { signal: stopped } = controller;
      if (stopped.aborted) return;
      try {
        const all: T[] = [];
        let next: string | null = null;
        let count = 0;
        do {
          const page: PageAnswer<T> = await read(
            { limit, cursor: next },
            stopped,
          );
          all.push(...page.items);
          next = page.nextCursor;
          count += 1;
        } while (next && count < pages);
        if (stopped.aborted) return;
        pages = count;
        cursor.set(next);
        items.set(all);
        failed.set(null);
        loading.set(false);
      } catch (error) {
        if (stopped.aborted || isCancelled(error)) return;
        failed.set(error);
        loading.set(false);
      }
    }),
  );

  const loadMore = async (): Promise<void> => {
    const { signal: stopped } = controller;
    if (untracked(loadingMore) || !untracked(cursor)) return;
    loadingMore.set(true);
    moreFailed.set(null);
    try {
      await serial(async () => {
        const from = untracked(cursor);
        if (stopped.aborted || !from) return;
        const page = await read({ limit, cursor: from }, stopped);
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
      if (!stopped.aborted && !isCancelled(error)) moreFailed.set(error);
    } finally {
      if (!stopped.aborted) loadingMore.set(false);
    }
  };

  return {
    items,
    loading,
    failed,
    loadingMore,
    moreFailed: () => (cursor() === null ? null : moreFailed()),
    hasMore: () => cursor() !== null,
    reload,
    loadMore,
    reachedEnd() {
      if (untracked(moreFailed) === null) void loadMore();
    },
    restart() {
      controller.abort();
      controller = new AbortController();
      pages = 1;
      items.set([]);
      cursor.set(null);
      failed.set(null);
      moreFailed.set(null);
      loadingMore.set(false);
      loading.set(true);
      void reload();
    },
    dispose: () => controller.abort(),
  };
}
