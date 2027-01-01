/**
 * The Desk screen's state, beside its layout as the Apps screen's is: the
 * user's dashboards and the one on show with its widgets, from the public
 * API the CLI uses (`hatch dashboard`). The pinned Apps come from
 * `pins-state.ts`, which the sidebar shares. Native widgets run through
 * `widgets-state.ts`.
 */
import { signal, untracked } from 'nsh';
import { shownDashboard } from '../core/desk';
import type {
  AvailableWidget,
  DashboardDetail,
  DashboardSummary,
  DeskChange,
} from '../core/desk';
import { abortError, isCancelled } from '../core/errors';
import { newestAnswers, oneAtATime } from '../core/promises';
import type { Ctx } from './ctx';
import { createDashboardEditor } from './dashboard-editor-state';
import type { DashboardEditor } from './dashboard-editor-state';
import { createEditedList } from './edited-list';
import type { PinsState } from './pins-state';
import { createWidgets } from './widgets-state';

export type DeskState = ReturnType<typeof createDesk>;

export function createDesk(
  ctx: Pick<Ctx, 'host' | 'instance'>,
  pinned: PinsState,
) {
  const { instance } = ctx;
  const boards = createEditedList<DashboardSummary>({
    read: () => instance.listDashboards(),
    // Only the move: the order may have changed elsewhere meanwhile.
    move: (id, side, other) => instance.moveDashboard(id, side, other),
  });
  const dashboards = boards.items;
  const change = boards.change;
  const place = boards.place;
  /** The dashboard the user picked; `null` for the first pinned one. */
  const picked = signal<string | null>(null);
  /** The detail of the dashboard on show, by its id. */
  const detail = signal<{ id: string; detail: DashboardDetail } | null>(null);
  const detailFailed = signal<{ id: string; error: unknown } | null>(null);
  /** When the Desk last read everything: its greeting and date follow. */
  const now = signal(new Date());
  const widgets = createWidgets(ctx.host);
  // The Apps to pin, and those of the widgets to add.
  pinned.readEveryIcon();
  let disposed = false;

  /** The dashboard that was on show when the list was last read: it stays,
   * whatever the order or the pins become. */
  const kept = signal<string | null>(null);
  const current = (): DashboardSummary | null => {
    const list = dashboards();
    const id = picked();
    return shownDashboard(
      list,
      list.some((entry) => entry.id === id) ? id : kept(),
    );
  };
  const readList = async () => {
    const keep = () => kept.set(untracked(current)?.id ?? null);
    keep();
    await boards.read();
    keep();
  };

  /** The dashboards being edited, by id: a draft stays until it is saved or
   * let go, wherever the user goes meanwhile. */
  const editors = signal<Readonly<Record<string, DashboardEditor>>>({});
  const unsaved = (id: string): DashboardEditor | null => {
    const editor = editors()[id];
    return editor && (editor.dirty() || !editor.takes()) ? editor : null;
  };
  /** The dashboard whose editor page is open. */
  const editing = signal<string | null>(null);
  /** It changed elsewhere while that page was open. */
  let changedMeanwhile = false;
  /** Whether the user can still get to the draft of the dashboard `id`: not
   * once it was deleted, here or elsewhere. */
  const reachable = (id: string) =>
    editing() === id || dashboards().some((entry) => entry.id === id);
  /** The widgets the Apps offer; `null` until they are read. */
  const available = signal<AvailableWidget[] | null>(null);
  const availableFailed = signal<unknown>(null);
  /** Counts what the editor of each dashboard reads and saves: a read of that
   * dashboard from before it is left out. */
  const edits = new Map<string, number>();

  const detailOf = newestAnswers(() => {
    const id = untracked(current)?.id ?? null;
    return id === null
      ? Promise.resolve(null)
      : instance.dashboard(id).then((read) => ({ id, detail: read }));
  });
  const readDetail = async () => {
    const id = untracked(current)?.id ?? null;
    const before = boards.changes();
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
      if (before !== boards.changes()) return;
      const summary = answer.detail.dashboard;
      if (
        untracked(boards.confirmed).some(
          (entry) =>
            entry.id === summary.id &&
            (entry.name !== summary.name ||
              entry.description !== summary.description ||
              entry.pinned !== summary.pinned ||
              entry.autoRefreshSeconds !== summary.autoRefreshSeconds),
        )
      )
        boards.confirm((list) =>
          list.map((entry) =>
            entry.id === summary.id ? { ...entry, ...summary } : entry,
          ),
        );
    } catch (error) {
      if (!disposed && !isCancelled(error) && id !== null)
        detailFailed.set({ id, error });
    }
  };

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
    ...pinned,
    hostApps: ctx.host.apps,
    dashboards,
    loading: boards.loading,
    loadFailed: boards.failed,
    current,
    detail,
    detailFailed,
    now,
    widgets,
    available,
    availableFailed,

    /** Reads the widgets to add and the Apps that have none. */
    readAvailable,
    readToAdd: () => Promise.all([readAvailable(), pinned.readApps()]),

    /** The draft of the dashboard `id` to go on with: one with changes, or
     * whose save is not over. */
    unsaved,

    /** Whether there is one to save or to let go. */
    anyUnsaved: () =>
      Object.keys(editors()).some(
        (id) => unsaved(id) !== null && reachable(id),
      ),

    /** The editor page of the dashboard `id` opened; answers what to call
     * once it closed. */
    openEditor(id: string): () => void {
      editing.set(id);
      return () => {
        editing.set(null);
        if (!changedMeanwhile) return;
        changedMeanwhile = false;
        if (!disposed) void readDetail();
      };
    },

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
      await Promise.all([readDetail(), pinned.readToPin()]);
    },

    /** Reads the dashboard on show again (it changed, or a refresh). */
    readDetail,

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
      boards.confirm((list) =>
        list.map((entry) =>
          entry.id === saved.id
            ? { ...entry, autoRefreshSeconds: saved.autoRefreshSeconds }
            : entry,
        ),
      );
    },

    /** Reads again what changed elsewhere, as the platform's events say: of
     * the dashboard on show its widgets and their places too, though not
     * under its open editor. The pins follow by themselves. */
    changed(what: DeskChange) {
      // Also for the pins: the dashboards' order and pins come with them.
      if (what !== 'apps')
        void readList().then(() => {
          // After the list, which may no longer have the one on show.
          if (disposed || what === 'pins') return;
          if (untracked(editing) === null) void readDetail();
          else changedMeanwhile = true;
        });
    },

    /** Signed out, or another user or instance; the pins are not the
     * Desk's to end. */
    dispose() {
      disposed = true;
      boards.dispose();
      widgets.dispose();
    },
  };
}
