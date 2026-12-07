/**
 * The Apps screen's state, beside the layout as a chat's is
 * (`chat-state.ts`): the instance's Apps and their icons, and the App
 * sessions this UI asked its host to run (`core/app-sessions.ts` holds the
 * rules). Opening, closing and the host ending a session go through here.
 */
import { signal, untracked } from 'nsh';
import {
  NO_APP_SESSIONS,
  NO_UNMATCHED_ENDS,
  closeApp,
  heldApps,
  holderOf,
  hostEnded,
  needsOpen,
  openFailed,
  opened,
  opening,
  openingUnder,
  opensOut,
  runningSessions,
  runningUnder,
  sessionOf,
  settled,
  shownAgain,
} from '../core/app-sessions';
import type { AppSessions } from '../core/app-sessions';
import { goneApps, openRequest } from '../core/apps';
import type { AppSummary } from '../core/apps';
import { inFlight, oneAtATime } from '../core/promises';
import { UiError, isCancelled } from '../core/errors';
import type {
  AppsClosedReason,
  AppsOpenRequest,
  AppsOpenResponse,
} from '../host/contract';
import type { Ctx } from './ctx';

/** How often the list is read again: Apps are deployed from elsewhere. */
const REFRESH_MS = 30_000;
/** Icons are read this many at a time. */
const ICON_READS = 4;

export type AppsState = ReturnType<typeof createApps>;

