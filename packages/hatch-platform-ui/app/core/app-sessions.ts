/**
 * The App sessions this UI asked its host to run (`hatch.host.apps.*`), by
 * App: opening, running (with the host's session id) or failed. Pure, so
 * the rules below are unit-tested: an answer to an open the user has since
 * closed (or opened again) never brings the session back, and the session
 * it started is handed back to be closed; a session the host ended leaves.
 */
import type { AppsOpenErrorCode, AppsOpenResponse } from '../host/contract';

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
  // A host may hand back a session another App's entry holds: it is the
  // host's to know, and only one entry keeps it.
  const next = Object.fromEntries(
    Object.entries(state).filter(
      ([id, session]) =>
        id === appId ||
        session.kind !== 'running' ||
        session.sessionId !== answer.sessionId,
    ),
  );
  return {
    state: {
      ...next,
      [appId]: {
        kind: 'running',
        sessionId: answer.sessionId,
        presentation: answer.presentation,
      },
    },
    orphan: null,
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

/** The host ended `sessionId` (`apps.closed`, or `apps.attach` found it
 * gone): its App has no session. */
export function sessionEnded(
  state: AppSessions,
  sessionId: string,
): AppSessions {
  const entry = Object.entries(state).find(
    ([, session]) =>
      session.kind === 'running' && session.sessionId === sessionId,
  );
  return entry ? without(state, entry[0]) : state;
}

/** The sessions that run: what the UI closes when it goes away. */
export function runningSessions(state: AppSessions): string[] {
  return Object.values(state).flatMap((session) =>
    session.kind === 'running' ? [session.sessionId] : [],
  );
}
