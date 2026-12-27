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
import { abortError, isCancelled } from '../core/errors';
import { newestAnswers, oneAtATime } from '../core/promises';
import type { Ctx } from './ctx';
import { createDashboardEditor } from './dashboard-editor-state';
import type { DashboardEditor } from './dashboard-editor-state';
import { createIcons } from './icons';
import { createWidgets } from './widgets-state';

export type DeskState = ReturnType<typeof createDesk>;

/** A change of the dashboards under way, as the list shows it. */
type Edit = (list: DashboardSummary[]) => DashboardSummary[];

/** The list with `id` just before or after `other`; as it is without both. */
function placed(
  list: DashboardSummary[],
  id: string,
  side: 'before' | 'after',
  other: string,
): DashboardSummary[] {
  const moved = list.find((entry) => entry.id === id);
  const rest = list.filter((entry) => entry.id !== id);
  const at = rest.findIndex((entry) => entry.id === other);
  if (!moved || at < 0) return list;
  const to = side === 'before' ? at : at + 1;
  return [...rest.slice(0, to), moved, ...rest.slice(to)];
}

const sameOrder = (a: DashboardSummary[], b: DashboardSummary[]) =>
  a.every((entry, at) => entry.id === b[at]?.id);

export function createDesk(ctx: Pick<Ctx, 'host' | 'instance'>) {
  const { instance } = ctx;
  /** The dashboards as the instance last said, and the changes made here
   * that it has not answered yet, in order. A refused one just drops out. */
  const lists = signal<{
    confirmed: DashboardSummary[];
    edits: readonly Edit[];
  }>({ confirmed: [], edits: [] });
  /** The dashboards as they show, with those changes made. */
  const dashboards = (): DashboardSummary[] => {
    const { confirmed, edits } = lists();
    return edits.reduce((list, edit) => edit(list), confirmed);
  };
  /** Puts in what the instance said. */
  const confirm = (edit: Edit) => {
    const { confirmed, edits } = untracked(lists);
    lists.set({ confirmed: edit(confirmed), edits });
  };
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

  const readList = oneAtATime(() => {
    const before = changes;
    return instance
      .listDashboards()
      .then((list) => {
        if (disposed || before !== changes) return;
        if (untracked(lists).edits.length > 0) return;
        confirm(() => list);
        loadFailed.set(null);
      })
      .catch((error) => {
        if (!disposed && !isCancelled(error)) loadFailed.set(error);
      })
      .finally(() => loading.set(false));
  });

  /** Makes a change of the dashboards. `run` asks the instance, with the list
   * as it said it is by then; `shown` makes the change on the list until the
   * answer, and `answered` puts the answer in (else `shown` stays). */
  const change = <T>(
    run: (confirmed: DashboardSummary[]) => Promise<T>,
    {
      shown = (list) => list,
      answered = shown,
    }: {
      shown?: Edit;
      answered?: (list: DashboardSummary[], value: T) => DashboardSummary[];
    },
  ): Promise<T> => {
    // An edit of its own, to be told from another of the same kind.
    const edit: Edit = (list) => shown(list);
    const { confirmed, edits } = untracked(lists);
    changes += 1;
    lists.set({ confirmed, edits: [...edits, edit] });
    const over = (said: Edit) => {
      const now = untracked(lists);
      changes += 1;
      if (disposed) return;
      // At once: a change is never on show twice, or not at all.
      lists.set({
        confirmed: said(now.confirmed),
        edits: now.edits.filter((entry) => entry !== edit),
      });
      void readList();
    };
    const work = changing
      .then(() => run(untracked(lists).confirmed))
      .then(
        (value) => {
          over((list) => answered(list, value));
          return value;
        },
        (error) => {
          over((list) => list);
          throw error;
        },
      );
    changing = work.catch(() => undefined);
    return work;
  };

  /** The dashboards being edited, by id: a draft stays until it is saved or
   * let go, wherever the user goes meanwhile. */
  const editors = signal<Readonly<Record<string, DashboardEditor>>>({});
  const unsaved = (id: string): DashboardEditor | null => {
    const editor = editors()[id];
    return editor && (editor.dirty() || !editor.takes()) ? editor : null;
  };
  /** The widgets the Apps offer; `null` until they are read. */
  const available = signal<AvailableWidget[] | null>(null);
  const availableFailed = signal<unknown>(null);
  /** Counts what the editor of each dashboard reads and saves: a read of that
   * dashboard from before it is left out. */
  const edits = new Map<string, number>();

  /** Moves a dashboard beside the one the user saw there: nowhere, if that
   * one is gone by the time the instance is asked. */
  const place = async (
    id: string,
    side: 'before' | 'after',
    other: string,
  ): Promise<void> => {
    const shown: Edit = (now) => placed(now, id, side, other);
    if (untracked(() => sameOrder(shown(dashboards()), dashboards()))) return;
    await change(
      async (confirmed) => {
        const order = shown(confirmed);
        if (!sameOrder(order, confirmed))
          await instance.reorderDashboards(order.map((entry) => entry.id));
      },
      { shown },
    );
  };

  const detailOf = newestAnswers(() => {
    const id = untracked(current)?.id ?? null;
    return id === null
      ? Promise.resolve(null)
      : instance.dashboard(id).then((read) => ({ id, detail: read }));
  });
  const readDetail = async () => {
    const id = untracked(current)?.id ?? null;
    const before = changes;
    const beforeEdit = id === null ? undefined : edits.get(id);
    try {
      const answer = await detailOf();
      if (disposed || answer === null) {
        if (!disposed && id === null) detail.set(null);
        return;
      }
      if (
        beforeEdit !== edits.get(answer.id) &&
        untracked(detail)?.id === answer.id
      )
        return;
      detail.set(answer);
      // A late answer for another dashboard leaves this one's failure.
      if (untracked(detailFailed)?.id === answer.id) detailFailed.set(null);
      // Names and intervals changed elsewhere follow.
      // A change made here meanwhile is newer than this answer.
      if (before !== changes) return;
      const summary = answer.detail.dashboard;
      if (
        untracked(lists).confirmed.some(
          (entry) =>
            entry.id === summary.id &&
            (entry.name !== summary.name ||
              entry.description !== summary.description ||
              entry.pinned !== summary.pinned ||
              entry.autoRefreshSeconds !== summary.autoRefreshSeconds),
        )
      )
        confirm((list) =>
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

    /** The draft of the dashboard `id` to go on with: one with changes, or
     * whose save is not over. */
    unsaved,

    /** Edits the dashboard `id`, as the instance has it now: the Desk may
     * have read it long ago. */
    async edit(id: string, signal: AbortSignal): Promise<DashboardEditor> {
      const keep = (now: DashboardDetail) => {
        edits.set(id, (edits.get(id) ?? 0) + 1);
        if (disposed) return;
        // Also the one on its way back on show, still as it was read before.
        if ([untracked(current)?.id, untracked(detail)?.id].includes(id))
          detail.set({ id, detail: now });
        if (untracked(detailFailed)?.id === id) detailFailed.set(null);
      };
      const read = await instance.dashboard(id, signal);
      // Another page may edit it by now.
      if (disposed || signal.aborted) throw abortError();
      keep(read);
      const editor = createDashboardEditor(instance, read, keep);
      editors.set({ ...untracked(editors), [id]: editor });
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
      const list = untracked(dashboards);
      const other = list[list.findIndex((entry) => entry.id === id) + by];
      return other
        ? place(id, by < 0 ? 'before' : 'after', other.id)
        : Promise.resolve();
    },

    /** Moves a dashboard just before or after another. */
    place,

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
      confirm((list) =>
        list.map((entry) =>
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
