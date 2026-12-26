/**
 * The signed-in user. The browser holds the session as a cookie that scripts
 * cannot read, so the UI gets no token (`token: null`) and sends its requests
 * to its own origin without one.
 *
 * Only the instance ends a session: a refused request, coming back to the
 * tab and a sign-in or sign-out in another one, with either web UI, all make
 * the host ask who is signed in
 * (`GetStatus`), and the page leaves only on a clear answer. The question is
 * always about the cookie the browser has now, so a refusal of an earlier
 * session, replaced in another tab, ends nothing by itself.
 */
import { readAccountUser } from '../../../packages/hatch-platform-ui/app/core/account';
import type {
  HostUser,
  SessionSignOutResponse,
} from '../../../packages/hatch-platform-ui/app/host/contract';

export type WebSession = { origin: string; token: null; user: HostUser };

/** Coming back to the tab asks at most this often. */
const FOREGROUND_CHECK_MS = 30_000;
/** The UI stops waiting for a sign-out after 30 seconds. */
const SIGN_OUT_MS = 20_000;
const STATUS = '/api/rpc/hatch.platform.v1.AuthService/GetStatus';
/** Where Better Auth, which the React UI signs in and out with, tells the
 * other tabs: they hear of a change to this entry. */
const ANNOUNCEMENT = 'better-auth.message';

function announceSignOut(): void {
  try {
    localStorage.setItem(
      ANNOUNCEMENT,
      JSON.stringify({
        event: 'session',
        data: { trigger: 'signout' },
        // Another value each time, or nobody hears of it.
        clientId: crypto.randomUUID(),
        timestamp: Math.floor(Date.now() / 1000),
      }),
    );
  } catch {
    // The other tabs ask when the user comes back to them.
  }
}

export type Sessions = {
  /** The session; leaves for the sign-in page without one. */
  get(): Promise<WebSession | null>;
  /** Asks the instance whether the session lives. */
  check(): void;
  signOut(): Promise<SessionSignOutResponse>;
  /** Stops listening to the browser. */
  dispose(): void;
};

/** Who is signed in now; `null` only when the instance itself says nobody
 * is. Throws for every other answer: a proxy's refusal, a failure. */
async function readUser(): Promise<HostUser | null> {
  const response = await fetch(STATUS, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'connect-protocol-version': '1',
    },
    body: '{}',
    cache: 'no-store',
  });
  const answer: unknown = await response.json().catch(() => null);
  if (response.ok) return readAccountUser(answer);
  if (
    response.status === 401 &&
    (answer as { code?: unknown } | null)?.code === 'unauthenticated'
  )
    return null;
  throw new Error(`The session did not arrive (HTTP ${response.status}).`);
}

export function createSessions(options: {
  /** Before the page leaves, or shows another user. */
  onEnded: () => void;
  /** Replaces the page; `null`: loads it again. */
  leave: (address: string | null) => void;
}): Sessions {
  let user: HostUser | null = null;
  let leaving = false;
  let checkedAt = 0;
  let checking: Promise<void> | null = null;
  /** Sign-ins and sign-outs other tabs announced. */
  let announced = 0;

  const leave = (address: string | null) => {
    if (leaving) return;
    leaving = true;
    options.onEnded();
    options.leave(address);
  };
  const signIn = () => {
    const { pathname, search, hash } = location;
    leave(
      `/login?redirect=${encodeURIComponent(`${pathname}${search}${hash}`)}`,
    );
  };
  /** Who is signed in now: an answer from before another tab's sign-in or
   * sign-out, a failure as well, is asked for again. */
  const currentUser = async (): Promise<HostUser | null> => {
    const before = announced;
    try {
      const now = await readUser();
      if (before === announced) return now;
    } catch (error) {
      if (before === announced) throw error;
    }
    return currentUser();
  };
  const ask = async () => {
    checkedAt = Date.now();
    const now = await currentUser();
    if (leaving) return null;
    if (!now) signIn();
    // Somebody else signed in, in another tab: nothing on screen is theirs.
    else if (user && user.id !== now.id) leave(null);
    else user = now;
    return leaving ? null : now;
  };
  const check = () => {
    checking ??= ask()
      // No answer says nothing about the session.
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        checking = null;
      });
  };
  const onVisible = () => {
    if (
      document.visibilityState === 'visible' &&
      Date.now() - checkedAt >= FOREGROUND_CHECK_MS
    )
      check();
  };
  /** Back from the browser's page cache, where the page stood still. */
  const onShow = (event: PageTransitionEvent) => {
    if (event.persisted) check();
  };
  const onAnnounced = ({ key }: StorageEvent) => {
    if (key !== ANNOUNCEMENT) return;
    announced += 1;
    check();
  };
  window.addEventListener('storage', onAnnounced);
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('pageshow', onShow);

  return {
    async get() {
      const now = await ask();
      return now && { origin: location.origin, token: null, user: now };
    },
    check,
    async signOut() {
      const response = await fetch('/api/auth/sign-out', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(SIGN_OUT_MS),
      }).catch(() => null);
      // The cookie is the instance's to clear: without its answer the
      // browser is still signed in.
      if (!response?.ok) return { signedOut: false };
      announceSignOut();
      leave('/login');
      return { signedOut: true };
    },
    dispose() {
      window.removeEventListener('storage', onAnnounced);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onShow);
    },
  };
}
