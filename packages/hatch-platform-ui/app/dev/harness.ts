/**
 * The dev harness's host-side state: the saved instances and their
 * sessions, and which engine runs. A native host stops an engine and starts
 * another to switch instance, to show the picker or after a sign-in
 * (`docs/platform-ui-host.md`, "One instance per engine"); the harness
 * plays that by building the UI again (`dev.tsx` keys `Root` by
 * `generation`), with a new mock host for the new engine.
 *
 * It keeps the instances, and the session tokens a host would keep in the
 * Keychain, in the harness's NSH storage: a dev tool on the developer's
 * own machine, like `instance.gen.ts`. Only `dev.tsx` imports it.
 */
import { Storage, signal } from 'nsh';
import type { HostInstances } from '../host/api';
import {
  HOST_CONTRACT_MAJOR,
  instanceOrigin,
  readSession,
  signInPage,
  signInPageElsewhere,
} from '../host/contract';
import type {
  HostSession,
  HostUser,
  SavedInstance,
  SignInEndedEvent,
  SignInOutcome,
} from '../host/contract';
import {
  platformUiMajor,
  pollDeviceToken,
  probeInstance,
  requestDeviceCode,
  revokeSession,
  sessionUser,
} from './instance-host';

/** What an engine was started for. */
export type DevEngine = { kind: 'picker' } | { kind: 'signed'; origin: string };

/** The harness signs in as an app does: with a token. */
type DevSession = NonNullable<HostSession> & { token: string };

/** A saved instance, with the session a host keeps for it. */
type Entry = {
  origin: string;
  token: string | null;
  user: HostUser | null;
  expired: boolean;
};

type Saved = { instances: Entry[]; current: string | null };

const STORAGE_KEY = 'dev-host.instances.v1';

/** How long a sign-out or a removal waits for the instance to revoke the
 * session: less than the UI waits for the answer (30 seconds). */
export const REVOKE_DEADLINE_MS = 20_000;

export type Harness = {
  /** Settles once the saved instances are read. */
  loaded: Promise<void>;
  /** Grows by one each time the harness starts another engine. */
  generation: () => number;
  /** The engine running now. */
  engine: () => DevEngine;
  /** The session of a signed-in engine's instance. */
  session: (origin: string) => DevSession | null;
  /** Called before the harness stops this engine: it ends the engine's
   * App sessions. */
  onStop: (stop: (() => void) | null) => void;
  /** Stops this engine and starts another one, after the current call
   * answered. */
  start: (next: DevEngine) => void;
  /** The instance refused this session: forget it and show the picker. */
  expire: (origin: string, token: string) => void;
  /** Forgets the session (after a sign-out). */
  forget: (origin: string) => void;
  /** The picker's calls. */
  instances: HostInstances;
};

function read(value: unknown): Saved {
  const empty: Saved = { instances: [], current: null };
  if (typeof value !== 'object' || value === null) return empty;
  const raw = value as { instances?: unknown; current?: unknown };
  if (!Array.isArray(raw.instances)) return empty;
  const instances: Entry[] = [];
  for (const item of raw.instances) {
    const entry = item as Partial<Entry>;
    const origin = instanceOrigin(entry.origin);
    if (!origin || instances.some((known) => known.origin === origin)) continue;
    instances.push({
      origin,
      token: typeof entry.token === 'string' ? entry.token : null,
      user: entry.user ?? null,
      expired: entry.expired === true,
    });
  }
  const current = instanceOrigin(raw.current);
  return {
    instances,
    current:
      current && instances.some((entry) => entry.origin === current)
        ? current
        : null,
  };
}

/** The harness: it loads what it saved, or `seed` (what
 * `pnpm platform-ui:sign-in` wrote, `dev/instance.gen.ts`) when it saved
 * nothing yet, then starts the first engine. */
