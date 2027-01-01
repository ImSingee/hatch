/**
 * How a browser with a wide window shows the sections, as the React UI does: a
 * menu bar, a Dock, and the page in a window on the desk. Elsewhere, and in
 * the native apps, `AppShell` lays them out.
 */
import { cleanup, context, inputModality, signal, untracked } from 'nsh';

/** Narrower, `AppShell`'s tabs take the place of the menu bar and the Dock. */
export const DESK_MIN = 561;

/** Up to here the sections fold into a menu, and the bar says which one is
 * open in their place. */
export const FOLDED_TO = 768;

/** Whether the sections are in windows on a desk now. */
export const DeskModeContext = context<() => boolean>(() => false);

/** The widest a window gets that is not maximized, unless its page says. */
const WINDOW_MAX = 1320;
/** Above and below a window. */
export const STAGE_PAD_Y = 20;

/** What lies on the desk: nothing but the Desk itself (`home`), or a window,
 * which may cover it all. */
export type DeskView = 'home' | 'window' | 'maximized';

/** Left and right of the windows on a desk `width` points wide. */
export const stagePad = (width: number, view: DeskView): number =>
  view === 'window' ? Math.round(Math.min(40, Math.max(12, width * 0.02))) : 0;

/** How wide the window in front is without another beside it. */
export const windowWidth = (
  width: number,
  view: DeskView,
  max = WINDOW_MAX,
): number => {
  const room = width - 2 * stagePad(width, view);
  return view === 'window' ? Math.min(max, room) : room;
};

const SHOW_AFTER_MS = 80;
const HIDE_AFTER_MS = 300;

export type Reveal = ReturnType<typeof createReveal>;

/** What waits past an edge of the window: it comes as the pointer reaches the
 * edge or the keyboard comes into it, and goes a moment after both left. */
export function createReveal() {
  const shown = signal(false);
  let pointer = false;
  let focus = false;
  let held = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settle = () => {
    clearTimeout(timer);
    const wanted = pointer || focus || held > 0;
    if (wanted === untracked(shown)) return;
    timer = setTimeout(
      () => shown.set(wanted),
      wanted ? SHOW_AFTER_MS : HIDE_AFTER_MS,
    );
  };
  cleanup(() => clearTimeout(timer));
  return {
    shown,
    onMouseEnter: () => {
      pointer = true;
      settle();
    },
    onMouseLeave: () => {
      pointer = false;
      settle();
    },
    onFocusIn: () => {
      // A press focuses what it lands on: that must not keep it here.
      focus = untracked(inputModality) === 'keyboard';
      settle();
    },
    onFocusOut: () => {
      focus = false;
      settle();
    },
    /** Keeps it while a menu opened from it is open. */
    hold: (on: boolean) => {
      held = Math.max(0, held + (on ? 1 : -1));
      settle();
    },
    /** What was in it is gone, and says no more that it left or closed. */
    reset: () => {
      pointer = focus = false;
      held = 0;
      settle();
    },
  };
}
