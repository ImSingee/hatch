/**
 * Where a foldable display folds across a pane, and how two parts of the
 * pane sit on either side of it. Pure: no `nsh` import, so the rules run in
 * unit tests.
 */

/** A vertical fold across a pane, in the pane's points from its left edge:
 * content keeps clear of `x` to `x + width` (the fold and the margin around
 * it; `width` may be 0 where the display bends without a gap). */
export type PaneFold = { x: number; width: number };

/** Two parts of a pane side by side: the leading part's width, the room
 * between them and the trailing part's width. */
export type PaneSplit = { leading: number; gutter: number; trailing: number };

/**
 * Splits a pane `width` points wide on `fold`, one part on each side: the
 * room between them covers the fold and is at least `gap`, centred on it.
 * `null` when either part would be narrower than `min`: the fold is near an
 * edge, or outside the pane.
 */
export function splitAtFold(
  width: number,
  fold: PaneFold,
  gap: number,
  min: number,
): PaneSplit | null {
  if (!(width > 0)) return null;
  const gutter = Math.max(gap, fold.width);
  const center = fold.x + fold.width / 2;
  const leading = center - gutter / 2;
  const trailing = width - center - gutter / 2;
  if (!(leading >= min) || !(trailing >= min)) return null;
  return { leading, gutter, trailing };
}