export function createApps(ctx: Ctx) {
  const hostApps = ctx.host.apps;
  const apps = signal<AppSummary[]>([]);
  /** Apps that left the list (archived or deleted elsewhere) while their
   * session ran or opened, as last listed: the list keeps them so the
   * user can close them (`shownApps`). */
  const departed = signal<AppSummary[]>([]);
  const loading = signal(true);
  const loadFailed = signal<unknown>(null);
  const sessions = signal<AppSessions>(NO_APP_SESSIONS);
  /** Why an App's last session ended, until it opens again. */
  const ended = signal<Readonly<Record<string, AppsClosedReason>>>({});
  /** Icons as `data:` URLs by icon path; `null` once one failed. */
  const icons = signal<Readonly<Record<string, string | null>>>({});
  let attempts = 0;
  let disposed = false;
  /** Sessions the host ended while no App held them (`hostEnded`). */
  let unmatched = NO_UNMATCHED_ENDS;
  /** Running sessions the host could not attach to this UI's view
   * (`apps.attach` failed): they still run, and show so until the user
   * tries again or closes them. */
  const unattached = signal<ReadonlySet<string>>(new Set());
  /** Apps whose Show again is out: one at a time per App. */
  const showing = new Set<string>();
  /** Closes still out, by App: opening the App again waits for its close,
   * which could otherwise end the session the host hands back. */
  const closing = inFlight();
  const iconQueue: string[] = [];
  let iconReaders = 0;

  /** Reads the icons not read yet, a few at a time. */
  const readIcons = (list: readonly AppSummary[]) => {
    const known = untracked(icons);
    for (const app of list)
      if (
        app.iconPath &&
        !Object.hasOwn(known, app.iconPath) &&
        !iconQueue.includes(app.iconPath)
      )
        iconQueue.push(app.iconPath);
    while (iconReaders < ICON_READS && iconQueue.length > 0) {
      iconReaders++;
      void (async () => {
        for (let path = iconQueue.shift(); path; path = iconQueue.shift()) {
          const icon = await ctx.instance.appIcon(path, 64).catch(() => null);
          if (disposed) return;
          icons.set({ ...untracked(icons), [path]: icon });
        }
        iconReaders--;
      })();
    }
  };

  const refresh = oneAtATime(() =>
    ctx.instance
      .listApps()
      .then((list) => {
        departed.set(
          goneApps(
            list,
            untracked(apps),
            untracked(departed),
            // A close still out may fail and give the App its session back.
            new Set([...heldApps(untracked(sessions)), ...closing.keys()]),
          ),
        );
        apps.set(list);
        loadFailed.set(null);
        readIcons(list);
      })
      .catch((error) => {
        if (!isCancelled(error)) loadFailed.set(error);
      })
      .finally(() => {
        loading.set(false);
      }),
  );

  /** What `apps.open` sends for the App: `ListApps` names no runtime, so
   * the App is read for it (`GetApp`), as the Mobile app does. */
  const requestFor = async (
    app: AppSummary,
  ): Promise<
    AppsOpenRequest | Extract<AppsOpenResponse, { error: unknown }>
  > => {
    const listed = openRequest(app);
    if (listed) return listed;
    const detail = await ctx.instance.app(app.id);
    return (
      openRequest(detail) ?? {
        error: {
          code: detail.live ? 'no_frontend' : 'not_deployed',
          message: '',
        },
      }
    );
  };

  /** The App whose session `sessionId` was: it has none now, because of
   * `reason`. */
  const end = (sessionId: string, reason: AppsClosedReason) => {
    const next = hostEnded(untracked(sessions), unmatched, sessionId, reason);
    sessions.set(next.state);
    unmatched = next.unmatched;
    if (next.appId) ended.set({ ...untracked(ended), [next.appId]: reason });
    forgetIfIdle();
  };

  /** Applies an `apps.closed` that came before the answer which gave the
   * App its session. */
  const settle = (appId: string) => {
    const next = settled(untracked(sessions), unmatched, appId);
    if (next.reason === null) return;
    sessions.set(next.state);
    ended.set({ ...untracked(ended), [appId]: next.reason });
  };

  /** Once no answer is out (an open, a Show again, a close), no ended
   * session can be named again: they are forgotten. */
  const forgetIfIdle = () => {
    if (
      unmatched.size > 0 &&
      !opensOut(untracked(sessions)) &&
      showing.size === 0 &&
      !closing.busy()
    )
      unmatched = NO_UNMATCHED_ENDS;
  };

  void refresh();
  const timer = setInterval(() => void refresh(), REFRESH_MS);
  // Before any open: a session may end as soon as it starts.
  const unlisten =
    hostApps?.onClosed((event) => end(event.sessionId, event.reason)) ??
    (() => undefined);

  return {
    hostApps,
    apps,
    departed,
    loading,
    loadFailed,
    sessions,
    ended,
    unattached,
    icons,
    refresh,

    /** Asks the host to run the App, unless it runs or is opening. */
    open(app: AppSummary) {
      if (!hostApps || !app.live) return;
      if (!needsOpen(untracked(sessions), app.id)) return;
      const attempt = ++attempts;
      sessions.set(opening(untracked(sessions), app.id, attempt));
      const rest = { ...untracked(ended) };
      delete rest[app.id];
      ended.set(rest);
      closing
        .after(app.id)
        .then(() => requestFor(app))
        .then((request) =>
          // Closed, opened again or gone while the App was read: nothing
          // to ask the host.
          disposed || !openingUnder(untracked(sessions), app.id, attempt)
            ? null
            : 'error' in request
              ? request
              : hostApps.open(request),
        )
        .then((answer) => {
          if (!answer) return;
          if (disposed) {
            if (!('error' in answer))
              void hostApps.close(answer.sessionId).catch(() => undefined);
            return;
          }
          const next = opened(untracked(sessions), app.id, attempt, answer);
          sessions.set(next.state);
          if (next.orphan)
            void hostApps.close(next.orphan).catch(() => undefined);
          settle(app.id);
        })
        .catch((error) => {
          if (disposed) return;
          sessions.set(
            openFailed(
              untracked(sessions),
              app.id,
              attempt,
              String(error),
              error instanceof UiError && error.code === 'not_found'
                ? 'not_found'
                : 'failed',
            ),
          );
        })
        .finally(forgetIfIdle);
    },

    /** Opening a running App again brings it to the front, where the
     * host shows it on its own. Nothing is asked, and an answer changes
     * nothing but is closed, once the App no longer runs that session
     * (closed, ended) or the screen went; `null` then. */
    async showAgain(app: AppSummary): Promise<AppsOpenResponse | null> {
      const current = sessionOf(untracked(sessions), app.id);
      if (!hostApps || current?.kind !== 'running' || showing.has(app.id))
        return null;
      const { sessionId } = current;
      const still = () =>
        !disposed && runningUnder(untracked(sessions), app.id, sessionId);
      showing.add(app.id);
      try {
        const request = await requestFor(app);
        if (!still()) return null;
        if ('error' in request) return request;
        const answer = await hostApps.open(request);
        if (disposed) {
          if (!('error' in answer))
            void hostApps.close(answer.sessionId).catch(() => undefined);
          return null;
        }
        const live = still();
        // The host ended the session while it was asked to show it, and
        // nothing has opened or closed the App since: a session the answer
        // names replaces it.
        const replaced =
          sessionOf(untracked(sessions), app.id) === null &&
          Object.hasOwn(untracked(ended), app.id);
        const next = shownAgain(
          untracked(sessions),
          app.id,
          sessionId,
          answer,
          replaced,
        );
        sessions.set(next.state);
        if (next.close) void hostApps.close(next.close).catch(() => undefined);
        const adopted =
          !live &&
          !('error' in answer) &&
          runningUnder(untracked(sessions), app.id, answer.sessionId);
        if (adopted) {
          const rest = { ...untracked(ended) };
          delete rest[app.id];
          ended.set(rest);
        }
        settle(app.id);
        return live || adopted ? answer : null;
      } finally {
        showing.delete(app.id);
        forgetIfIdle();
      }
    },

    /** The user closed the App. When the host could not close it, the App
     * runs as before (Close and the cleanup still reach it), unless the
     * host ended it meanwhile or the App opened again. */
    async close(app: AppSummary): Promise<void> {
      const before = sessionOf(untracked(sessions), app.id);
      const next = closeApp(untracked(sessions), app.id);
      sessions.set(next.state);
      if (!next.close || !hostApps) return;
      const sessionId = next.close;
      const done = hostApps.close(sessionId);
      closing.track(app.id, done);
      void closing.after(app.id).then(forgetIfIdle);
      try {
        await done;
      } catch (error) {
        // The screen went while the close was out: the cleanup did not see
        // the session, so it is closed once more here.
        if (disposed) void hostApps.close(sessionId).catch(() => undefined);
        // The App runs its session still, unless the host ended it or
        // handed it to another App meanwhile. An open the user started
        // meanwhile waits for this close (`closing`), so it is the one
        // that gives way: it asks the host nothing, and the App runs as
        // before.
        const now = sessionOf(untracked(sessions), app.id);
        if (
          !disposed &&
          before?.kind === 'running' &&
          (now === null || now.kind === 'opening') &&
          holderOf(untracked(sessions), sessionId) === null &&
          !unmatched.has(sessionId)
        )
          sessions.set({ ...untracked(sessions), [app.id]: before });
        throw error;
      }
    },

    /** `apps.attach` found the session gone: the App shows as closed. */
    gone(sessionId: string) {
      end(sessionId, 'closed');
    },

    /** `apps.attach` failed: the session may still run, so it stays this
     * UI's (Close and the cleanup reach it) and says it cannot show. */
    attachFailed(sessionId: string) {
      unattached.set(new Set([...untracked(unattached), sessionId]));
    },

    /** The user asks to attach the session again. */
    retryAttach(sessionId: string) {
      const rest = new Set(untracked(unattached));
      rest.delete(sessionId);
      unattached.set(rest);
    },

    /** Signed out, or another user or instance: this UI's Apps end too. */
    dispose() {
      disposed = true;
      clearInterval(timer);
      unlisten();
      for (const sessionId of runningSessions(untracked(sessions)))
        void hostApps?.close(sessionId).catch(() => undefined);
    },
  };
}

/**
 * Attaches the session to the host's view `viewId` once, when the view is
 * laid out (`onLayout`). Calls `onGone` when the host answers that it no
 * longer has the session, and `onFailed` when the call failed (a timeout, a
 * refusal): that says nothing of the session. Nothing after `stop` (the
 * view went).
 */
export function attacher(
  sessionId: string,
  viewId: string,
  attach: (sessionId: string, viewId: string) => Promise<boolean>,
  onGone: (sessionId: string) => void,
  onFailed: (sessionId: string) => void,
): { onLayout: () => void; stop: () => void } {
  let asked = false;
  let current = true;
  return {
    onLayout() {
      if (asked) return;
      asked = true;
      attach(sessionId, viewId)
        .then((attached) => {
          if (current && !attached) onGone(sessionId);
        })
        .catch((error) => {
          if (!current) return;
          console.warn(`platform-ui: apps.attach failed: ${String(error)}`);
          onFailed(sessionId);
        });
    },
    stop() {
      current = false;
    },
  };
}
