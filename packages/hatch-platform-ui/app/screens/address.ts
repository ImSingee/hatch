/**
 * Which page of the instance's web shows what is on screen here, for "Open
 * in Browser" in the app's menu (contract 1.11).
 */
import { cleanup, untracked } from 'nsh';
import { onScreen } from '@hatch/ui';

export type Address = {
  /** The calling screen's path on the instance; `null` while it has none of
   * its own. Call it while the screen is made. */
  showsAt: (path: () => string | null) => void;
  /** The path of the screen that shows, `null` for none. */
  current: () => string | null;
};

export function createAddress(): Address {
  const screens = new Set<{
    active: () => boolean;
    path: () => string | null;
  }>();
  return {
    showsAt(path) {
      const screen = { active: onScreen(), path };
      screens.add(screen);
      cleanup(() => void screens.delete(screen));
    },
    current: () =>
      untracked(() => {
        // What is inside a screen comes after it.
        for (const screen of [...screens].reverse()) {
          const path = screen.active() ? screen.path() : null;
          if (path !== null) return path;
        }
        return null;
      }),
  };
}
