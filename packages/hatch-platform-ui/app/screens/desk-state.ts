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
  DashboardDetail,
  DashboardSummary,
  PinnedApp,
} from '../core/desk';
import { isCancelled } from '../core/errors';
import { newestAnswers, oneAtATime } from '../core/promises';
import type { Ctx } from './ctx';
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

  const readList = oneAtATime(() =>
    instance
      .listDashboards()
      .then((list) => {
        if (disposed) return;
        dashboards.set(list);
        loadFailed.set(null);
      })
      .catch((error) => {
        if (!disposed && !isCancelled(error)) loadFailed.set(error);
      })
      .finally(() => loading.set(false)),
  );

  const detailOf = newestAnswers(() => {
    const id = untracked(current)?.id ?? null;
    return id === null
      ? Promise.resolve(null)
      : instance.dashboard(id).then((read) => ({ id, detail: read }));
  });
  const readDetail = async () => {
    const id = untracked(current)?.id ?? null;
    try {
      const answer = await detailOf();
      if (disposed || answer === null) {
        if (!disposed && id === null) detail.set(null);
        return;
      }
      detail.set(answer);
      // A late answer for another dashboard leaves this one's failure.
      if (untracked(detailFailed)?.id === answer.id) detailFailed.set(null);
      // Names and intervals changed elsewhere follow.
      const summary = answer.detail.dashboard;
      const list = untracked(dashboards);
      if (
        list.some(
          (entry) =>
            entry.id === summary.id &&
            (entry.name !== summary.name ||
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
