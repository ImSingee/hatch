/**
 * Where the App runs, as the components decide layout, density and habits
 * from it.
 *
 * Layout follows the App's own pane: NSH's `windowSize()` is the surface the
 * App renders into (the web player's container, the native view), so an App
 * in a narrow window or a split pane on a desktop lays out as a narrow App.
 * Density follows the input: touch idioms get 44-point targets. Habits
 * follow the platform (`look`): iOS, Android, macOS and Windows controls on
 * those, the Desk's own elsewhere.
 */
import { context, fontScale, host, platform, windowSize } from 'nsh';
import { windowCorner } from './corner';
import { DESK_ON_PHONES } from './desk-phone';
import { deskType, deskTyped } from './desk-type';
import type { WindowCorner } from './corner';
import type { PaneFold } from './fold';
import { InOverlayContext } from './overlay';
import { keyboardPlatform, lookOf, resolvePlatform } from './platform';
import type { DesktopLook, HostPlatform, Look, MobileLook } from './platform';

export type { DesktopLook, HostPlatform, Look, MobileLook };

/** The platform the App runs on: NSH's OS, or in the web player the one
 * its shell names (`host.params.platform`). Constant while it runs. */
export const hostPlatform: HostPlatform = resolvePlatform(
  platform.os,
  host.available() ? host.params : {},
);

/** The habits the components follow. */
export const look: Look = lookOf(hostPlatform);

/** The platform whose software keyboard the inputs face: the App's, or
 * Android for a browser on an Android device (`host.params.deviceOS`),
 * whose look stays the web's. */
export const keyboardHost: HostPlatform = keyboardPlatform(
  hostPlatform,
  host.available() ? host.params : {},
);

/** NSH runs on its web runtime: the web player, in a browser or in a
 * shell's WebView, whatever look it takes. */
export const webRuntime: boolean = platform.os === 'web';

/** iOS or Android: the touch looks, with their own page and list trees. */
export const mobileLook: boolean = look === 'ios' || look === 'android';

/** A shell's own UI on iOS and Android, in the Desk's design: the phone's
 * structure and gestures in the Desk's type, sheets and ground. */
export const deskPhone: boolean = DESK_ON_PHONES && mobileLook;

/** The value for the App's look. `phone` is the Desk's own on iOS and Android
 * (`deskPhone`); without one, the platform's in the Desk's type. */
export function byLook<T>(values: Record<Look, T> & { phone?: T }): T {
  if (!deskPhone) return values[look];
  return values.phone !== undefined ? values.phone : deskTyped(values[look]);
}

/** Class strings written for a platform look, in the Desk's type where the
 * shell draws in it. */
export const typed: (classes: string) => string = deskPhone
  ? deskType
  : (classes) => classes;

/** Phones and tablets (and Mac Catalyst): touch targets, sheets, tab bars. */
export const touch: boolean = !platform.desktop;

/** A phone: dialogs become sheets, the AppShell uses a bottom tab bar. */
export const phone: boolean = platform.idiom === 'phone';

/** How wide the App's pane is. */
export type PaneSize = 'compact' | 'medium' | 'wide';

/** Below this, a pane is compact: one column, no sidebars. */
export const COMPACT_MAX = 600;
/** From this width up, a pane is wide: side-by-side layouts. */
export const WIDE_MIN = 960;
/** From this width up, `AppShell` shows a sidebar. */
export const SIDEBAR_MIN = 720;
/** How wide that sidebar is on iOS and Android (`w-60`). */
export const SIDEBAR_WIDTH = 240;

/**
 * The room a part of the App lays out in: the surface, unless a shell that
 * splits it (`PaneLayout`) gave the part its own. Its width in points, the
 * vertical fold across it, the window controls over its top left corner, and
 * whether it starts below the window's top inset, all reactive.
 */
export type Pane = {
  width: () => number;
  fold: () => PaneFold | null;
  corner: () => WindowCorner | null;
  belowTop: () => boolean;
};

