/**
 * The Desk's widgets that the host runs: one App session per placement on a
 * `widget:<id>` surface, apart from the Apps screen's
 * sessions. The screen says which placements should run (`sync`): those
 * of the dashboard on show while the Desk is on screen, none otherwise, so
 * a widget runs only while it can be seen. The rules of `app-sessions.ts`
 * hold by placement: an answer to an open the Desk no longer wants is
 * closed, and a session the host ended leaves, even before the answer that
 * named it. Events about a session that arrive before the answer naming it
 * are kept until it comes.
 */
import { signal, untracked } from 'nsh';
import {
  NO_APP_SESSIONS,
  NO_UNMATCHED_ENDS,
  closeApp,
  holderOf,
  hostEnded,
  needsOpen,
  openFailed,
  opened,
  opening,
  openingUnder,
  opensOut,
  runningSessions,
  sessionOf,
  settled,
} from '../core/app-sessions';
import type { AppSessions } from '../core/app-sessions';
import { widgetOpenRequest } from '../core/desk';
import type { DeskWidget } from '../core/desk';
import { inFlight } from '../core/promises';
import type { HostApps, HostWidgets } from '../host/api';
import type {
  AppsClosedReason,
  AppsOpenErrorCode,
  WidgetUnits,
} from '../host/contract';

/** How long a widget has to run its entry module, as on the Web. */
export const WIDGET_START_TIMEOUT_MS = 30_000;
/** How long a refresh may take before the card stops waiting for it. */
export const WIDGET_REFRESH_TIMEOUT_MS = 30_000;

/** A placement the Desk wants running, at its grid units. */
export type WantedWidget = {
  widget: DeskWidget;
  units: WidgetUnits;
  /** The dashboard it is placed on. */
  dashboardId: string;
};

/** What a native widget's card shows. */
export type WidgetView =
  | { kind: 'idle' }
  | { kind: 'opening' }
  /** Running; `started` once its entry module ran. */
  | { kind: 'running'; sessionId: string; started: boolean }
  | { kind: 'failed'; code: AppsOpenErrorCode }
  | { kind: 'ended'; reason: AppsClosedReason }
  /** Running, but the host could not show it in the card's view. */
  | { kind: 'unattached'; sessionId: string };

type Early = { started: boolean; refreshable: boolean | null };

export type WidgetsState = ReturnType<typeof createWidgets>;

const keysOf = ({ widget }: WantedWidget): string =>
  (widget.reserved ?? []).join('\n');

