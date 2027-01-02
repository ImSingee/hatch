/**
 * Class strings shared by several components. Every colour is a theme token
 * and every size a step of the Tailwind scale or a token, so the host's
 * theme restyles them while the App runs.
 */
import {
  horizontalSizeClass,
  platform,
  safeArea,
  verticalSizeClass,
} from 'nsh';
import { windowSides } from './corner';
import { byLook, deskPhone, look, mobileLook } from './env';
import type { Align, Justify, Space, Tone } from './types';

/** DESIGN.md "Focus": a 2-point ink outline, 2 points out, on keyboard
 * focus. macOS draws its focus ring in the accent, 1 point out so it shows
 * on accent-filled buttons too; Windows its ink focus rectangle, 1 point
 * out. */
export const FOCUS_RING = byLook({
  web: 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
  ios: 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
  android:
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
  macos:
    'focus-visible:outline-3 focus-visible:outline-offset-1 focus-visible:outline-primary',
  windows:
    'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
});

/** The same ring drawn inside, where an ancestor clips (rows in a list). */
export const FOCUS_RING_INSET = byLook({
  web: 'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
  ios: 'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
  android:
    'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
  macos:
    'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary',
  windows:
    'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
});

export const GAP: Record<Space, string> = {
  none: 'gap-0',
  xs: 'gap-1',
  sm: 'gap-2',
  md: 'gap-3',
  lg: 'gap-4',
  xl: 'gap-6',
  '2xl': 'gap-8',
};

export const ALIGN: Record<Align, string> = {
  start: 'items-start',
  center: 'items-center',
  end: 'items-end',
  stretch: 'items-stretch',
};

export const JUSTIFY: Record<Justify, string> = {
  start: 'justify-start',
  center: 'justify-center',
  end: 'justify-end',
  between: 'justify-between',
};

/** A tone as a tint chip: shade-1 fill, shade-8 text (DESIGN.md "Badge"). */
export const TONE_TINT: Record<Tone, string> = {
  neutral: 'bg-surface-hover text-neutral-strong',
  accent: 'bg-primary-tint text-primary-tint-foreground',
  success: 'bg-success-tint text-success-tint-foreground',
  warning: 'bg-warning-tint text-warning-tint-foreground',
  danger: 'bg-danger-tint text-danger-tint-foreground',
  info: 'bg-info-tint text-info-tint-foreground',
};

/** A tone as a dot or a bar: the tone's own shade. */
export const TONE_FILL: Record<Tone, string> = {
  neutral: 'bg-control-border',
  accent: 'bg-primary',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
  info: 'bg-info',
};

/** A tone as text on a sheet: shade 7, 4.5:1 or better. */
export const TONE_TEXT: Record<Tone, string> = {
  neutral: 'text-muted-foreground',
  accent: 'text-primary-strong',
  success: 'text-success-strong',
  warning: 'text-warning-strong',
  danger: 'text-danger-strong',
  info: 'text-info-strong',
};

/** The inline style of an overlay drawn across a phone (a menu's or a
 * dialog's bottom sheet): its content keeps clear of the camera and the
 * rounded corners when the phone is held sideways. From the surface's safe
 * area, as the shell's panes: on iOS an overlay's own
 * `env(safe-area-inset-left)` is 0. `padding` is the overlay's own side
 * padding in points, which the inline value replaces. iOS and Android
 * only, whose popups have no side padding of their own; the other looks
 * keep their classes. */
export function sheetSides(
  padding = 0,
): { paddingLeft: number; paddingRight: number } | undefined {
  if (!mobileLook) return undefined;
  const { left, right } = windowSides();
  return { paddingLeft: left + padding, paddingRight: right + padding };
}

/** `sheetSides` for a menu. NSH shows a menu as a popup at its trigger,
 * which is clear of the sides already, on a tablet in a regular width and on
 * a foldable iPhone's inner display (regular in both classes); there it gets
 * no sides. The same rule as NSH's own (`menu.rs`, `as_sheet`). The lists of
 * `Select` and the calendar of `DatePicker` stay sheets on those. */
export function menuSides():
  | (NonNullable<ReturnType<typeof sheetSides>> & { paddingBottom?: number })
  | undefined {
  const popup =
    horizontalSizeClass() === 'regular' &&
    (platform.idiom === 'pad' ||
      (platform.os === 'ios' && verticalSizeClass() === 'regular'));
  if (popup) return undefined;
  const sides = sheetSides();
  // The Desk's sheet keeps its last row above the home indicator.
  const { bottom } = safeArea();
  return deskPhone && look === 'ios' && sides && bottom > 0
    ? { ...sides, paddingBottom: bottom }
    : sides;
}

