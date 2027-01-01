import { cleanup, context, effect, signal, untracked } from 'nsh';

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

/** The dialogs and sheets that show and can hold the toasts, the last opened
 * at the end. */
const hosts = signal<readonly object[]>([]);

/**
 * Makes the calling dialog or sheet a place for the toasts while `open`:
 * NSH draws an `Overlay` over the dialog it is in, and one of the page under
 * every dialog opened after it. Answers whether the toasts belong in this
 * one, which is so while it is the last opened.
 */
export function holdToasts(open: () => boolean): () => boolean {
  const host = {};
  const leave = () => {
    const left = untracked(hosts).filter((other) => other !== host);
    if (left.length !== untracked(hosts).length) hosts.set(left);
  };
  effect(() => {
    if (open()) hosts.set([...untracked(hosts), host]);
    else leave();
  });
  cleanup(leave);
  return () => hosts().at(-1) === host;
}

/** Whether the toasts belong over the page: no dialog or sheet shows. */
export const toastsOnPage = (): boolean => hosts().length === 0;

/**
 * True inside a `Dialog`, `Sheet` or the alert dialog. NSH binds Escape to a
 * tooltip as well as to the overlay, so a focused icon button with a tooltip
 * could keep Escape from closing the overlay; controls inside overlays leave
 * their tooltip out. (On the web, NSH 0.12.0 closes the overlay all the same;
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
