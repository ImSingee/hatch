/**
 * What the window in front says of the page in it. A page on a desk claims its
 * window (`claimWindow`); the shell draws the title bar from the claim of the
 * page on screen (`Root`).
 */
import { cleanup, context, signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { onScreen } from '@hatch/ui';
import type { IconData, IconTileIcon } from '@hatch/ui';
import { nameWindow } from '@hatch/ui/surfaces';

/** The colour of a window's or a section's tile. */
export type TileColor =
  | 'primary'
  | 'gray'
  | 'dark'
  | 'slate'
  | 'violet'
  | 'orange'
  | 'pink'
  | 'amber'
  | 'blue'
  | 'teal'
  | 'green'
  | 'indigo'
  | 'grape'
  | 'lime'
  | 'cyan';

/** What marks a window: its page's icon, or its App's picture. */
export type WindowIcon =
  | { kind: 'page'; icon: IconData; color?: TileColor }
  | { kind: 'app'; icon: IconTileIcon };

export type WindowFace = {
  title: string;
  /** The browser tab's title, where the page is not named by `title`. */
  tab?: string;
  icon: WindowIcon;
  /** After the title, such as a status. */
  badge?: () => JSX.Element;
  /** Before the window's own buttons. */
  tools?: () => JSX.Element;
  /** Where closing leads, if not to the desk. */
  closeTo?: { path: string; label: string };
  /** The widest it gets, in points. */
  maxWidth?: number;
  /** As tall as its content, where that is less than the stage. */
  fits?: boolean;
};

type Claim = { shown: () => boolean; face: () => WindowFace };

export type Windows = ReturnType<typeof createWindows>;

export function createWindows() {
  const claims = signal<readonly Claim[]>([]);
  /** How tall the body of a window that fits its content is. */
  const content = signal(0);
  return {
    content,
    claim(claim: Claim) {
      claims.set([...untracked(claims), claim]);
      return () =>
        claims.set(untracked(claims).filter((other) => other !== claim));
    },
    /** The claim of the page on screen, the last one made. */
    face: (): WindowFace | null =>
      claims()
        .findLast((claim) => claim.shown())
        ?.face() ?? null,
  };
}

export const WindowsContext = context<Windows | null>(null);

/** Names the window, and the tab, while the calling page is on screen. */
export function claimWindow(face: () => WindowFace): void {
  const windows = WindowsContext();
  if (!windows) return;
  const shown = onScreen();
  // Not while the page is made: that reads what the title bar follows.
  let drop: (() => void) | null = null;
  let gone = false;
  queueMicrotask(() => {
    if (!gone) drop = windows.claim({ shown, face });
  });
  cleanup(() => {
    gone = true;
    drop?.();
  });
  nameWindow(() => face().tab ?? face().title);
}