/** DESIGN.md "Menu, popover": the one treatment of every anchored popup.
 * On phones the same classes style the sheet NSH shows instead. iOS: a
 * rounded menu without an edge; Android: Material's menu, 4-point steps of
 * the radius scale, rows 48 points. macOS: a compact menu of translucent
 * material over the content (vibrancy), 24-point rows; Windows: Fluent's
 * flyout, 32-point rows. */
export const POPUP = byLook({
  phone:
    'rounded-(--radius-xl) bg-popover py-2 shadow-window transition-all duration-150 ease-out',
  web: 'rounded-(--radius-lg) border border-hairline bg-popover p-1.5 shadow-dock transition-all duration-150 ease-out',
  ios: 'rounded-(--radius-md) bg-popover py-1 shadow-window transition-all duration-150 ease-out',
  android:
    'rounded-(--radius-xs) bg-popover py-2 shadow-dock transition-all duration-150 ease-out',
  macos:
    'rounded-(--radius-sm) border border-hairline bg-surface-dock p-1 shadow-dock backdrop-blur-xl transition-all duration-150 ease-out',
  windows:
    'rounded-(--radius-sm) border border-hairline bg-popover p-1 shadow-dock transition-all duration-150 ease-out',
});
export const POPUP_STARTING = 'opacity-0 -translate-y-1';
export const POPUP_ENDING = 'opacity-0';
export const BACKDROP = 'bg-scrim';

/** A row of a menu or a list box: 32 points, 44 on touch; 44 on iOS and
 * 48 on Android; 24 on macOS and 32 on Windows. */
export const POPUP_ITEM = byLook({
  phone:
    'group min-h-12 flex-row items-center gap-3 px-5 py-2 text-body-lg font-strong text-popover-foreground focus:bg-surface-hover active:bg-surface-hover disabled:opacity-50',
  web: 'group min-h-8 flex-row items-center gap-2 rounded-(--radius-sm) px-2.5 py-1.5 text-body font-strong text-popover-foreground focus:bg-surface-hover hover:bg-surface-hover disabled:opacity-50 pointer-coarse:min-h-11',
  ios: 'group min-h-11 flex-row items-center gap-3 px-4 py-2 text-ios-body font-regular text-popover-foreground focus:bg-surface-hover active:bg-surface-pressed disabled:opacity-40',
  android:
    'group min-h-12 flex-row items-center gap-3 px-3 py-2 text-m3-label-lg font-medium text-popover-foreground focus:bg-surface-hover active:bg-surface-pressed disabled:opacity-40',
  macos:
    'group min-h-6 flex-row items-center gap-2 rounded-(--radius-xs) px-2 py-0.5 text-mac-body font-regular text-popover-foreground focus:bg-surface-hover hover:bg-surface-hover disabled:opacity-50',
  windows:
    'group min-h-8 flex-row items-center gap-3 rounded-(--radius-xs) px-3 py-1.5 text-win-body font-regular text-popover-foreground focus:bg-surface-hover hover:bg-surface-hover active:bg-surface-pressed disabled:opacity-50',
});

/** The text of a popup row. */
export const POPUP_ITEM_TEXT = byLook({
  phone: 'text-body-lg font-strong',
  web: 'text-body font-strong',
  ios: 'text-ios-body font-regular',
  android: 'text-m3-label-lg font-medium',
  macos: 'text-mac-body font-regular',
  windows: 'text-win-body font-regular',
});

/** A group's label inside a popup. */
export const POPUP_GROUP = byLook({
  phone:
    'px-5 pb-1 pt-2 text-eyebrow font-heading uppercase tracking-eyebrow text-muted-foreground',
  web: 'px-2.5 pb-1 pt-2 text-eyebrow font-heading uppercase tracking-eyebrow text-muted-foreground',
  ios: 'px-4 pb-1 pt-2 text-ios-footnote font-regular text-muted-foreground',
  android: 'px-3 pb-1 pt-2 text-m3-title-sm font-medium text-muted-foreground',
  macos: 'px-2 pb-0.5 pt-1.5 text-mac-subhead font-bold text-muted-foreground',
  windows:
    'px-3 pb-1 pt-2 text-win-caption font-semibold text-muted-foreground',
});

/**
 * How far text in a bar (or another box) of a fixed size grows with the user's text size
 * (`maxFontSizeMultiplier`): not at all, as in iOS's own navigation and tab
 * bars and Material's navigation bar. Five tabs share a phone's width, where
 * a larger label only loses its end. The page's own title and content grow,
 * and a screen reader has each label whole.
 */
export const BAR_TEXT = 1;
