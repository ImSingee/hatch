/**
 * Which page of the instance's web shows what is on screen here: for "Open
 * in Browser" in the app's menu, and in a browser page its own address
 * (`page-address.ts`).
 */
import { cleanup, signal, untracked } from 'nsh';
import { onScreen } from '@hatch/ui';
import type { Ctx, ScreenPath } from './ctx';

export type Address = {
  /** The calling screen's path on the instance. Call it while the screen is
   * made. */
  showsAt: Ctx['showsAt'];
  /** The path of the screen that shows; a computation that reads it follows
   * it. */
  shown: () => ScreenPath;
};

export function createAddress(): Address {
  const screens = signal<
    readonly { active: () => boolean; path: () => ScreenPath }[]
  >([]);
  return {
    showsAt(path) {
      const screen = { active: onScreen(), path };
      screens.set([...untracked(screens), screen]);
      cleanup(() =>
        screens.set(untracked(screens).filter((one) => one !== screen)),
      );
    },
    shown() {
      // What is inside a screen comes after it.
      for (const screen of [...screens()].reverse()) {
        const path = screen.active() ? screen.path() : null;
        if (path !== null) return path;
      }
      return null;
    },
  };
}
