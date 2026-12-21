/**
 * One sign-in page's state: the host's device login to one instance
 * (contract 1.5, `signIn.begin`, `signIn.cancel`, `signIn.ended`), from
 * the start to the code the user approves in the browser, to how it ended.
 */
import { signal } from '@hatch/ui';
import type { HostInstances } from '../host/api';
import { expiryDelay } from '../core/instances';
import type { SignInAttempt } from '../host/contract';

/** Why the last sign-in or check did not get the user in. */
export type Note =
  | 'cancelled'
  | 'denied'
  | 'expired'
  | 'too_new'
  | 'too_old'
  | 'failed'
  | 'unreachable'
  | 'refused'
  | 'other_origin';

/** The `signIn.begin` errors the page names; any other is `failed`. */
const BEGIN_NOTES: readonly Note[] = ['unreachable', 'refused', 'other_origin'];

export type Phase =
  | { kind: 'idle'; note: Note | null }
  | { kind: 'starting' }
  | { kind: 'waiting'; attempt: SignInAttempt }
  | { kind: 'signedIn' };

export type SignInState = {
  phase: () => Phase;
  /** The attempt the page waits for, if any. */
  waiting: () => SignInAttempt | null;
  /** Starts a sign-in: the attempt (whose page to open), or `null` when it
   * did not start, or `'gone'` when the instance is no longer saved. */
  begin: () => Promise<SignInAttempt | 'gone' | null>;
  /** Gives the sign-in up, and tells the host. */
  cancel: () => void;
  /** The page is gone: a sign-in under way is given up. */
  dispose: () => void;
};

export function createSignIn(
  instances: HostInstances,
  origin: string,
): SignInState {
  const phase = signal<Phase>({ kind: 'idle', note: null });
  let alive = true;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const waiting = () => {
    const now = phase();
    return now.kind === 'waiting' ? now.attempt : null;
  };
  const end = (note: Note | null) => {
    clearTimeout(timer);
    phase.set({ kind: 'idle', note });
  };

  const unlisten = instances.onSignInEnded((event) => {
    // A late word on an attempt this page gave up on changes nothing.
    if (!alive || waiting()?.attemptId !== event.attemptId) return;
    if (event.outcome === 'signed_in') {
      clearTimeout(timer);
      phase.set({ kind: 'signedIn' });
    } else end(event.outcome);
  });

  return {
    phase,
    waiting,
    async begin() {
      if (phase().kind !== 'idle') return null;
      phase.set({ kind: 'starting' });
      try {
        const answer = await instances.beginSignIn(origin);
        if (!alive) {
          if (!('error' in answer)) instances.cancelSignIn(answer.attemptId);
          return null;
        }
        if ('error' in answer) {
          const code = answer.error.code;
          if (code === 'not_found') {
            end(null);
            return 'gone';
          }
          end(BEGIN_NOTES.find((note) => note === code) ?? 'failed');
          return null;
        }
        phase.set({ kind: 'waiting', attempt: answer });
        // The host ends it at `expiresAt`; should it not say so, the page
        // stops waiting a little after. A device login lasts at most 30
        // minutes, whatever the host says.
        timer = setTimeout(
          () => {
            if (waiting()?.attemptId !== answer.attemptId) return;
            instances.cancelSignIn(answer.attemptId);
            end('expired');
          },
          expiryDelay(answer.expiresAt, Date.now()),
        );
        return answer;
      } catch (error) {
        if (alive) end('failed');
        console.warn(
          `platform-ui: the sign-in did not start: ${String(error)}`,
        );
        return null;
      }
    },
    cancel() {
      const attempt = waiting();
      if (!attempt) return;
      instances.cancelSignIn(attempt.attemptId);
      end('cancelled');
    },
    dispose() {
      alive = false;
      unlisten();
      clearTimeout(timer);
      const attempt = waiting();
      if (attempt) instances.cancelSignIn(attempt.attemptId);
    },
  };
}
