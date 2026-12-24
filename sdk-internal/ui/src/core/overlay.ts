import { cleanup, context, effect } from 'nsh';

/** The dialogs and sheets that show. */
const shown = new Set<object>();

/** Counts the calling dialog or sheet as shown while `open`. */
export function countOverlay(open: () => boolean): void {
  const overlay = {};
  effect(() => {
    if (open()) shown.add(overlay);
    else shown.delete(overlay);
  });
  cleanup(() => void shown.delete(overlay));
}

/** Whether a dialog or a sheet shows over the page. */
export function overlayShown(): boolean {
  return shown.size > 0;
}

/**
 * True inside a `Dialog`, `Sheet` or the alert dialog. NSH binds Escape to a
 * tooltip as well as to the overlay, so a focused icon button with a tooltip
 * could keep Escape from closing the overlay; controls inside overlays leave
 * their tooltip out. (On the web, NSH 0.11.0 closes the overlay all the same;
 * the desktop engines are not checked.)
 */
export const InOverlayContext = context(false);

/**
 * True in the actions of a sheet on iOS and Android: there each button
 * fills the width at the large size, the main action on top.
 */
export const StackedActionsContext = context(false);

/**
 * True in the actions of a page's bar on iOS and Android (`Page`): there a
 * button is the bar's plain kind, its icon alone when it has one, else its
 * label in the accent.
 */
export const BarActionsContext = context(false);

/**
 * True where a button's label is another's text of any length, which must be
 * read whole: it takes as many lines as it needs. For a shell UI
 * (`@hatch/ui/surfaces`), not for Apps.
 */
export const WrapLabelsContext = context(false);
