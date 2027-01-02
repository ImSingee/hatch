import { cleanup, context, signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { overlayShown } from '../core/overlay';
import { onScreen } from '../core/shell';

/** What a `Page` needs from the `NavStack` it is in: whether it can go back. */
export type PageNav = {
  /** True on every page above the stack's first. */
  canGoBack: () => boolean;
  back: () => void;
  /** The title of the page back leads to: iOS's back button names it. */
  backLabel?: () => string | undefined;
  /** Names this page's title for the back button of the page above it;
   * returns the function that takes it back. */
  nameTitle?: (title: () => string) => () => void;
};

export const PageNavContext = context<PageNav | null>(null);

/** The page the detail of a `ListDetailPage` was opened from, while that is
 * not its list: Back leads there, beside the list too. */
export type DetailOrigin = {
  /** That page's title, which iOS's back button names. */
  title: string;
  back: () => void;
  /** Draws that page again, for a swipe back to uncover. Needed only where
   * it is in the same section, gone while the detail shows. */
  page?: () => JSX.Element;
};

export const DetailOriginContext = context<() => DetailOrigin | null>(
  () => null,
);

/** The page outside a `NavStack` that its pushed pages were opened from:
 * going back to the stack's first page leads there. Whoever takes the pages
 * away to show the first one makes it `null` before. */
export const StackOriginContext = context<() => DetailOrigin | null>(
  () => null,
);

/** The pages of a `NavStack` that come or go at once, without a slide. Never
 * set in an App. */
export type StillPages = {
  /** One that leads back to where the user was, or that comes with its whole
   * section. Asked as the page is made. */
  enters: (route: unknown) => boolean;
  /** One that another page takes the place of (reactive). */
  leaves?: (route: unknown) => boolean;
  /** One that UIKit's swipe back leaves where it is (`WayOutContext`). */
  stays?: (route: unknown) => boolean;
};

export const StillPagesContext = context<StillPages>({ enters: () => false });

/** The section, by id, that what an `AppShell` shows was opened from: it stays
 * drawn under the selected one, for a swipe back to uncover. Never set in an
 * App. */
export const SectionBeneathContext = context<() => string | null>(() => null);

/** A page that leads back to that section. */
export type WayOut = {
  /** Whether it shows, and Back leads there (reactive). */
  leads: () => boolean;
  /** What it shows now, by identity: another page may take its place. */
  page: () => unknown;
  back: () => void;
};

/** Where an `AppShell` hears of them, until their caller goes: it moves the
 * whole section aside as the finger does, while the function it answers says
 * so. UIKit's own swipe moves a page
 * inside its stack, which is opaque, so it would uncover nothing. */
export const WayOutContext = context<((way: WayOut) => () => boolean) | null>(
  null,
);

/** Set by `AppShell` and pattern pages that draw their own title, so a
 * `Page` inside them does not repeat it. */
export const ChromeContext = context<{ inShell: boolean }>({ inShell: false });

/** Space the shell's chrome takes over the bottom of a section, as the
 * height class of a spacer (reactive: the shell's layout follows the pane):
 * `AppShell`'s floating iOS tab bar draws over the section, so a `Page`
 * scrolls its content clear of it. A page that covers the bar
 * (`CoversBarContext`) has none; the page under it keeps its own, or it would
 * move while the other slides. */
export const BottomChromeContext = context<() => string>(() => '');

/** How tall the shell's bar below a section is, in points (reactive; 0
 * without one): the bottom bar `AppShell` draws under the section on
 * Android and the web, with the safe area beneath it. A page that fills the
 * section leaves the safe area to it, and the keyboard rises over it. */
export const BarBelowContext = context<() => number>(() => 0);

/** Where an `AppShell` hears of the pages that cover its bottom bar: on the
 * Desk's phone pages one pushed over a section takes the bar's place. The
 * function says whether one does, and is heard until its caller goes. */
export const CoversBarContext = context<
  ((covered: () => boolean) => void) | null
>(null);

/** Whether an `AppShell` shows its bottom tab bar, which toasts rise above. */
export const bottomBarShown = signal(false);

/** The sidebar of an `AppShell` that people can hide (macOS): while the
 * sidebar layout is on, a `Page` puts its toggle at the start of its title
 * row, where macOS keeps it in a window's toolbar. */
export type SidebarToggle = {
  /** True while the pane is wide enough for the sidebar. */
  available: () => boolean;
  /** True while the sidebar shows. */
  shown: () => boolean;
  toggle: () => void;
};

export const SidebarToggleContext = context<SidebarToggle | null>(null);

const sidebars = new Set<{ reachable: () => boolean; toggle: () => void }>();

/** Lets `toggleSidebar` reach the sidebar of the calling `AppShell`. */
export function offerSidebar(sidebar: SidebarToggle): SidebarToggle {
  const shown = onScreen();
  const offered = {
    reachable: () => shown() && sidebar.available(),
    toggle: sidebar.toggle,
  };
  sidebars.add(offered);
  cleanup(() => void sidebars.delete(offered));
  return sidebar;
}

/** Hides or shows the sidebar as its button does; whether there is one.
 * Under a page over the shell, a dialog or a sheet nothing moves. */
export function toggleSidebar(): boolean {
  if (overlayShown()) return false;
  const sidebar = [...sidebars].find((one) => untracked(one.reachable));
  sidebar?.toggle();
  return sidebar !== undefined;
}

/** True beside a list (`ListDetailPage`): the page there names itself in its
 * bar on the Desk's phone pages, as the list has the large title. */
export const BesideListContext = context<boolean>(false);
