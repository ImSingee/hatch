/**
 * The delivery log's list, kept while its page is on the stack: the pages
 * read so far for the filters chosen, and who sends notifications. It
 * follows the platform events through the section's state.
 */
import { signal, untracked } from 'nsh';
import type {
  NotificationFilters,
  NotificationSources,
} from '../core/notifications';
import type { Ctx } from './ctx';
import type { NotificationsState } from './notifications-state';
import { createPaged } from './paged';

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
  const list = createPaged(
    (page, stop) =>
      ctx.instance.notificationLog(untracked(filters), page, stop),
    LOG_PAGE,
  );
  const sources = signal<NotificationSources | null>(null);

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
    void list.reload();
  });
  void loadSources();
  void list.reload();

  return {
    ...list,
    filters,
    /** Without those deleted since they were read. */
    items: () => list.items().filter((item) => !state.isDeleted(item.id)),
    sources,
    filtered: () => Object.values(filters()).some((value) => value !== null),
    /** Lists what the changed filters leave. Another source has other
     * kinds. */
    filter(change: Partial<NotificationFilters>) {
      filters.set({
        ...untracked(filters),
        ...('source' in change ? { kind: null } : {}),
        ...change,
      });
      list.restart();
    },
    dispose() {
      unlisten();
      list.dispose();
    },
  };
}
