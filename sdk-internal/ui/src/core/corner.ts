/**
 * The corner iPadOS's window controls take. A window that is not full
 * screen has its controls over its top left corner, and the system counts
 * their width in the safe area's left inset, which runs the whole height of
 * the window. Only what sits beside the controls has to make room for them,
 * so they are told apart here from an inset that does run down a side (a
 * phone's camera held sideways, a display's status bar along its side).
 */
import { reservedRegions, safeArea } from 'nsh';

/** The room the controls need at the top left of a pane, in its points:
 * what is above `bottom` starts at `right`. */
export type WindowCorner = { right: number; bottom: number };

/** How far below the top inset the controls may reach: iOS's bar height. */
const BAR = 44;

/** Where the controls end below the surface's top edge; `null` when the
 * left inset, if any, is not theirs. */
function controlsBottom(): number | null {
  const { top, left } = safeArea();
  if (left <= 0) return null;
  // Of the regions inside the inset, the one that reaches furthest in is
  // what the inset clears: the controls, or something down the side. The
  // status bar is no guide: across the display it is not inside, and on an
  // iPad held sideways NSH reports it down the left edge.
  let reach = 0;
  let bottom = 0;
  for (const { kind, bounds } of reservedRegions()) {
    if (kind !== 'occlusion') continue;
    const right = bounds.origin.x + bounds.size.width;
    if (right > left || right < reach) continue;
    const end = bounds.origin.y + bounds.size.height;
    // Of two that reach as far, the one that goes further down.
    bottom = right > reach ? end : Math.max(bottom, end);
    reach = right;
  }
  return reach > 0 && bottom <= top + BAR ? bottom : null;
}

/** The surface's side insets that run its whole height (reactive): the safe
 * area's, without the window controls' part. */
export function windowSides(): { left: number; right: number } {
  const { left, right } = safeArea();
  return { left: controlsBottom() === null ? left : 0, right };
}

/** The surface's corner under the window controls (reactive); `null` when
 * there are none, or they are above the surface (an App shown lower in the
 * window). */
export function windowCorner(): WindowCorner | null {
  const bottom = controlsBottom();
  return bottom === null || bottom <= 0
    ? null
    : { right: safeArea().left, bottom };
}
