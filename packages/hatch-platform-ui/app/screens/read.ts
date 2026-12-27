/**
 * What a page reads of the instance: the last answer, how the last read
 * failed, and reading again (`ReadPage` shows all three). Made while the
 * page is, and ends with it.
 */
import { cleanup, effect, lifecycle, signal, untracked } from 'nsh';
import { onScreen } from '@hatch/ui';
import { isCancelled } from '../core/errors';
import { oneAtATime } from '../core/promises';
import { countOn } from './context';
import type { Ctx } from './ctx';

export type Read<T> = {
  /** The last answer; it stays while a later read fails. */
  value: () => T | null;
  /** Why the last read failed; `null` once one answers. */
  failed: () => unknown;
  /** The user asked to read again, and no answer came yet. */
  asked: () => boolean;
  /** Reads what the instance has now, for the user. */
  refresh: () => Promise<void>;
  /** The same after a change the page made: nothing says it is reading. */
  follow: () => Promise<void>;
  /** What a change answered: newer than any read under way. */
  put: (value: T) => void;
};

/** Runs `again` when the user is back: in the app or the tab after another
 * one, or on this page after another. Made while the page is. */
export function onReturn(ctx: Pick<Ctx, 'host'>, again: () => void): void {
  const seen = onScreen();
  let shown = false;
  let away = false;
  effect(() => {
    if (!seen() || ctx.host.covered() || lifecycle() !== 'active') {
      // Not before it was on screen: the first read is still to come then.
      away = shown;
      return;
    }
    if (away) untracked(again);
    shown = true;
    away = false;
  });
}

/** Runs `again` while the page is on screen: at once, then `every` so many
 * milliseconds after each time it is done; not again by itself while that is
 * `Infinity`. What `every` reads may change meanwhile, by a read another
 * asked for too, and the wait changes with it. Made while the page is. */
export function whileShown(
  ctx: Pick<Ctx, 'host'>,
  again: () => Promise<void>,
  every: () => number,
): void {
  const seen = onScreen();
  const visible = () =>
    seen() && !ctx.host.covered() && lifecycle() !== 'background';
  effect(() => {
    if (!visible()) return;
    let left = false;
    /** When it was done last; `null` while it runs. */
    const doneAt = signal<number | null>(null);
    const next = () => {
      doneAt.set(null);
      void untracked(again).then(() => {
        if (!left) doneAt.set(Date.now());
      });
    };
    effect(() => {
      const at = doneAt();
      const wait = every();
      if (at === null || wait === Infinity) return;
      const timer = setTimeout(next, Math.max(0, at + wait - Date.now()));
      cleanup(() => clearTimeout(timer));
    });
    untracked(next);
    cleanup(() => {
      left = true;
    });
  });
}

export function createRead<T>(
  ctx: Ctx,
  read: (signal: AbortSignal) => Promise<T>,
  /** `every`: reads again this many milliseconds after an answer, while the
   * page is on screen. For what changes without an event that says so. */
  options: { every?: (value: T | null, failed: unknown) => number } = {},
): Read<T> {
  const controller = new AbortController();
  cleanup(() => controller.abort());
  const value = signal<T | null>(null);
  const failed = signal<unknown>(null);
  const asked = signal(false);
  let puts = 0;
  const follow = oneAtATime(() => {
    countOn();
    const before = puts;
    return read(controller.signal).then(
      (answer) => {
        if (puts !== before) return;
        value.set(answer);
        failed.set(null);
      },
      (error: unknown) => {
        if (!isCancelled(error) && puts === before) failed.set(error);
      },
    );
  });
  /** The read the user waits for; asking again meanwhile waits for it too. */
  let refreshing: Promise<void> | null = null;
  const { every } = options;
  if (every) {
    whileShown(ctx, follow, () => every(value(), failed()));
  } else {
    void follow();
    // Another device, the CLI or the Agent may have changed it meanwhile.
    onReturn(ctx, () => void follow());
  }
  // The web's page may have changed it.
  cleanup(ctx.onPageLeft(() => void follow()));
  return {
    value,
    failed,
    asked,
    refresh() {
      asked.set(true);
      refreshing ??= follow().finally(() => {
        refreshing = null;
        asked.set(false);
      });
      return refreshing;
    },
    follow,
    put(answer) {
      puts++;
      value.set(answer);
      failed.set(null);
    },
  };
}
