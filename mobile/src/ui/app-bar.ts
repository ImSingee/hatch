/**
 * How far below the top a view the shell draws in an App's place (an error,
 * a failure notice) starts, so the App screen's bar does not cover it.
 * Only a bar drawn over the content, the App screen's transparent iOS bar,
 * needs clearing: UIKit lays the App itself out below it, but not the
 * shell's own views. An opaque bar (Library and the other screens) already
 * starts its content below itself, Android's App screen has no bar, and an
 * App beside the screen in front sits outside any navigator.
 */
export function appBarClearance({
  overlaid,
  height,
}: {
  /** The view is on the App screen, under a bar drawn over its content. */
  overlaid: boolean;
  /**
   * The bar's measured height (`HeaderHeightContext`): the status bar and
   * the bar, or only the status bar where an iPhone Duo moved the bar's
   * items to its vertical bar. Nothing outside a navigator's screen.
   */
  height: number | undefined;
}) {
  return overlaid ? (height ?? 0) : 0;
}
