/**
 * The App sessions this UI asked its host to run (`hatch.host.apps.*`), by
 * App: opening, running (with the host's session id) or failed. Pure, so
 * the rules below are unit-tested: an answer to an open the user has since
 * closed (or opened again) never brings the session back, and the session
 * it started is handed back to be closed; a session the host ended leaves,
 * even when the host said so before the answer that named it.
 */
import type {
  AppsClosedReason,
  AppsOpenErrorCode,
  AppsOpenResponse,
} from '../host/contract';

export type AppSession =
  | { kind: 'opening'; attempt: number; route: string }
  | {
      kind: 'running';
      sessionId: string;
      presentation: 'embedded' | 'external';
      /** Where in the App it is, `''` its home: the route it was opened at,
       * and on a host that says where its Apps go (`apps.route`) the route
       * the user went on to. */
      route: string;
    }
  | {
      kind: 'failed';
      code: AppsOpenErrorCode;
      message: string;
      /** Where it was to open. */
      route: string;
    };

/** App id → its session. */
export type AppSessions = Readonly<Record<string, AppSession>>;

export const NO_APP_SESSIONS: AppSessions = {};

function without(state: AppSessions, appId: string): AppSessions {
  if (!Object.hasOwn(state, appId)) return state;
  const next = { ...state };
  delete next[appId];
  return next;
}

export function sessionOf(
  state: AppSessions,
  appId: string,
): AppSession | null {
  return Object.hasOwn(state, appId) ? state[appId] : null;
}

/** Whether the App needs an `apps.open`: it has no session, or its last
 * open failed. */
export function needsOpen(state: AppSessions, appId: string): boolean {
  const session = sessionOf(state, appId);
  return session === null || session.kind === 'failed';
}

/** The App is opening at `route`, under `attempt` (unique per open). */
export function opening(
  state: AppSessions,
  appId: string,
  attempt: number,
  route = '',
): AppSessions {
  return { ...state, [appId]: { kind: 'opening', attempt, route } };
}

/** An App's route as an address carries it, so that equal ones compare
 * equal however the App wrote them. */
export const addressRoute = (route: string): string =>
  route === ''
    ? ''
    : new URL(`#${route}`, 'http://route.invalid').hash.slice(1);

/** Whether the App runs, or opens, at another route than `route`. No route
 * (`''`) asks for the App wherever it is, unless its `home` is meant. */
export function elsewhere(
  state: AppSessions,
  appId: string,
  route: string,
  home = false,
): boolean {
  const session = sessionOf(state, appId);
  return (
    (route !== '' || home) &&
    session !== null &&
    session.kind !== 'failed' &&
    addressRoute(session.route) !== addressRoute(route)
  );
}

/** Whether the App is still opening under `attempt`: not closed, nor
 * opened again, since. */
export function openingUnder(
  state: AppSessions,
  appId: string,
  attempt: number,
): boolean {
  const current = sessionOf(state, appId);
  return current?.kind === 'opening' && current.attempt === attempt;
}

/**
 * The host answered the open `attempt`. When the App is no longer opening
 * under that attempt (the user closed it, or the UI opened it again), the
 * answer is stale: the state stays, and a session it started is returned as
 * `orphan`, for the caller to close, unless an App holds it (`adopted`).
 */
export function opened(
  state: AppSessions,
  appId: string,
  attempt: number,
  answer: AppsOpenResponse,
): { state: AppSessions; orphan: string | null } {
  const before = sessionOf(state, appId);
  const stale = before?.kind !== 'opening' || before.attempt !== attempt;
  if ('error' in answer)
    return stale
      ? { state, orphan: null }
      : {
          state: {
            ...state,
            [appId]: {
              kind: 'failed',
              code: answer.error.code,
              message: answer.error.message,
              route: before.route,
            },
          },
          orphan: null,
        };
  if (stale)
    return {
      state,
      orphan:
        holderOf(state, answer.sessionId) === null ? answer.sessionId : null,
    };
  return { state: running(state, appId, answer), orphan: null };
}

/** The App runs `answer`'s session. A host may hand back a session another
 * App's entry holds: it is the host's to know, and only one entry keeps
 * it. */
function running(
  state: AppSessions,
  appId: string,
  answer: Exclude<AppsOpenResponse, { error: unknown }>,
): AppSessions {
  const before = sessionOf(state, appId);
  const next = Object.fromEntries(
    Object.entries(state).filter(
      ([id, session]) =>
        id === appId ||
        session.kind !== 'running' ||
        session.sessionId !== answer.sessionId,
    ),
  );
  return {
    ...next,
    [appId]: {
      kind: 'running',
      sessionId: answer.sessionId,
      presentation: answer.presentation,
      // Another session than the one that ran opened at the App's home.
      route:
        before?.kind === 'opening' ||
        (before?.kind === 'running' && before.sessionId === answer.sessionId)
          ? before.route
          : '',
    },
  };
}

/** The host started `sessionId` of the App by itself, for its server: it is
 * the App's, unless the App has a session, or this one is `over`. */
export function adopted(
  state: AppSessions,
  over: ReadonlySet<string>,
  appId: string,
  sessionId: string,
): AppSessions {
  if (
    !needsOpen(state, appId) ||
    holderOf(state, sessionId) !== null ||
    over.has(sessionId)
  )
    return state;
  return running(state, appId, { sessionId, presentation: 'embedded' });
}

/** Whether the App still runs `sessionId`: not closed, ended or opened
 * again since. */
export function runningUnder(
  state: AppSessions,
  appId: string,
  sessionId: string,
): boolean {
  const current = sessionOf(state, appId);
  return current?.kind === 'running' && current.sessionId === sessionId;
}

