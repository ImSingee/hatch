/**
 * Where the UI starts in an app: at the page the user chose to open Hatch
 * to, as a browser does (there the instance leads to it, `server/web-ui.ts`).
 * Nothing shows before the answer, so the Desk does not flash, and a slow
 * answer or none leaves the Desk. A link, a push or an App that asks to open
 * meanwhile goes first: the host sends what launched the app only once the
 * UI is up.
 */
import { cleanup, signal } from 'nsh';
import type { Instance } from '../core/instance';

/** Longer, and an empty screen is worse than the Desk. */
const WAIT_MS = 2000;

export function createStart(
  instance: Instance,
  /** Shows a page of the instance, if this app has a place for it. */
  open: (path: string) => void,
) {
  const waiting = signal(true);
  const request = new AbortController();
  let over = false;
  const end = () => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    request.abort();
    // Once what ends it has said what to show: only that section starts.
    void Promise.resolve().then(() => waiting.set(false));
  };
  const timer = setTimeout(end, WAIT_MS);
  cleanup(end);
  instance.homepage(request.signal).then(
    ({ path }) => {
      if (!over) open(path);
      end();
    },
    (error: unknown) => {
      if (!over)
        console.warn(`platform-ui: no homepage to start at: ${String(error)}`);
      end();
    },
  );
  return {
    /** Nothing shows yet. */
    waiting: waiting as () => boolean,
    /** Something else is to show. */
    end,
  };
}