export function createHarness(seed: unknown = null): Harness {
  let saved: Saved = { instances: [], current: null };
  const persist = () => {
    Storage.setItem(STORAGE_KEY, JSON.stringify(saved)).catch(
      (error: unknown) =>
        console.warn(`platform-ui dev: instances not saved: ${String(error)}`),
    );
  };
  const find = (origin: string) =>
    saved.instances.find((entry) => entry.origin === origin) ?? null;
  const shown = (entry: Entry): SavedInstance => ({
    origin: entry.origin,
    user: entry.token ? entry.user : null,
    expired: entry.expired,
  });
  /** Moves an instance to the top of the list, as the last one used. */
  const use = (origin: string) => {
    const entry = find(origin);
    if (!entry) return;
    saved.instances = [
      entry,
      ...saved.instances.filter((other) => other !== entry),
    ];
    saved.current = origin;
  };

  let engine: DevEngine = { kind: 'picker' };
  const loaded = (async () => {
    // The seed counts only until the harness saved anything itself: once
    // the user removed its last instance, the seed's (revoked) session must
    // not come back.
    let savedBefore = false;
    try {
      const text = await Storage.getItem(STORAGE_KEY);
      savedBefore = text !== null;
      if (text) saved = read(JSON.parse(text));
    } catch (error) {
      console.warn(
        `platform-ui dev: saved instances unreadable: ${String(error)}`,
      );
    }
    const session = seed ? readSession(seed) : null;
    if (!savedBefore && session?.token)
      saved = {
        instances: [
          {
            origin: session.origin,
            token: session.token,
            user: session.user,
            expired: false,
          },
        ],
        current: session.origin,
      };
    const first = saved.current ? find(saved.current) : null;
    if (first?.token && !first.expired)
      engine = { kind: 'signed', origin: first.origin };
  })();
  const generation = signal(0);
  let stopping: (() => void) | null = null;

  const start = (next: DevEngine) => {
    // After the call that asked answered, as a host stops the engine
    // once it has told the UI.
    setTimeout(() => {
      const stop = stopping;
      stopping = null;
      stop?.();
      engine = next;
      console.info(
        `platform-ui dev: engine ${generation() + 1} starts ${
          next.kind === 'picker' ? 'the instance picker' : next.origin
        }`,
      );
      generation.set(generation() + 1);
    }, 0);
  };

  /** The sign-in under way, if any: one at a time. */
  let attempt: { id: string; origin: string; abort: AbortController } | null =
    null;
  let attempts = 0;
  const signInListeners = new Set<(event: SignInEndedEvent) => void>();
  const ended = (id: string, outcome: SignInOutcome) => {
    if (attempt?.id === id) attempt = null;
    for (const listener of signInListeners)
      listener({ attemptId: id, outcome });
  };

  /** Polls until the user approves, declines or the request expires, then
   * checks the session and the instance's host contract before it saves
   * the session. */
  async function follow(
    id: string,
    origin: string,
    code: { deviceCode: string; interval: number },
    expiresAt: number,
    abort: AbortSignal,
  ): Promise<void> {
    let interval = code.interval * 1000;
    const wait = (ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        abort.addEventListener('abort', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    while (Date.now() < expiresAt) {
      await wait(Math.min(interval, Math.max(0, expiresAt - Date.now())));
      if (abort.aborted) return;
      if (Date.now() >= expiresAt) break;
      // A poll under way runs to its answer: a session the instance issued
      // as the user cancelled is revoked, never left behind.
      const poll = await pollDeviceToken(origin, code.deviceCode);
      if (abort.aborted) {
        if (poll.kind === 'approved') void revokeSession(origin, poll.token);
        return;
      }
      switch (poll.kind) {
        case 'pending':
        case 'unavailable':
          continue;
        case 'slow_down':
          interval += 5000;
          continue;
        case 'denied':
        case 'expired':
        case 'failed':
          ended(id, poll.kind);
          return;
        case 'approved': {
          const token = poll.token;
          let user: HostUser | null = null;
          try {
            user = await sessionUser(origin, token);
          } catch {
            user = null;
          }
          if (abort.aborted) {
            void revokeSession(origin, token);
            return;
          }
          if (!user) {
            void revokeSession(origin, token);
            ended(id, 'failed');
            return;
          }
          // An instance whose platform UI needs another host contract:
          // the session goes, before anything uses it.
          const major = await platformUiMajor(origin, token);
          // Cancelled meanwhile: nothing more is said about this attempt.
          if (abort.aborted) {
            void revokeSession(origin, token);
            return;
          }
          if (major !== null && major !== HOST_CONTRACT_MAJOR) {
            void revokeSession(origin, token);
            ended(id, major > HOST_CONTRACT_MAJOR ? 'too_new' : 'too_old');
            return;
          }
          const entry = find(origin);
          if (!entry) {
            void revokeSession(origin, token);
            ended(id, 'failed');
            return;
          }
          // A session the instance still had for this device is replaced.
          const previous = entry.token;
          if (previous && previous !== token)
            void revokeSession(origin, previous);
          entry.token = token;
          entry.user = user;
          entry.expired = false;
          use(origin);
          persist();
          ended(id, 'signed_in');
          start({ kind: 'signed', origin });
          return;
        }
      }
    }
    ended(id, 'expired');
  }

  const instances: HostInstances = {
    async list() {
      return {
        instances: saved.instances.map(shown),
        current: saved.current,
      };
    },
    async add(origin) {
      const checked = instanceOrigin(origin);
      if (!checked)
        return {
          error: { code: 'invalid_origin', message: 'Not an instance origin.' },
        };
      const known = find(checked);
      if (known) return { instance: shown(known) };
      const probe = await probeInstance(checked);
      if (probe !== 'ok')
        return {
          error: {
            code: probe,
            message:
              probe === 'unreachable'
                ? 'No answer from the instance.'
                : 'Not a Hatch instance.',
          },
        };
      const entry: Entry = {
        origin: checked,
        token: null,
        user: null,
        expired: false,
      };
      saved.instances = [entry, ...saved.instances];
      persist();
      return { instance: shown(entry) };
    },
    async remove(origin) {
      const entry = find(origin);
      if (!entry) return false;
      if (attempt?.origin === origin) instances.cancelSignIn(attempt.id);
      // Signs out there first, as `session.signOut` does.
      if (entry.token)
        await revokeSession(origin, entry.token, REVOKE_DEADLINE_MS);
      // A native host also drops the instance's cached package and the
      // platform UI's storage for it; the harness has neither (it runs the
      // source, in one engine's storage).
      saved.instances = saved.instances.filter((other) => other !== entry);
      if (saved.current === origin) saved.current = null;
      persist();
      return true;
    },
    async select(origin) {
      const entry = find(origin);
      if (!entry)
        return { error: { code: 'not_found', message: 'Not saved.' } };
      if (!entry.token || entry.expired)
        return { error: { code: 'signed_out', message: 'Sign in first.' } };
      use(origin);
      persist();
      start({ kind: 'signed', origin });
      return { selected: true };
    },
    async beginSignIn(origin) {
      if (!find(origin))
        return { error: { code: 'not_found', message: 'Not saved.' } };
      if (attempt) instances.cancelSignIn(attempt.id);
      // Recorded before the instance answers, so that a removal or a newer
      // sign-in can give it up meanwhile.
      const id = `dev-sign-in-${++attempts}`;
      const abort = new AbortController();
      attempt = { id, origin, abort };
      const code = await requestDeviceCode(origin);
      if (abort.signal.aborted)
        return {
          error: { code: 'cancelled', message: 'The sign-in was given up.' },
        };
      // The approval page must be this instance's own, as the apps check.
      const page =
        typeof code === 'string'
          ? null
          : signInPage(origin, code.verificationUrl, code.userCode);
      if (typeof code === 'string' || !page) {
        if (attempt?.id === id) attempt = null;
        if (code === 'unreachable')
          return {
            error: { code, message: 'No answer from the instance.' },
          };
        if (
          typeof code !== 'string' &&
          signInPageElsewhere(origin, code.verificationUrl)
        )
          return {
            error: {
              code: 'other_origin',
              message: 'The instance knows itself by another address.',
            },
          };
        return {
          error: {
            code: 'refused',
            message: 'The instance did not start a sign-in.',
          },
        };
      }
      const expiresAt = Date.now() + code.expiresIn * 1000;
      void follow(id, origin, code, expiresAt, abort.signal);
      return {
        attemptId: id,
        userCode: code.userCode,
        verificationUrl: page,
        expiresAt,
      };
    },
    cancelSignIn(attemptId) {
      if (attempt?.id !== attemptId) return;
      attempt.abort.abort();
      attempt = null;
    },
    onSignInEnded(listener) {
      signInListeners.add(listener);
      return () => {
        signInListeners.delete(listener);
      };
    },
  };
  return {
    loaded,
    generation,
    engine: () => engine,
    session(origin) {
      const entry = find(origin);
      return entry?.token && !entry.expired && entry.user
        ? { origin, token: entry.token, user: entry.user }
        : null;
    },
    onStop(stop) {
      stopping = stop;
    },
    start,
    expire(origin, token) {
      const entry = find(origin);
      if (!entry || entry.token !== token) return;
      entry.token = null;
      entry.expired = true;
      persist();
      start({ kind: 'picker' });
    },
    forget(origin) {
      const entry = find(origin);
      if (!entry) return;
      entry.token = null;
      entry.user = null;
      entry.expired = false;
      persist();
    },
    instances,
  };
}