/** The host said that `sessionId` is at `route` in its App. */
export function movedTo(
  state: AppSessions,
  sessionId: string,
  route: string,
): AppSessions {
  const appId = holderOf(state, sessionId);
  const session = appId === null ? null : sessionOf(state, appId);
  if (appId === null || session?.kind !== 'running' || session.route === route)
    return state;
  return { ...state, [appId]: { ...session, route } };
}

/** The App that runs `sessionId`; `null` when none does. */
export function holderOf(state: AppSessions, sessionId: string): string | null {
  return (
    Object.keys(state).find((id) => runningUnder(state, id, sessionId)) ?? null
  );
}

/** What happened to a Show again request while its answer was out:
 * `replaced` when the host ended the session it shows, `cancelled` when
 * the user closed the App (even if the close failed and the App runs that
 * session again). */
export type ShowAgainSince = 'replaced' | 'cancelled' | null;

/**
 * The host answered an open that brings the running `sessionId` to the
 * front (Show again). A session in the answer is the App's now; when it is
 * not `sessionId`, the host started another, and the old one is returned
 * in `close`. When the host ended `sessionId` while the answer was out
 * (`replaced`) and the App has no session since, the answer's session is
 * the App's. Otherwise, when the user cancelled the request or the App no
 * longer runs `sessionId` (closed, opened again), the answer is stale and
 * its session is returned in `close` unless an App holds it, as `opened`
 * returns an orphan. An error changes nothing: the App runs as it did.
 */
export function shownAgain(
  state: AppSessions,
  appId: string,
  sessionId: string,
  answer: AppsOpenResponse,
  since: ShowAgainSince = null,
): { state: AppSessions; close: string | null } {
  if ('error' in answer) return { state, close: null };
  if (since === 'replaced' && sessionOf(state, appId) === null)
    return { state: running(state, appId, answer), close: null };
  if (since === 'cancelled' || !runningUnder(state, appId, sessionId))
    // An App may hold the answer's session by now (an earlier answer gave
    // it): only a session nothing holds is closed.
    return {
      state,
      close:
        holderOf(state, answer.sessionId) === null ? answer.sessionId : null,
    };
  return {
    state: running(state, appId, answer),
    close: answer.sessionId === sessionId ? null : sessionId,
  };
}

/** The open `attempt` failed before the host answered (the App could not
 * be read, a timeout, a refused call): as an answer with that error,
 * `failed` unless a code says more. */
export function openFailed(
  state: AppSessions,
  appId: string,
  attempt: number,
  message: string,
  code: AppsOpenErrorCode = 'failed',
): AppSessions {
  return opened(state, appId, attempt, { error: { code, message } }).state;
}

/** The user closed the App, or its failure was dismissed: it has no
 * session. Returns the session to close at the host, if one runs. */
export function closeApp(
  state: AppSessions,
  appId: string,
): { state: AppSessions; close: string | null } {
  const session = sessionOf(state, appId);
  return {
    state: without(state, appId),
    close: session?.kind === 'running' ? session.sessionId : null,
  };
}

/** Sessions the host ended while an answer was out, by id. */
export type UnmatchedEnds = ReadonlyMap<string, AppsClosedReason>;

export const NO_UNMATCHED_ENDS: UnmatchedEnds = new Map();

/**
 * The host ended `sessionId` (`apps.closed`, or `apps.attach` found it
 * gone): the App that ran it has no session now, and is returned to say
 * why. The end is remembered whether or not an App held the session: an
 * answer still on its way may name it (the App ended as it started, or the
 * host handed it to another App), or a close that failed ended it after
 * all. The caller forgets them all once no open, Show again or close is
 * out (`NO_UNMATCHED_ENDS`), so none an answer needs is lost.
 */
export function hostEnded(
  state: AppSessions,
  unmatched: UnmatchedEnds,
  sessionId: string,
  reason: AppsClosedReason,
): { state: AppSessions; unmatched: UnmatchedEnds; appId: string | null } {
  const appId = holderOf(state, sessionId);
  const next = new Map(unmatched);
  next.set(sessionId, reason);
  return {
    state: appId === null ? state : without(state, appId),
    unmatched: next,
    appId,
  };
}

/** An answer gave the App a session the host had already ended (as
 * `hostEnded` remembered): the App has none, and `reason` says why. The
 * end stays remembered for any other answer that names the session. */
export function settled(
  state: AppSessions,
  unmatched: UnmatchedEnds,
  appId: string,
): { state: AppSessions; reason: AppsClosedReason | null } {
  const session = sessionOf(state, appId);
  const reason =
    session?.kind === 'running' ? unmatched.get(session.sessionId) : undefined;
  if (session?.kind !== 'running' || reason === undefined)
    return { state, reason: null };
  return { state: without(state, appId), reason };
}

/** Whether an open is still out: its answer may name a session the host
 * already ended. */
export function opensOut(state: AppSessions): boolean {
  return Object.values(state).some((session) => session.kind === 'opening');
}

/** The Apps whose session runs or opens: the list keeps showing them
 * (`shownApps`). */
export function heldApps(state: AppSessions): ReadonlySet<string> {
  return new Set(
    Object.entries(state).flatMap(([appId, session]) =>
      session.kind === 'failed' ? [] : [appId],
    ),
  );
}

/** Without the failed opens of `appIds`. */
export function withoutFailed(
  state: AppSessions,
  appIds: readonly string[],
): AppSessions {
  return appIds.reduce(
    (rest, appId) =>
      sessionOf(rest, appId)?.kind === 'failed' ? without(rest, appId) : rest,
    state,
  );
}

/** The sessions that run: what the UI closes when it goes away. */
export function runningSessions(state: AppSessions): string[] {
  return Object.values(state).flatMap((session) =>
    session.kind === 'running' ? [session.sessionId] : [],
  );
}
