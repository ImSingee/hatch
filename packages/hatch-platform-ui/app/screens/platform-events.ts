/** The instance's platform events (`/api/events`), for as long as a part of
 * this UI needs them. */
import type { DeskChange } from '../core/desk';
import { REFUSED_RETRY_MS, UiError } from '../core/errors';
import type { Instance } from '../core/instance';
import type { NotificationEvent } from '../core/notifications';

/** The first wait before it connects again, and its longest. */
const RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;
/** How often a refused token is checked for the host's replacement. */
const TOKEN_POLL_MS = 2_000;

/** Waits `ms`, or less when `signal` aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

/**
 * Follows the platform events until the function it answers is called:
 * connects again after a failure, waiting longer each time, and after a
 * refused token only once the host replaced it. Each connection starts with a
 * `resync`: anything may have changed meanwhile.
 */
export function followPlatform(
  ctx: { instance: Instance; token: () => string | null },
  options: {
    onEvent?: (event: NotificationEvent) => void;
    onThemeChanged?: () => void;
    onAppsChanged?: () => void;
    onDeskChanged?: (what: DeskChange) => void;
  },
): () => void {
  const controller = new AbortController();
  const stopped = controller.signal;
  void (async () => {
    let wait = RETRY_MS;
    while (!stopped.aborted) {
      const token = ctx.token();
      try {
        await ctx.instance.followEvents({
          ...options,
          signal: stopped,
          onEvent: (event) => {
            wait = RETRY_MS;
            options.onEvent?.(event);
          },
        });
      } catch (error) {
        if (stopped.aborted) return;
        if (error instanceof UiError && error.code === 'unauthenticated') {
          const refused = Date.now();
          while (
            !stopped.aborted &&
            ctx.token() === token &&
            Date.now() - refused < REFUSED_RETRY_MS
          )
            await pause(TOKEN_POLL_MS, stopped);
          continue;
        }
      }
      await pause(wait, stopped);
      wait = Math.min(wait * 2, MAX_RETRY_MS);
    }
  })();
  return () => controller.abort();
}
