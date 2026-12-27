/**
 * The Desk screen's state, beside its layout as the Apps screen's is: the
 * user's dashboards and the one on show with its widgets, the pinned Apps,
 * and the Apps they name (for icons and for pinning one). Everything comes
 * from the public API the CLI uses (`hatch dashboard`, `hatch pin`).
 * Native widgets run through `widgets-state.ts`.
 */
import { signal, untracked } from 'nsh';
import type { AppSummary } from '../core/apps';
import { shownDashboard } from '../core/desk';
import type {
  AvailableWidget,
  DashboardDetail,
  DashboardSummary,
  PinnedApp,
} from '../core/desk';
import { isCancelled } from '../core/errors';
import { newestAnswers, oneAtATime } from '../core/promises';
import type { Ctx } from './ctx';
import { createDashboardEditor } from './dashboard-editor-state';
import type { DashboardEditor } from './dashboard-editor-state';
import { createIcons } from './icons';
import { createWidgets } from './widgets-state';

export type DeskState = ReturnType<typeof createDesk>;

export function createDesk(ctx: Pick<Ctx, 'host' | 'instance'>) {
  const { instance } = ctx;
  const dashboards = signal<DashboardSummary[]>([]);
  const loading = signal(true);
  const loadFailed = signal<unknown>(null);
  /** The dashboard the user picked; `null` for the first pinned one. */
  const picked = signal<string | null>(null);
  /** The detail of the dashboard on show, by its id. */
  const detail = signal<{ id: string; detail: DashboardDetail } | null>(null);
  const detailFailed = signal<{ id: string; error: unknown } | null>(null);
  const pins = signal<PinnedApp[] | null>(null);
  const pinsFailed = signal<unknown>(null);
  const apps = signal<AppSummary[]>([]);
  /** Whether the Apps were read: until then none can be pinned. */
  const appsRead = signal(false);
  const appsFailed = signal<unknown>(null);
  /** When the Desk last read everything: its greeting and date follow. */
  const now = signal(new Date());
  const iconReader = createIcons(instance);
  const widgets = createWidgets(ctx.host);
  let disposed = false;

  const current = (): DashboardSummary | null =>
    shownDashboard(dashboards(), picked());

  /** Counts the start and the end of every change made to the dashboards
   * here: a read that overlaps one may hold the list from before it, and is
   * left out. The change reads the list again once it is over. */
  let changes = 0;
  /** The last change, over or not: the next one waits for it, so the
   * instance takes them in the order they were made. */
  let changing: Promise<unknown> = Promise.resolve();
  /** The changes not over yet. */
  let pending = 0;

  const readList = oneAtATime(() => {
    const before = changes;
    return instance
      .listDashboards()
      .then((list) => {
        if (disposed || before !== changes || pending > 0) return;
        dashboards.set(list);
        loadFailed.set(null);
      })
      .catch((error) => {
        if (!disposed && !isCancelled(error)) loadFailed.set(error);
      })
      .finally(() => loading.set(false));
  });

  /** Makes a change of the dashboards: `shown` is the list as it will be,
   * shown at once; `run` asks the instance; `answered` puts in what it
   * answered. A failed one is taken back. */
  const change = <T>(
    run: () => Promise<T>,
    edit: {
      shown?: (list: DashboardSummary[]) => DashboardSummary[];
      answered?: (list: DashboardSummary[], value: T) => DashboardSummary[];
    },
  ): Promise<T> => {
    const before = untracked(dashboards);
    changes += 1;
    pending += 1;
    if (edit.shown) dashboards.set(edit.shown(before));
    const work = changing.then(run).then(
      (value) => {
        if (!disposed && edit.answered)
          dashboards.set(edit.answered(untracked(dashboards), value));
        return value;
      },
      (error) => {
        // With another change on show too, the read below sorts it out.
        if (!disposed && edit.shown && pending === 1) dashboards.set(before);
        throw error;
      },
    );
    const over = () => {
      changes += 1;
      pending -= 1;
      if (!disposed) void readList();
    };
    changing = work.then(over, over);
    return work;
  };

  /** The dashboards being edited, by id: a draft stays until it is saved or
   * let go, wherever the user goes meanwhile. */
  const editors = signal<Readonly<Record<string, DashboardEditor>>>({});
  /** The widgets the Apps offer; `null` until they are read. */
  const available = signal<AvailableWidget[] | null>(null);
  const availableFailed = signal<unknown>(null);
  /** Counts what the editors read and save: a read of the dashboard from
   * before it is left out. */
  let edits = 0;

  const detailOf = newestAnswers(() => {
    const id = untracked(current)?.id ?? null;
    return id === null
      ? Promise.resolve(null)
      : instance.dashboard(id).then((read) => ({ id, detail: read }));
  });
  const readDetail = async () => {
    const id = untracked(current)?.id ?? null;
    const before = changes;
    const beforeEdits = edits;
    try {
      const answer = await detailOf();
      if (disposed || answer === null) {
        if (!disposed && id === null) detail.set(null);
        return;
      }
      if (beforeEdits !== edits && untracked(detail)?.id === answer.id) return;
      detail.set(answer);
      // A late answer for another dashboard leaves this one's failure.
      if (untracked(detailFailed)?.id === answer.id) detailFailed.set(null);
      // Names and intervals changed elsewhere follow.
      // A change made here meanwhile is newer than this answer.
      if (before !== changes) return;
      const summary = answer.detail.dashboard;
      const list = untracked(dashboards);
      if (
        list.some(
          (entry) =>
            entry.id === summary.id &&
            (entry.name !== summary.name ||
              entry.description !== summary.description ||
              entry.pinned !== summary.pinned ||
              entry.autoRefreshSeconds !== summary.autoRefreshSeconds),
        )
      )
        dashboards.set(
          list.map((entry) =>
            entry.id === summary.id ? { ...entry, ...summary } : entry,
          ),
        );
    } catch (error) {
      if (!disposed && !isCancelled(error) && id !== null)
        detailFailed.set({ id, error });
    }
  };

  const readPins = oneAtATime(() =>
    instance
      .listPins()
      .then((list) => {
        if (disposed) return;
        pins.set(list);
        pinsFailed.set(null);
      })
      .catch((error) => {
        if (!disposed && !isCancelled(error)) pinsFailed.set(error);
      }),
  );

  const readApps = oneAtATime(() =>
    instance
      .listApps()
      .then((list) => {
        if (disposed) return;
        apps.set(list);
        appsRead.set(true);
        appsFailed.set(null);
        iconReader.read(list);
      })
      // The pins show their monograms without the list.
      .catch((error) => {
        if (!disposed && !isCancelled(error)) appsFailed.set(error);
      }),
  );

  const readAvailable = oneAtATime(() =>
    instance
      .availableWidgets()
      .then((list) => {
        if (disposed) return;
        available.set(list);
        availableFailed.set(null);
      })
      .catch((error) => {
        if (!disposed && !isCancelled(error)) availableFailed.set(error);
      }),
  );

  return {
    hostApps: ctx.host.apps,
    dashboards,
    loading,
    loadFailed,
    current,
    detail,
    detailFailed,
    pins,
    pinsFailed,
    apps,
    appsRead,
    appsFailed,
    now,
    icons: iconReader.icons,
    widgets,
    available,
    availableFailed,

    /** Reads the widgets to add and the Apps that have none. */
    readToAdd: () => Promise.all([readAvailable(), readApps()]),

    /** The draft of the dashboard `id`, if it is being edited. */
    editor: (id: string): DashboardEditor | null => editors()[id] ?? null,

    /** Edits the dashboard on show, going on with a draft it has; `null`
     * before it is read. */
    edit(): DashboardEditor | null {
      const id = untracked(current)?.id;
      const open = id === undefined ? undefined : untracked(editors)[id];
      if (open) return open;
      const read = untracked(detail);
      if (read === null || read.id !== id) return null;
      const editor = createDashboardEditor(instance, read.detail, (now) => {
        edits += 1;
        if (!disposed && untracked(current)?.id === read.id)
          detail.set({ id: read.id, detail: now });
      });
      editors.set({ ...untracked(editors), [read.id]: editor });
      return editor;
    },

    /** Lets the draft of the dashboard `id` go. */
    endEdit(id: string) {
      const { [id]: gone, ...rest } = untracked(editors);
      if (disposed || !gone) return;
      editors.set(rest);
      void readDetail();
    },

    /** Reads everything again: the dashboards, the one on show, the pins
     * and the Apps. */
    async refresh() {
      now.set(new Date());
      await readList();
      await Promise.all([readDetail(), readPins(), readApps()]);
    },

    /** Reads the dashboard on show again (it changed, or a refresh). */
    readDetail,

    /** Reads the Apps and the pins again, to pin one. */
    readToPin: () => Promise.all([readApps(), readPins()]),

    /** Shows the dashboard `id`. */
    select(id: string) {
      // Shown again, it is read again: loading, not its last failure.
      if (untracked(detailFailed)?.id === id) detailFailed.set(null);
      picked.set(id);
    },

    /** Makes a dashboard, the last in order. */
    create: (name: string) =>
      change(() => instance.createDashboard(name), {
        answered: (list, made) => [
          ...list.filter((entry) => entry.id !== made.id),
          made,
        ],
      }),

    /** Changes a dashboard's name or description. */
    update: (id: string, values: { name?: string; description?: string }) =>
      change(() => instance.updateDashboard(id, values), {
        answered: (list, saved) =>
          list.map((entry) => (entry.id === id ? saved : entry)),
      }),

    /** Pins or unpins a dashboard. */
    setPinned: (id: string, pinned: boolean) =>
      change(() => instance.setDashboardPinned(id, pinned), {
        shown: (list) =>
          list.map((entry) => (entry.id === id ? { ...entry, pinned } : entry)),
      }),

    /** Moves a dashboard one place up (-1) or down (1). */
    move(id: string, by: -1 | 1): Promise<void> {
      const list = [...untracked(dashboards)];
      const from = list.findIndex((entry) => entry.id === id);
      const to = from + by;
      if (from < 0 || to < 0 || to >= list.length) return Promise.resolve();
      [list[from], list[to]] = [list[to], list[from]];
      return change(
        () => instance.reorderDashboards(list.map((entry) => entry.id)),
        { shown: () => list },
      );
    },

    /** Deletes a dashboard. The Desk shows another if it was on show. */
    remove: (id: string) =>
      change(() => instance.deleteDashboard(id), {
        answered: (list) => list.filter((entry) => entry.id !== id),
      }),

    /** Sets how often the dashboard on show refreshes; 0 is off. */
    async setInterval(seconds: number) {
      const shown = untracked(current);
      if (!shown) return;
      const saved = await instance.setDashboardRefresh(shown.id, seconds);
      if (disposed) return;
      dashboards.set(
        untracked(dashboards).map((entry) =>
          entry.id === saved.id
            ? { ...entry, autoRefreshSeconds: saved.autoRefreshSeconds }
            : entry,
        ),
      );
    },

    /** Pins the App at its home (once), then reads the pins again. */
    async pin(appId: string) {
      await instance.pinApp(appId);
      if (!disposed) await readPins();
    },

    /** Removes the pin, then reads the pins again. */
    async unpin(pinId: string) {
      const before = untracked(pins);
      // Shown gone at once; a failure brings it back with the next read.
      if (before) pins.set(before.filter((pin) => pin.id !== pinId));
      try {
        await instance.unpin(pinId);
      } finally {
        if (!disposed) await readPins();
      }
    },

    /** Signed out, or another user or instance. */
    dispose() {
      disposed = true;
      iconReader.dispose();
      widgets.dispose();
    },
  };
}
