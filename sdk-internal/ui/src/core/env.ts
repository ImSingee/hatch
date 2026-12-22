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
import { context, host, platform, windowSize } from 'nsh';
import { windowCorner } from './corner';
import type { WindowCorner } from './corner';
import type { PaneFold } from './fold';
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

/** The value for the App's look. */
export function byLook<T>(values: Record<Look, T>): T {
  return values[look];
}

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
 * The class that keeps the top of `pane` clear of the window's top inset
 * (reactive): none where something above the pane covers the inset. The
 * inset cannot be taken back by moving the pane up instead: in a native
 * navigation stack (iOS) the variable is only what still overlaps the page.
 */
export function topInset(pane: Pane): string {
  return pane.belowTop() ? '' : 'pt-[env(safe-area-inset-top)]';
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