/** The App's whole surface, with no fold: what an App's layouts follow. */
const surfacePane: Pane = {
  width: () => windowSize().width,
  fold: () => null,
  corner: windowCorner,
  belowTop: () => false,
};

export const PaneContext = context<Pane>(surfacePane);

/** The pane the calling component lays out in. Call it while the component
 * is made, then read the pane's accessors where the layout needs them. */
export function currentPane(): Pane {
  return PaneContext();
}

/**
 * How far the window's insets reach into the pages of a native navigation
 * stack (reactive), from the stack's own place in the window. `null` outside
 * one.
 *
 * NSH (0.12.0) gives such a page insets of its own, and they are wrong when
 * the page is first drawn: the top is 0 until the system has placed the
 * page, on iOS the bottom drops to 0 for a moment too. A page that followed
 * them would be drawn under the status bar and then move.
 */
export type StackInsets = { top: () => number; bottom: () => number };
export const StackInsetsContext = context<StackInsets | null>(null);

/**
 * True where a bar under the content, such as `AppShell`'s bottom bar on
 * Android, covers the window's bottom inset: the content keeps none of it.
 */
export const BottomCoveredContext = context<() => boolean>(() => false);

/**
 * Where `AppShell` lists its sections next to the page it shows: in a sidebar
 * beside it, or in tabs above it. `null`: neither, the page has the window's
 * top and both its sides, over a bottom bar if there is one.
 */
export const SectionsContext = context<() => 'beside' | 'above' | null>(
  () => null,
);

/**
 * True where a shell lists the sections itself, in a bar above its window:
 * `AppShell` then shows the selected one alone.
 */
export const SectionsListedContext = context<() => boolean>(() => false);

/**
 * True where a shell draws a ground behind the page: a page that is the first
 * of its stack, or in none, is seen through to it. A page pushed over another
 * hides that one as everywhere.
 */
export const GroundContext = context<() => boolean>(() => false);

/**
 * What keeps a part of the page clear of the window's insets, each a class
 * and a style to set together on one view (reactive).
 */
export type PageInsets = {
  topClass: () => string;
  topStyle: () => { paddingTop?: number };
  bottomClass: () => string;
  bottomStyle: () => { paddingBottom?: number };
};

/**
 * How the calling component keeps clear of the window's insets in `pane`:
 * at the top not at all where something above the pane covers the inset.
 * Call it while the component is made. An overlay is a surface of its own,
 * whatever stack it was opened from.
 */
export function pageInsets(pane: Pane): PageInsets {
  const overlay = InOverlayContext();
  const stack = overlay ? null : StackInsetsContext();
  const covered = BottomCoveredContext();
  const bottom = () => overlay || !covered();
  return {
    topClass: () =>
      stack || pane.belowTop() ? '' : 'pt-[env(safe-area-inset-top)]',
    topStyle: () =>
      stack && !pane.belowTop() ? { paddingTop: stack.top() } : {},
    bottomClass: () =>
      stack || !bottom() ? '' : 'pb-[env(safe-area-inset-bottom)]',
    bottomStyle: () =>
      stack && bottom() ? { paddingBottom: stack.bottom() } : {},
  };
}

/** The pane's width in points (reactive). */
export function paneWidth(): number {
  return windowSize().width;
}

/** The size class of a pane `width` points wide. */
export function sizeOf(width: number): PaneSize {
  if (width < COMPACT_MAX) return 'compact';
  if (width < WIDE_MIN) return 'medium';
  return 'wide';
}

/**
 * Whether the user's text is so large that a line on a phone holds only a
 * word or two: labels then take more lines before their ellipsis, and what
 * stood side by side goes one above the other. Above iOS's largest size
 * without its accessibility sizes (1.353; the first of those is 1.647), and
 * from Android's 1.5 on.
 */
export const largeText = (): boolean => fontScale() > 1.4;

/**
 * The role of a list that has no name. iOS's accessibility tree, as tools
 * outside the App read it, ends at a list without one, so there it is a
 * plain group; a screen reader moves by either.
 */
export const UNNAMED_LIST: 'list' | 'group' = look === 'ios' ? 'group' : 'list';
