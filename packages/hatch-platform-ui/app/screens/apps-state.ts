/**
 * The Apps screen's state, beside the layout as a chat's is
 * (`chat-state.ts`): the instance's Apps and their icons, and the App
 * sessions this UI asked its host to run (`core/app-sessions.ts` holds the
 * rules). Opening, closing and the host ending a session go through here.
 */
import { signal, untracked } from 'nsh';
import {
  addressRoute,
  elsewhere,
  NO_APP_SESSIONS,
  NO_UNMATCHED_ENDS,
  adopted,
  closeApp,
  heldApps,
  holderOf,
  hostEnded,
  movedTo,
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
  withoutFailed,
} from '../core/app-sessions';
import type {
  AppSession,
  AppSessions,
  ShowAgainSince,
} from '../core/app-sessions';
import { canOpen, goneApps, openRequest, updateOf } from '../core/apps';
import type { AppBuild, AppSummary } from '../core/apps';
import { inFlight, oneAtATime } from '../core/promises';
import { UiError, isCancelled } from '../core/errors';
import type {
  AppsClosedReason,
  AppsOpenRequest,
  AppsOpenResponse,
  HostServer,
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
  /** Counts the times the list was read. */
  const reads = signal(0);
  const sessions = signal<AppSessions>(NO_APP_SESSIONS);
  /** Why an App's last session ended, until it opens again. */
  const ended = signal<Readonly<Record<string, AppsClosedReason>>>({});
  const iconReader = createIcons(ctx.instance);
  const { icons } = iconReader;
  let attempts = 0;
  let disposed = false;
  /** Sessions the host ended while no App held them (`hostEnded`). */
  let unmatched = NO_UNMATCHED_ENDS;
  /** Sessions that ended, or that the host is asked to close: it may name
   * one among those with a server until it hears. No other has its id. */
  const over = signal<ReadonlySet<string>>(new Set());
  const markOver = (sessionId: string) =>
    over.set(new Set([...untracked(over), sessionId]));
  /** Has the host close `sessionId`, which runs on when that fails. */
  const closeSession = (
    host: HostApps,
    sessionId: string,
    byUser?: boolean,
  ) => {
    markOver(sessionId);
    return host.close(sessionId, byUser).catch((error: unknown) => {
      if (!unmatched.has(sessionId)) {
        const rest = new Set(untracked(over));
        rest.delete(sessionId);
        over.set(rest);
      }
      throw error;
    });
  };
  /** Running sessions the host could not attach to this UI's view
   * (`apps.attach` failed): they still run, and show so until the user
   * tries again or closes them. */
  const unattached = signal<ReadonlySet<string>>(new Set());
  /** Apps whose close is out: it may fail and give the App its session
   * back, so the list keeps them meanwhile (`held`). */
  const closing = signal<ReadonlySet<string>>(new Set());
  /** The sessions those closes would end, by App: where an App is counts
   * while its close is out too, which may fail. */
  const parked = new Map<string, Extract<AppSession, { kind: 'running' }>>();
  /** `sessionId` is at `route`, in the App that has it. */
  const moved = (sessionId: string, route: string, appId?: string) => {
    const holder = holderOf(untracked(sessions), sessionId);
    if (holder !== null && (appId === undefined || holder === appId))
      sessions.set(movedTo(untracked(sessions), sessionId, route));
    for (const [id, session] of parked)
      if (
        session.sessionId === sessionId &&
        (appId === undefined ? holder === null : id === appId)
      )
        parked.set(id, { ...session, route });
  };
  /** The Apps the list keeps showing even when they were archived or left
   * the list: those whose session runs or opens, or whose close is out. */
  const held = (): ReadonlySet<string> =>
    new Set([...heldApps(sessions()), ...closing()]);
  /** What each session was loaded from, by its id. */
  const builds = signal<Readonly<Record<string, AppBuild & { appId: string }>>>(
    {},
  );
  const loadedFrom = (sessionId: string, app: AppSummary | undefined) => {
    const known = untracked(builds);
    // A session that ran already runs what it was loaded from.
    if (!app || known[sessionId]?.appId === app.id) return;
    const { id: appId, version, dataSchema } = app;
    builds.set({ ...known, [sessionId]: { appId, version, dataSchema } });
  };
  /** Apps whose Show again is out (one at a time per App), with the
   * session it shows and what happened to the request since
   * (`shownAgain`). `next` is the route asked for last that nothing was
   * done about yet (`''` its home; `null` when none was), `going` the one the
   * App is read for, `from` the one it was at, until the host or the App says
   * that it left. `byUser`: the user closed the App meanwhile. */
  type Showing = {
    sessionId: string;
    since: ShowAgainSince;
    next: string | null;
    going: string | null;
    from: string | null;
    byUser: boolean;
  };
  const showing = new Map<string, Showing>();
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
    Object.assign(shown, { since: 'cancelled', next: null, going: null });
    shown.byUser ||= byUser;
  };
  /** Opens, Show again requests and closes still out, by App, until the
   * close each sends to clean up has settled too: opening the App again
   * waits for all of them, since a host may hand back the same session,
   * which one of those closes would end. */
  const outstanding = inFlight();
  /** An App archived since its open failed, or left without a screen, has
   * nothing to try again: what the list says of it shows instead. */
  const forgetFailures = () =>
    sessions.set(
      withoutFailed(
        untracked(sessions),
        untracked(apps).flatMap((app) => (canOpen(app) ? [] : [app.id])),
      ),
    );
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
        forgetFailures();
        loadFailed.set(null);
        reads.set(untracked(reads) + 1);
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
    | { send: AppsOpenRequest; from: AppSummary }
    | Extract<AppsOpenResponse, { error: unknown }>
  > => {
    const listed = openRequest(app, route);
    if (listed) return { send: listed, from: app };
    const detail = await ctx.instance.app(app.id);
    const send = openRequest(detail, route);
    return send
      ? { send, from: detail }
      : {
          error: {
            code: !detail.live
              ? 'not_deployed'
              : detail.hasPage
                ? 'instance_outdated'
                : 'no_frontend',
            message: '',
          },
        };
  };

  /** The App whose session `sessionId` was: it has none now, because of
   * `reason`. */
  const end = (sessionId: string, reason: AppsClosedReason) => {
    const next = hostEnded(untracked(sessions), unmatched, sessionId, reason);
    markOver(sessionId);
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
      closes.push(closeSession(host, sessionId, byUser).catch(() => undefined));
    });
    const all = () => Promise.all(closes);
    outstanding.track(appId, run.then(all, all));
    void outstanding.after(appId).then(forgetIfIdle);
    return run;
  };

  void refresh();
  const timer = setInterval(() => void refresh(), REFRESH_MS);
  // Before any open: a session may end as soon as it starts.
  const unlisten = [
    hostApps?.onClosed((event) => end(event.sessionId, event.reason)),
    hostApps?.onRoute?.(({ sessionId, route }) => {
      for (const shown of showing.values())
        if (shown.sessionId === sessionId) shown.from = null;
      moved(sessionId, route);
    }),
  ];

  /** Opening a running App again brings it to the front, where the
   * host shows it on its own. Nothing is asked, and an answer changes
   * nothing but is closed, once the App no longer runs that session
   * (closed, ended) or the screen went; `null` then, also when signing
   * out cut the request off. A host that says where its Apps are
   * (`onRoute`) also takes it to `route` (`''` its home; `null` leaves it
   * where it is): the one asked for last, also when it is asked for while an
   * earlier request is out. */
  async function showAgain(
    app: AppSummary,
    route: string | null = null,
  ): Promise<AppsOpenResponse | null> {
    const current = sessionOf(untracked(sessions), app.id);
    if (!hostApps || current?.kind !== 'running') return null;
    const out = showing.get(app.id);
    if (out) {
      if (route !== null) out.next = route;
      return null;
    }
    const { sessionId } = current;
    const still = () =>
      !disposed && runningUnder(untracked(sessions), app.id, sessionId);
    const shown: Showing = {
      sessionId,
      since: null,
      next: route,
      going: null,
      from: null,
      byUser: false,
    };
    showing.set(app.id, shown);
    const cancelled = () => shown.since === 'cancelled';
    /** The host did not take the App there. */
    const stayed = () => {
      if (shown.from !== null) moved(sessionId, shown.from, app.id);
    };
    // As an open: the App's earlier opens and closes, and the closes they
    // sent, settle first, since the host may answer with a session one of
    // those closes would end.
    const earlier = outstanding.after(app.id);
    const shows = track(hostApps, app.id, async (cleanup) => {
      try {
        await earlier;
        if (cancelled() || !still()) return null;
        let to: string | null;
        let request;
        do {
          to = shown.next;
          Object.assign(shown, { next: null, going: to });
          request = await requestFor(app, to ?? '');
          if (cancelled() || !still()) return null;
        } while (shown.next !== null);
        shown.going = null;
        if ('error' in request) return request;
        // Ahead of the host's word: what shows is on its way there.
        const now = sessionOf(untracked(sessions), app.id);
        if (to !== null && now?.kind === 'running') {
          shown.from = now.route;
          sessions.set(movedTo(untracked(sessions), sessionId, to));
        }
        const answer = await hostApps.open(
          to === '' ? { ...request.send, home: true } : request.send,
        );
        // Another session than the one that ran is of what was read now.
        if (!('error' in answer) && answer.sessionId !== sessionId)
          loadedFrom(answer.sessionId, request.from);
        if (disposed) {
          if (!('error' in answer)) cleanup(answer.sessionId, shown.byUser);
          return null;
        }
        if ('error' in answer) stayed();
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
        // Another session in its place opened at `to` as well; a stale
        // answer's is not this App's to move.
        sessions.set(
          'error' in answer ||
            answer.sessionId === sessionId ||
            next.state === untracked(sessions)
            ? next.state
            : movedTo(next.state, answer.sessionId, to ?? ''),
        );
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
        stayed();
        // Signed out, the screen went, or the user closed the App: nothing
        // failed for the user.
        if (disposed || isCancelled(error) || cancelled()) return null;
        throw error;
      } finally {
        showing.delete(app.id);
        forgetIfIdle();
      }
    });
    /** Asked for another route meanwhile, which counts now. */
    const next = () => (disposed ? null : shown.next);
    try {
      const answer = await shows;
      if (next() === null) return answer;
    } catch (error) {
      if (next() === null) throw error;
    }
    return showAgain(app, next());
  }

  /** What is live of the App that its session does not run (`updateOf`). */
  const update = (appId: string): ReturnType<typeof updateOf> => {
    const session = sessionOf(sessions(), appId);
    if (session?.kind !== 'running') return null;
    const build = builds()[session.sessionId];
    return build?.appId === appId
      ? updateOf(
          build,
          apps().find((app) => app.id === appId),
        )
      : null;
  };

  return {
    hostApps,
    update,
    apps,
    departed,
    loading,
    loadFailed,
    reads,
    sessions,
    ended,
    unattached,
    icons,
    held,
    refresh,

    /** The host says which Apps have a server: one it started by itself
     * runs here too, once nothing else of the App does and no close of it is
     * out, which may give the App its session back. For an effect, which
     * follows the sessions as well. */
    adopt(servers: readonly HostServer[]) {
      const now = sessions();
      let next = now;
      for (const { appId, sessionId } of servers)
        if (appId !== null && !closing().has(appId)) {
          next = adopted(next, over(), appId, sessionId);
          // The host loaded what was live then, which the list has.
          if (holderOf(next, sessionId) === appId)
            loadedFrom(
              sessionId,
              apps().find((app) => app.id === appId),
            );
        }
      if (next !== now) sessions.set(next);
    },

    /** Asks the host to run the App at `route` (`''` its home), unless it
     * runs or is opening. `latest` reads again what to open, once the App
     * shows as opening. */
    open(app: AppSummary, route = '', latest = async () => ({ app, route })) {
      if (!hostApps || !canOpen(app)) return;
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
                : hostApps.open(request.send).then((answer) => {
                    if (!('error' in answer))
                      loadedFrom(answer.sessionId, request.from);
                    return answer;
                  }),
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
            forgetFailures();
          }),
      );
    },

    showAgain,

    /** Whether the App is, or is on its way, somewhere else than `route`: no
     * route is wherever it is, unless its `home` is meant. */
    elsewhere(appId: string, route: string, home = false): boolean {
      const shown = showing.get(appId);
      const to = shown?.next ?? shown?.going ?? null;
      return to !== null && (route || home)
        ? addressRoute(to) !== addressRoute(route)
        : elsewhere(untracked(sessions), appId, route, home);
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
      // First: `adopt` may run as soon as the session is gone, while the
      // host still names it among those with a server.
      if (hostApps && next.close)
        closing.set(new Set([...untracked(closing), app.id]));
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
      if (before?.kind === 'running') parked.set(app.id, before);
      const done = track(hostApps, app.id, () =>
        closeSession(hostApps, sessionId, byUser),
      );
      if (!byUser) restarting.set(app.id, { sessionId, closed: done });
      // Out of `closing` only once a failed close gave the session back, so
      // the row never leaves in between.
      const closed = () => {
        parked.delete(app.id);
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
        const was = parked.get(app.id);
        if (
          !disposed &&
          was &&
          (now === null || now.kind === 'opening') &&
          holderOf(untracked(sessions), sessionId) === null &&
          !unmatched.has(sessionId)
        )
          sessions.set({ ...untracked(sessions), [app.id]: was });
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
      for (const stop of unlisten) stop?.();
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
