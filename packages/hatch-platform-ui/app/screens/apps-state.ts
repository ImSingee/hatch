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
import type { AppSessions, ShowAgainSince } from '../core/app-sessions';
import { goneApps, openRequest } from '../core/apps';
import type { AppSummary } from '../core/apps';
import { inFlight, oneAtATime } from '../core/promises';
import { UiError, isCancelled } from '../core/errors';
import type {
  AppsClosedReason,
  AppsOpenRequest,
  AppsOpenResponse,
} from '../host/contract';
import type { HostApps } from '../host/api';
import type { Ctx } from './ctx';
import { createIcons } from './icons';

/** How often the list is read again: Apps are deployed from elsewhere. */
const REFRESH_MS = 30_000;

export type AppsState = ReturnType<typeof createApps>;

export function createApps(ctx: Pick<Ctx, 'host' | 'instance'>) {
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
  const iconReader = createIcons(ctx.instance);
  const { icons } = iconReader;
  let attempts = 0;
  let disposed = false;
  /** Sessions the host ended while no App held them (`hostEnded`). */
  let unmatched = NO_UNMATCHED_ENDS;
  /** Running sessions the host could not attach to this UI's view
   * (`apps.attach` failed): they still run, and show so until the user
   * tries again or closes them. */
  const unattached = signal<ReadonlySet<string>>(new Set());
  /** Apps whose close is out: it may fail and give the App its session
   * back, so the list keeps them meanwhile (`held`). */
  const closing = signal<ReadonlySet<string>>(new Set());
  /** The Apps the list keeps showing even when they were archived or left
   * the list: those whose session runs or opens, or whose close is out. */
  const held = (): ReadonlySet<string> =>
    new Set([...heldApps(sessions()), ...closing()]);
  /** Apps whose Show again is out (one at a time per App), with the
   * session it shows and what happened to the request since
   * (`shownAgain`). */
  const showing = new Map<
    string,
    { sessionId: string; since: ShowAgainSince; byUser: boolean }
  >();
  /** Attempts the user closed while their open was out: a session the host
   * still answers with is closed for the user, who would otherwise hear it
   * play on. */
  const closedOpening = new Set<number>();
  /** The session an App ran before it was closed to start again, until it
   * runs: what it plays goes on, and only that session's close by the user
   * ends it when no other session comes. */
  const restarting = new Map<
    string,
    { sessionId: string; closed: Promise<void> }
  >();
  /** The App was closed: an answer to its Show again that is still
   * out is stale, even if the close fails and the App runs as before. (An
   * open waits for that answer, so it never cancels it.) */
  const cancelShowing = (appId: string, byUser: boolean) => {
    const shown = showing.get(appId);
    if (!shown) return;
    shown.since = 'cancelled';
    shown.byUser ||= byUser;
  };
  /** Opens, Show again requests and closes still out, by App, until the
   * close each sends to clean up has settled too: opening the App again
   * waits for all of them, since a host may hand back the same session,
   * which one of those closes would end. */
  const outstanding = inFlight();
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
            new Set([...untracked(held), ...outstanding.keys()]),
          ),
        );
        apps.set(list);
        loadFailed.set(null);
        iconReader.read(list);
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
    route = '',
  ): Promise<
    AppsOpenRequest | Extract<AppsOpenResponse, { error: unknown }>
  > => {
    const listed = openRequest(app, route);
    if (listed) return listed;
    const detail = await ctx.instance.app(app.id);
    return (
      openRequest(detail, route) ?? {
        error: {
          code: !detail.live
            ? 'not_deployed'
            : detail.hasPage
              ? 'instance_outdated'
              : 'no_frontend',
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
    if (next.appId) {
      ended.set({ ...untracked(ended), [next.appId]: reason });
      const shown = showing.get(next.appId);
      // Ended by signing out, the App has nothing to show again: an answer
      // is stale, and a refusal no failure of the user's.
      if (shown?.sessionId === sessionId && shown.since === null)
        shown.since = reason === 'signed_out' ? 'cancelled' : 'replaced';
    }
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
      !outstanding.busy()
    )
      unmatched = NO_UNMATCHED_ENDS;
  };

  /** Runs `work` for the App as outstanding until it, and every session
   * it handed to `cleanup` to close, has settled. */
  const track = <T>(
    host: HostApps,
    appId: string,
    work: (
      cleanup: (sessionId: string, byUser?: boolean) => void,
    ) => Promise<T>,
  ): Promise<T> => {
    const closes: Promise<unknown>[] = [];
    const run = work((sessionId, byUser) => {
      closes.push(host.close(sessionId, byUser).catch(() => undefined));
    });
    const all = () => Promise.all(closes);
    outstanding.track(appId, run.then(all, all));
    void outstanding.after(appId).then(forgetIfIdle);
    return run;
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
    held,
    refresh,

    /** Asks the host to run the App at `route` (`''` its home), unless it
     * runs or is opening. `latest` reads again what to open, once the App
     * shows as opening. */
    open(app: AppSummary, route = '', latest = async () => ({ app, route })) {
      if (!hostApps || !app.live) return;
      if (!needsOpen(untracked(sessions), app.id)) return;
      const attempt = ++attempts;
      sessions.set(opening(untracked(sessions), app.id, attempt, route));
      const rest = { ...untracked(ended) };
      delete rest[app.id];
      ended.set(rest);
      const earlier = outstanding.after(app.id);
      // Closed, opened again or gone meanwhile: nothing to read or ask.
      const current = () =>
        !disposed && openingUnder(untracked(sessions), app.id, attempt);
      void track(hostApps, app.id, (cleanup) =>
        earlier
          .then(() => (current() ? latest() : null))
          .then((asked) =>
            asked && current() ? requestFor(asked.app, asked.route) : null,
          )
          .then((request) =>
            !request || !current()
              ? null
              : 'error' in request
                ? request
                : hostApps.open(request),
          )
          .then((answer) => {
            if (!answer) return;
            if (disposed) {
              if (!('error' in answer))
                cleanup(answer.sessionId, closedOpening.has(attempt));
              return;
            }
            if (!('error' in answer)) restarting.delete(app.id);
            const next = opened(untracked(sessions), app.id, attempt, answer);
            sessions.set(next.state);
            if (next.orphan) cleanup(next.orphan, closedOpening.has(attempt));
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
          .finally(() => {
            closedOpening.delete(attempt);
            forgetIfIdle();
          }),
      );
    },

    /** Opening a running App again brings it to the front, where the
     * host shows it on its own. Nothing is asked, and an answer changes
     * nothing but is closed, once the App no longer runs that session
     * (closed, ended) or the screen went; `null` then, also when signing
     * out cut the request off. */
    async showAgain(app: AppSummary): Promise<AppsOpenResponse | null> {
      const current = sessionOf(untracked(sessions), app.id);
      if (!hostApps || current?.kind !== 'running' || showing.has(app.id))
        return null;
      const { sessionId } = current;
      const still = () =>
        !disposed && runningUnder(untracked(sessions), app.id, sessionId);
      const shown = {
        sessionId,
        since: null as ShowAgainSince,
        byUser: false,
      };
      showing.set(app.id, shown);
      const cancelled = () => shown.since === 'cancelled';
      // As an open: the App's earlier opens and closes, and the closes they
      // sent, settle first, since the host may answer with a session one of
      // those closes would end.
      const earlier = outstanding.after(app.id);
      return track(hostApps, app.id, async (cleanup) => {
        try {
          await earlier;
          if (cancelled() || !still()) return null;
          const request = await requestFor(app);
          if (cancelled() || !still()) return null;
          if ('error' in request) return request;
          const answer = await hostApps.open(request);
          if (disposed) {
            if (!('error' in answer)) cleanup(answer.sessionId, shown.byUser);
            return null;
          }
          const live = !cancelled() && still();
          // The host ended the session while it was asked to show it, and
          // the user has not closed the App since: a session the answer
          // names replaces it.
          const next = shownAgain(
            untracked(sessions),
            app.id,
            sessionId,
            answer,
            shown.since,
          );
          sessions.set(next.state);
          if (next.close) cleanup(next.close, shown.byUser);
          const adopted =
            shown.since === 'replaced' &&
            !('error' in answer) &&
            runningUnder(untracked(sessions), app.id, answer.sessionId);
          if (adopted) {
            const rest = { ...untracked(ended) };
            delete rest[app.id];
            ended.set(rest);
          }
          settle(app.id);
          return live || adopted ? answer : null;
        } catch (error) {
          // Signed out, the screen went, or the user closed the App: nothing
          // failed for the user.
          if (disposed || isCancelled(error) || cancelled()) return null;
          throw error;
        } finally {
          showing.delete(app.id);
          forgetIfIdle();
        }
      });
    },

    /** The user closed the App, or it is about to start again (not
     * `byUser`). When the host could not close it, the App runs as before
     * (Close and the cleanup still reach it), unless the host ended it
     * meanwhile or the App opened again. */
    async close(app: AppSummary, byUser = true): Promise<void> {
      const before = sessionOf(untracked(sessions), app.id);
      cancelShowing(app.id, byUser);
      if (byUser && before?.kind === 'opening')
        closedOpening.add(before.attempt);
      const next = closeApp(untracked(sessions), app.id);
      sessions.set(next.state);
      if (!hostApps) return;
      const left = restarting.get(app.id);
      if (byUser) restarting.delete(app.id);
      if (!next.close) {
        // When the host could not close it, it runs as before.
        if (byUser && left)
          track(hostApps, app.id, () =>
            left.closed.then(() => hostApps.close(left.sessionId, true)),
          ).catch(() => undefined);
        return;
      }
      const sessionId = next.close;
      closing.set(new Set([...untracked(closing), app.id]));
      const done = track(hostApps, app.id, () =>
        hostApps.close(sessionId, byUser),
      );
      if (!byUser) restarting.set(app.id, { sessionId, closed: done });
      // Out of `closing` only once a failed close gave the session back, so
      // the row never leaves in between.
      const closed = () => {
        const rest = new Set(untracked(closing));
        rest.delete(app.id);
        closing.set(rest);
      };
      try {
        await done;
        closed();
      } catch (error) {
        if (restarting.get(app.id)?.sessionId === sessionId)
          restarting.delete(app.id);
        // The screen went while the close was out: the cleanup did not see
        // the session, so it is closed once more here.
        if (disposed)
          void hostApps.close(sessionId, byUser).catch(() => undefined);
        // The App runs its session still, unless the host ended it or
        // handed it to another App meanwhile. An open the user started
        // meanwhile waits for this close (`outstanding`), so it is the one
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
        closed();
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
      iconReader.dispose();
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