export function createWidgets(host: {
  apps: HostApps | null;
  widgets: HostWidgets | null;
}) {
  const hostApps = host.apps;
  const hostWidgets = host.widgets;
  /** Whether this host runs widgets: it shows them in views of the UI's
   * own (`apps.attach`). */
  const supported = Boolean(hostApps?.attach && hostWidgets);
  /** Placement id → its session. */
  const sessions = signal<AppSessions>(NO_APP_SESSIONS);
  /** Running sessions whose entry module ran. */
  const started = signal<ReadonlySet<string>>(new Set());
  /** Running sessions that said they refresh. */
  const refreshable = signal<ReadonlySet<string>>(new Set());
  /** Session id → the refresh it waits for. */
  const refreshing = signal<Readonly<Record<string, string>>>({});
  /** Why a placement's last session ended, until it opens again. */
  const ended = signal<Readonly<Record<string, AppsClosedReason>>>({});
  /** Running sessions the host could not attach to the card's view. */
  const unattached = signal<ReadonlySet<string>>(new Set());
  let wanted: ReadonlyMap<string, WantedWidget> = new Map();
  /** The runtime each placement was last opened with. */
  const openedAs = new Map<string, DeskWidget['runtime']>();
  let unmatched = NO_UNMATCHED_ENDS;
  /** Events about sessions no placement holds yet, while opens are out. */
  const early = new Map<string, Early>();
  /** The units each running session was last given. */
  const units = new Map<string, WidgetUnits>();
  /** The keys the host was told each running session's App keeps. */
  const kept = new Map<string, string>();
  const startTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Opens and closes still out, by placement: an open waits for them, as
   * the host may hand back a session one of those closes would end. */
  const outstanding = inFlight();
  let attempts = 0;
  let requests = 0;
  let disposed = false;

  const without = (set: ReadonlySet<string>, id: string) => {
    if (!set.has(id)) return set;
    const next = new Set(set);
    next.delete(id);
    return next;
  };
  const withoutKey = <T>(map: Readonly<Record<string, T>>, key: string) => {
    if (!Object.hasOwn(map, key)) return map;
    const next = { ...map };
    delete next[key];
    return next;
  };

  /** Forgets what the session told: it no longer runs here. */
  const forgetSession = (sessionId: string) => {
    started.set(without(untracked(started), sessionId));
    refreshable.set(without(untracked(refreshable), sessionId));
    refreshing.set(withoutKey(untracked(refreshing), sessionId));
    unattached.set(without(untracked(unattached), sessionId));
    units.delete(sessionId);
    kept.delete(sessionId);
    clearTimeout(startTimers.get(sessionId));
    startTimers.delete(sessionId);
    clearTimeout(refreshTimers.get(sessionId));
    refreshTimers.delete(sessionId);
  };

  const forgetIfIdle = () => {
    if (!opensOut(untracked(sessions)) && !outstanding.busy()) {
      unmatched = NO_UNMATCHED_ENDS;
      early.clear();
    }
  };

  const closeSession = (placement: string, sessionId: string) => {
    forgetSession(sessionId);
    if (!hostApps) return;
    const done = hostApps.close(sessionId).catch(() => undefined);
    outstanding.track(placement, done);
    void outstanding.after(placement).then(forgetIfIdle);
  };

  /** The placement's session failed to start: it is closed. */
  const fail = (placement: string, sessionId: string, code: string) => {
    const now = sessionOf(untracked(sessions), placement);
    if (now?.kind !== 'running' || now.sessionId !== sessionId) return;
    sessions.set({
      ...untracked(sessions),
      [placement]: { kind: 'failed', code, message: '', route: '' },
    });
    closeSession(placement, sessionId);
  };

  /** The session now runs the placement: what came before the answer
   * applies, and it has a while to start. */
  const began = (placement: string, sessionId: string, at: WidgetUnits) => {
    units.set(sessionId, at);
    const before = early.get(sessionId);
    early.delete(sessionId);
    if (before?.started)
      started.set(new Set([...untracked(started), sessionId]));
    if (before?.refreshable)
      refreshable.set(new Set([...untracked(refreshable), sessionId]));
    if (!before?.started)
      startTimers.set(
        sessionId,
        setTimeout(() => {
          startTimers.delete(sessionId);
          if (!untracked(started).has(sessionId))
            fail(placement, sessionId, 'start_timeout');
        }, WIDGET_START_TIMEOUT_MS),
      );
  };

  const open = (placement: string, want: WantedWidget) => {
    if (!hostApps || !supported) return;
    const attempt = ++attempts;
    openedAs.set(placement, want.widget.runtime);
    sessions.set(opening(untracked(sessions), placement, attempt));
    ended.set(withoutKey(untracked(ended), placement));
    const request = widgetOpenRequest(
      want.widget,
      want.units,
      want.dashboardId,
    );
    const current = () =>
      !disposed && openingUnder(untracked(sessions), placement, attempt);
    /** Closes of sessions the answer named that no one holds: part of
     * this open's work, so a later open waits for them too. */
    const closes: Promise<unknown>[] = [];
    const orphan = (sessionId: string) => {
      closes.push(hostApps.close(sessionId).catch(() => undefined));
    };
    const work = outstanding
      .after(placement)
      .then(() => (current() ? hostApps.open(request) : null))
      .then((answer) => {
        if (!answer) return;
        if (disposed) {
          if (!('error' in answer)) orphan(answer.sessionId);
          return;
        }
        // Widgets show only in the card's view.
        if (!('error' in answer) && answer.presentation !== 'embedded') {
          orphan(answer.sessionId);
          sessions.set(
            openFailed(
              untracked(sessions),
              placement,
              attempt,
              '',
              'unsupported_runtime',
            ),
          );
          return;
        }
        const next = opened(untracked(sessions), placement, attempt, answer);
        sessions.set(next.state);
        if (next.orphan) orphan(next.orphan);
        if ('error' in answer || next.orphan) return;
        const end = settled(untracked(sessions), unmatched, placement);
        if (end.reason !== null) {
          sessions.set(end.state);
          ended.set({ ...untracked(ended), [placement]: end.reason });
          return;
        }
        // The units and the keys may have changed while the open was out.
        began(placement, answer.sessionId, request.widget?.units ?? want.units);
        kept.set(answer.sessionId, keysOf(want));
        pushUnits(placement);
        pushKeys(placement);
      })
      .catch((error) => {
        if (disposed) return;
        sessions.set(
          openFailed(untracked(sessions), placement, attempt, String(error)),
        );
      });
    const all = () => Promise.all(closes);
    outstanding.track(placement, work.then(all, all));
    void outstanding.after(placement).then(forgetIfIdle);
  };

  /** Gives the placement's running session its wanted units, if they
   * changed. */
  const pushUnits = (placement: string) => {
    const session = sessionOf(untracked(sessions), placement);
    const want = wanted.get(placement);
    if (session?.kind !== 'running' || !want || !hostWidgets) return;
    const last = units.get(session.sessionId);
    if (last && last.w === want.units.w && last.h === want.units.h) return;
    units.set(session.sessionId, want.units);
    hostWidgets.units(session.sessionId, want.units);
  };

  /** Tells the host which keys the App of the placement's running session
   * keeps now, if they changed: it opens it again, which answers the session
   * that runs and replaces its `reserved`. */
  const pushKeys = (placement: string) => {
    const session = sessionOf(untracked(sessions), placement);
    const want = wanted.get(placement);
    if (session?.kind !== 'running' || !want || !hostApps) return;
    const { sessionId } = session;
    const before = kept.get(sessionId);
    const keys = keysOf(want);
    if (before === keys) return;
    kept.set(sessionId, keys);
    const told = hostApps
      .open(widgetOpenRequest(want.widget, want.units, want.dashboardId))
      .then((answer) =>
        // It had ended: the one that started instead is nobody's.
        'error' in answer || answer.sessionId === sessionId
          ? undefined
          : hostApps.close(answer.sessionId),
      )
      .catch(() => {
        // The host may not know them: the next `sync` tells it again.
        if (before !== undefined && kept.get(sessionId) === keys)
          kept.set(sessionId, before);
      });
    outstanding.track(placement, told);
    void outstanding.after(placement).then(forgetIfIdle);
  };

  const stop = (placement: string) => {
    openedAs.delete(placement);
    const next = closeApp(untracked(sessions), placement);
    sessions.set(next.state);
    ended.set(withoutKey(untracked(ended), placement));
    if (next.close) closeSession(placement, next.close);
  };

  /** The host ended `sessionId`. */
  const end = (sessionId: string, reason: AppsClosedReason) => {
    const next = hostEnded(untracked(sessions), unmatched, sessionId, reason);
    sessions.set(next.state);
    unmatched = next.unmatched;
    forgetSession(sessionId);
    early.delete(sessionId);
    if (next.appId !== null)
      ended.set({ ...untracked(ended), [next.appId]: reason });
    forgetIfIdle();
  };

  /** Runs `apply` for the placement holding `sessionId`, or keeps `note`
   * for the answer that will name it while an open is out. */
  const about = (
    sessionId: string,
    apply: () => void,
    note: (before: Early) => Early,
  ) => {
    if (disposed) return;
    if (holderOf(untracked(sessions), sessionId) !== null) apply();
    else if (opensOut(untracked(sessions)))
      early.set(
        sessionId,
        note(early.get(sessionId) ?? { started: false, refreshable: null }),
      );
  };

  const unlisten = [
    hostApps?.onClosed((event) => end(event.sessionId, event.reason)),
    hostWidgets?.onStarted(({ sessionId }) =>
      about(
        sessionId,
        () => {
          started.set(new Set([...untracked(started), sessionId]));
          clearTimeout(startTimers.get(sessionId));
          startTimers.delete(sessionId);
        },
        (before) => ({ ...before, started: true }),
      ),
    ),
    hostWidgets?.onRefreshable(({ sessionId, supported: can }) =>
      about(
        sessionId,
        () =>
          refreshable.set(
            can
              ? new Set([...untracked(refreshable), sessionId])
              : without(untracked(refreshable), sessionId),
          ),
        (before) => ({ ...before, refreshable: can }),
      ),
    ),
    hostWidgets?.onRefreshed(({ sessionId, requestId }) => {
      if (untracked(refreshing)[sessionId] !== requestId) return;
      refreshing.set(withoutKey(untracked(refreshing), sessionId));
      clearTimeout(refreshTimers.get(sessionId));
      refreshTimers.delete(sessionId);
    }),
  ];

  return {
    supported,
    /** Whether the widget is the host's to run; another shows in a web view,
     * or says why it does not. */
    runs: (widget: DeskWidget) =>
      widget.runtime === 'native' ||
      (widget.runtime === 'web' && supported && hostWidgets!.web),
    sessions,
    started,
    refreshable,
    refreshing,

    /** What the placement's card shows. */
    view(placement: string): WidgetView {
      const session = sessionOf(sessions(), placement);
      if (session === null) {
        const reason = ended()[placement];
        return reason ? { kind: 'ended', reason } : { kind: 'idle' };
      }
      if (session.kind === 'opening') return { kind: 'opening' };
      if (session.kind === 'failed')
        return { kind: 'failed', code: session.code };
      if (unattached().has(session.sessionId))
        return { kind: 'unattached', sessionId: session.sessionId };
      return {
        kind: 'running',
        sessionId: session.sessionId,
        started: started().has(session.sessionId),
      };
    },

    /** Whether `sessionId` is one of these widgets. */
    holds(sessionId: string): boolean {
      return holderOf(untracked(sessions), sessionId) !== null;
    },

    /** Whether the placement's widget refreshes, and is refreshing. */
    refreshState(placement: string): {
      supported: boolean;
      busy: boolean;
    } {
      const session = sessionOf(sessions(), placement);
      const can = refreshable();
      const busy = refreshing();
      if (session?.kind !== 'running') return { supported: false, busy: false };
      return {
        supported: can.has(session.sessionId),
        busy: Object.hasOwn(busy, session.sessionId),
      };
    },

    /**
     * The placements that should run now, at their units: the others
     * stop, those without a session start (a failed or ended one waits
     * for `retry`), and running ones take new units. One whose App now
     * brings it for another runtime starts anew.
     */
    sync(next: ReadonlyMap<string, WantedWidget>) {
      if (disposed) return;
      wanted = next;
      const current = untracked(sessions);
      for (const placement of Object.keys(current))
        if (!next.has(placement)) stop(placement);
      for (const placement of Object.keys(untracked(ended)))
        if (!next.has(placement))
          ended.set(withoutKey(untracked(ended), placement));
      for (const [placement, want] of next) {
        const runtime = openedAs.get(placement);
        if (runtime !== undefined && runtime !== want.widget.runtime)
          stop(placement);
        const session = sessionOf(untracked(sessions), placement);
        if (session === null) {
          if (!Object.hasOwn(untracked(ended), placement))
            open(placement, want);
        } else {
          pushUnits(placement);
          pushKeys(placement);
        }
      }
    },

    /** The user tries a failed or ended widget again. */
    retry(placement: string) {
      const want = wanted.get(placement);
      if (disposed || !want) return;
      const session = sessionOf(untracked(sessions), placement);
      if (session !== null && !needsOpen(untracked(sessions), placement))
        return;
      ended.set(withoutKey(untracked(ended), placement));
      open(placement, want);
    },

    /** Asks every started widget that refreshes to refresh, or the one at
     * `placement`; one refresh at a time per widget. */
    refresh(placement?: string) {
      if (disposed || !hostWidgets) return;
      for (const [id, session] of Object.entries(untracked(sessions))) {
        if (placement !== undefined && id !== placement) continue;
        if (session.kind !== 'running') continue;
        const { sessionId } = session;
        if (
          !untracked(started).has(sessionId) ||
          !untracked(refreshable).has(sessionId) ||
          Object.hasOwn(untracked(refreshing), sessionId)
        )
          continue;
        const requestId = `r${++requests}`;
        refreshing.set({ ...untracked(refreshing), [sessionId]: requestId });
        refreshTimers.set(
          sessionId,
          setTimeout(() => {
            refreshTimers.delete(sessionId);
            if (untracked(refreshing)[sessionId] === requestId)
              refreshing.set(withoutKey(untracked(refreshing), sessionId));
          }, WIDGET_REFRESH_TIMEOUT_MS),
        );
        hostWidgets.refresh(sessionId, requestId);
      }
    },

    /** `apps.attach` found the session gone. */
    gone(sessionId: string) {
      end(sessionId, 'closed');
    },

    /** `apps.attach` failed: the session may still run. */
    attachFailed(sessionId: string) {
      if (holderOf(untracked(sessions), sessionId) !== null)
        unattached.set(new Set([...untracked(unattached), sessionId]));
    },

    retryAttach(sessionId: string) {
      unattached.set(without(untracked(unattached), sessionId));
    },

    /** Signed out, or another user or instance: every widget ends now. */
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const stopListening of unlisten) stopListening?.();
      for (const sessionId of runningSessions(untracked(sessions))) {
        forgetSession(sessionId);
        void hostApps?.close(sessionId).catch(() => undefined);
      }
      sessions.set(NO_APP_SESSIONS);
      early.clear();
    },
  };
}
