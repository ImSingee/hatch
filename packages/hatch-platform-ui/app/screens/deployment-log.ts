/** Follows a deployment and its log while a page shows them. */
import { cleanup, effect, lifecycle, signal, untracked } from 'nsh';
import { onScreen } from '@hatch/ui';
import { releaseRequests } from '../core/app-releases';
import type { Deployment } from '../core/app-releases';
import { UiError, isCancelled } from '../core/errors';
import type { UiErrorCode } from '../core/errors';
import type { Ctx } from './ctx';

/** Before each try to connect again; the last one from then on. */
const WAITS_MS = [500, 1000, 2000, 5000, 10_000];

/** What asking again does not change. After anything else it goes on: also a
 * proxy's own page while the instance starts again. */
const REFUSALS: ReadonlySet<UiErrorCode> = new Set([
  'forbidden',
  'invalid',
  'not_found',
  'outdated',
  'unauthenticated',
]);

export type DeploymentLog = {
  deployment: () => Deployment | null;
  text: () => string;
  /** The page saw it before it finished: what comes last comes with the
   * word that it has, and stays in view as well. */
  followed: () => boolean;
  /** Why nothing comes now. */
  failed: () => unknown;
  /** Tries again at once. */
  again: () => void;
  /** What a change answered. */
  put: (deployment: Deployment) => void;
};

/** `ready`: it became a version while the page followed it. */
export function createDeploymentLog(
  ctx: Ctx,
  appId: string,
  deploymentId: string,
  ready: (deployment: Deployment) => void,
): DeploymentLog {
  const deployment = signal<Deployment | null>(null);
  const text = signal('');
  const followed = signal(false);
  const failed = signal<unknown>(null);
  /** Counts the user's tries. */
  const asked = signal(0);
  let last = 0;
  /** It has finished, and every line of it came. */
  let whole = false;
  const seen = onScreen();
  effect(() => {
    asked();
    // Nothing is held open for a page no one sees: it goes on from `last`.
    if (!seen() || ctx.host.covered() || lifecycle() === 'background') return;
    if (whole) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    const connect = () => {
      releaseRequests(ctx.instance, appId)
        .follow(
          deploymentId,
          last,
          (now, lines) => {
            tries = 0;
            failed.set(null);
            const fresh = lines.filter(({ seq }) => seq > last);
            if (fresh.length > 0) {
              last = fresh[fresh.length - 1].seq;
              const before = untracked(text);
              const more = fresh.map((line) => line.text).join('\n');
              text.set(before === '' ? more : `${before}\n${more}`);
            }
            if (!now) return;
            if (!now.finished) followed.set(true);
            const was = untracked(deployment);
            deployment.set(now);
            if (now.state === 'ready' && was && was.state !== 'ready')
              untracked(() => ready(now));
          },
          controller.signal,
        )
        .then(
          () => {
            whole = true;
          },
          (error: unknown) => {
            if (isCancelled(error)) return;
            const refused =
              error instanceof UiError && REFUSALS.has(error.code);
            // A break is no news until it lasts.
            if (refused || tries > 1 || !untracked(deployment))
              failed.set(error);
            if (refused) return;
            timer = setTimeout(
              connect,
              WAITS_MS[Math.min(tries++, WAITS_MS.length - 1)],
            );
          },
        );
    };
    untracked(connect);
    cleanup(() => {
      clearTimeout(timer);
      controller.abort();
    });
  });
  return {
    deployment,
    text,
    followed,
    failed,
    again() {
      failed.set(null);
      asked.set(untracked(asked) + 1);
    },
    put: (now) => deployment.set(now),
  };
}
