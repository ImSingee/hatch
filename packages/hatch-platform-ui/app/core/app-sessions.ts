/**
 * The App sessions this UI asked its host to run (`hatch.host.apps.*`), by
 * App: opening, running (with the host's session id) or failed. Pure
 * (`closeSession` aside), so the rules below are unit-tested: an answer to
 * an open the user has since closed (or opened again) never brings the
 * session back, and the session it started is handed back to be closed; a
 * session the host ended leaves, even when the host said so before the
 * answer that named it.
 */
import type {
  AppsClosedReason,
  AppsOpenErrorCode,
  AppsOpenResponse,
} from '../host/contract';

export type AppSession =
  | { kind: 'opening'; attempt: number }
  | {
      kind: 'running';
      sessionId: string;
      presentation: 'embedded' | 'external';
    }
  | { kind: 'failed'; code: AppsOpenErrorCode; message: string };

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

/** The App is opening, under `attempt` (unique per open). */
export function opening(
  state: AppSessions,
  appId: string,
  attempt: number,
): AppSessions {
  return { ...state, [appId]: { kind: 'opening', attempt } };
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
 * `orphan`, for the caller to close.
 */
export function opened(
  state: AppSessions,
  appId: string,
  attempt: number,
  answer: AppsOpenResponse,
): { state: AppSessions; orphan: string | null } {
  const stale = !openingUnder(state, appId, attempt);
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
            },
          },
          orphan: null,
        };
  if (stale) return { state, orphan: answer.sessionId };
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
    },
  };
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

/**
 * The host answered an open that brings the running `sessionId` to the
 * front (Show again). A session in the answer is the App's now; when it is
 * not `sessionId`, the host started another, and the old one is returned
 * in `close`. When the App no longer runs `sessionId` (closed, ended or
 * replaced meanwhile), the answer is stale and its session is returned in
 * `close` unless an App holds it, as `opened` returns an orphan. An error changes nothing: the App runs as
 * it did.
 */
export function shownAgain(
  state: AppSessions,
  appId: string,
  sessionId: string,
  answer: AppsOpenResponse,
): { state: AppSessions; close: string | null } {
  if ('error' in answer) return { state, close: null };
  if (!runningUnder(state, appId, sessionId))
    // An App may hold the answer's session by now (an earlier answer gave
    // it): only a session nothing holds is closed.
    return {
      state,
      close: Object.keys(state).some((id) =>
        runningUnder(state, id, answer.sessionId),
      )
        ? null
        : answer.sessionId,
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

/** Sessions the host ended while no App held them, by id. */
export type UnmatchedEnds = ReadonlyMap<string, AppsClosedReason>;

export const NO_UNMATCHED_ENDS: UnmatchedEnds = new Map();

/**
 * The host ended `sessionId` (`apps.closed`, or `apps.attach` found it
 * gone): the App that ran it has no session now, and is returned to say
 * why. A session no App holds is remembered: the answer that names it may
 * still be on its way (the App ended as it started), or a close that failed
 * ended it after all. The caller forgets them all once no open, Show again
 * or close is out (`NO_UNMATCHED_ENDS`), so none an answer needs is lost.
 */
export function hostEnded(
  state: AppSessions,
  unmatched: UnmatchedEnds,
  sessionId: string,
  reason: AppsClosedReason,
): { state: AppSessions; unmatched: UnmatchedEnds; appId: string | null } {
  const appId =
    Object.keys(state).find((id) => runningUnder(state, id, sessionId)) ?? null;
  if (appId !== null) return { state: without(state, appId), unmatched, appId };
  const next = new Map(unmatched);
  next.set(sessionId, reason);
  return { state, unmatched: next, appId: null };
}

/** An answer gave the App a session the host had already ended (as
 * `hostEnded` remembered): the App has none, and `reason` says why. */
export function settled(
  state: AppSessions,
  unmatched: UnmatchedEnds,
  appId: string,
): {
  state: AppSessions;
  unmatched: UnmatchedEnds;
  reason: AppsClosedReason | null;
} {
  const session = sessionOf(state, appId);
  const reason =
    session?.kind === 'running' ? unmatched.get(session.sessionId) : undefined;
  if (session?.kind !== 'running' || reason === undefined)
    return { state, unmatched, reason: null };
  const next = new Map(unmatched);
  next.delete(session.sessionId);
  return { state: without(state, appId), unmatched: next, reason };
}

/** Whether an open is still out: its answer may name a session the host
 * already ended. */
export function opensOut(state: AppSessions): boolean {
  return Object.values(state).some((session) => session.kind === 'opening');
}

/** The sessions that run: what the UI closes when it goes away. */
export function runningSessions(state: AppSessions): string[] {
  return Object.values(state).flatMap((session) =>
    session.kind === 'running' ? [session.sessionId] : [],
  );
}

/** Asks the host to close the session, and passes on how that ended. When
 * the close fails after the screen went (`gone()`), the screen's cleanup
 * no longer saw the session, so it is closed once more. */
export async function closeSession(
  close: (sessionId: string) => Promise<unknown>,
  sessionId: string,
  gone: () => boolean,
): Promise<void> {
  try {
    await close(sessionId);
  } catch (error) {
    if (gone()) void close(sessionId).catch(() => undefined);
    throw error;
  }
}
