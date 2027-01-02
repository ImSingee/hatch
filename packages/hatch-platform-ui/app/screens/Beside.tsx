/**
 * The window's two parts: the sections, and one App beside them where the
 * window has room for both ("Open beside", as the Web Desk and the Mobile
 * app have it). Two equal parts, or one on each side of a fold. The App
 * keeps running while the window has no room for it (a foldable closed,
 * a narrower window) and shows again when it has.
 *
 * Also the fold the UI lays out around: the host's report (1.7,
 * `window.changed`), the vertical fold that crosses the surface.
 */
import { View, platform, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { If } from '@hatch/ui';
import { PaneLayout, sideStripOn, splitAtFold } from '@hatch/ui/surfaces';
import type { PaneFold, PaneSplit } from '@hatch/ui/surfaces';
import type { HostFold } from '../host/contract';
import { STAGE_PAD_Y, stagePad } from './desk-mode';
import type { DeskView } from './desk-mode';

/** The narrowest an App beside the sections, and the sections beside it,
 * may be. */
const BESIDE_MIN = 320;
/** The room between them where no fold sets it. */
const BESIDE_GAP = 16;
/** How wide an iPhone Duo's fold is, as iOS reports it. */
const OPENING_FOLD = 40;

/**
 * The vertical fold the UI lays out around, in the points of the pane it
 * lays out in: `width` wide, `left` points from the surface's left edge
 * (the safe area the panes keep clear of). Of the host's folds, which are
 * in the surface's points, the first that runs top to bottom with its
 * middle inside the pane. A horizontal one (the display held the other
 * way) splits no columns.
 */
export function surfaceFold(
  folds: readonly HostFold[],
  width: number,
  left = 0,
): PaneFold | null {
  for (const fold of folds) {
    if (fold.orientation !== 'vertical') continue;
    const x = fold.bounds.x - left;
    const center = x + fold.bounds.width / 2;
    if (center > 0 && center < width) return { x, width: fold.bounds.width };
  }
  return null;
}

/** The fold of an iPhone Duo's open display until the host reports it, which
 * can be after the window grew: what is laid out for no fold meanwhile would
 * start the widgets and the chat on screen again. It is in the middle of a
 * window `window` points wide, whose status bar stands along a side. */
export function openingFold(
  window: number,
  width: number,
  sides: { left: number; right: number },
): PaneFold | null {
  if (!sideStripOn(sides) || width < BESIDE_MIN * 2 + OPENING_FOLD) return null;
  return { x: (window - OPENING_FOLD) / 2 - sides.left, width: OPENING_FOLD };
}

/** The sections and an App beside them in a pane `width` points wide:
 * one on each side of `fold`, or two equal parts without one; `null` when
 * either would be narrower than `BESIDE_MIN`. */
export function besideSplit(
  width: number,
  fold: PaneFold | null,
): PaneSplit | null {
  if (fold) return splitAtFold(width, fold, BESIDE_GAP, BESIDE_MIN);
  if (width < BESIDE_MIN * 2 + BESIDE_GAP) return null;
  const half = (width - BESIDE_GAP) / 2;
  return { leading: half, gutter: BESIDE_GAP, trailing: half };
}

/** The two windows side by side, if there is room for both. */
export function deskSplit(width: number, view: DeskView): PaneSplit | null {
  if (view === 'home') return null;
  const split = besideSplit(width - 2 * stagePad(width, view), null);
  if (!split || view === 'window') return split;
  // Edge to edge, a line between them.
  const half = (width - 1) / 2;
  return { leading: half, gutter: 1, trailing: half };
}

/** What is around the two parts where they are windows on a desk
 * (`desk-mode.ts`). */
export type DeskFrame = {
  /** Whether they are; else the parts fill the pane. */
  on: () => boolean;
  view: () => DeskView;
  /** How wide the window in front is while it is alone. */
  front: () => number;
  /** How tall it is then, at most; `null`: as tall as the stage. */
  height: () => number | null;
  /** Under everything: the desk's ground. */
  ground: () => JSX.Element;
  /** Above the windows, and below the title bar of the one in front. */
  menuBar: () => JSX.Element;
  titleBar: () => JSX.Element;
  /** Over the windows' bottom edge, or under them. */
  dock: () => JSX.Element;
};

/**
 * `children` (the sections) in the pane, and `column` beside them while
 * `split` gives them room. The sections keep their place as the App beside
 * comes and goes, and as the desk does: only their pane changes. Over a fold
 * each part's pane has none, so the sections lay out as on a narrower display.
 */
export function BesideLayout(props: {
  /** The pane the window is: its width and fold. */
  width: () => number;
  fold: () => PaneFold | null;
  /** Where the parts go while an App is beside; `null`: no App, or no room. */
  split: () => PaneSplit | null;
  /** The App beside is out of sight, and goes on as it is: a browser that
   * cannot move a frame would load it again. */
  waits: () => boolean;
  column: () => JSX.Element;
  desk: DeskFrame;
  children?: JSX.Element;
}) {
  const { desk } = props;
  const shown = () => props.split() !== null;
  let last = 0;
  // oxlint-disable-next-line react/immutability -- NSH runs a component once; this is its state.
  const beside = () => (last = props.split()?.trailing ?? last);
  const view = () => (desk.on() ? desk.view() : null);
  /** Over a maximized window the bar waits above the edge, for a mouse. */
  const fitted = () => (shown() || !desk.on() ? null : desk.height());
  const edge = () => view() === 'maximized' && platform.desktop;
  const framed = () => view() === 'window' || view() === 'maximized';
  const width = () =>
    props.split()?.leading ?? (framed() ? desk.front() : props.width());
  const pad = () => {
    const now = view();
    return now === null ? 0 : stagePad(props.width(), now);
  };
  const frame = () =>
    view() === 'window'
      ? 'overflow-hidden rounded-(--radius-window) bg-surface-window shadow-window'
      : view() === 'maximized'
        ? 'bg-surface-window'
        : '';
  return (
    <View class="flex-1 self-stretch overflow-hidden">
      <If when={desk.on()}>{untracked(desk.ground)}</If>
      <If when={desk.on() && !edge()}>{untracked(desk.menuBar)}</If>
      <View
        class="flex-1 flex-row justify-center self-stretch"
        style={{
          paddingLeft: pad(),
          paddingRight: pad(),
          paddingTop: view() === 'window' ? STAGE_PAD_Y : 0,
          paddingBottom: view() === 'window' ? STAGE_PAD_Y : 0,
        }}
      >
        <View
          class={`${shown() || framed() ? '' : 'flex-1'} ${frame()} ${fitted() === null ? '' : 'max-h-full self-start'}`}
          style={
            shown() || framed()
              ? { width: width(), height: fitted() ?? undefined }
              : undefined
          }
        >
          <If when={framed()}>{untracked(desk.titleBar)}</If>
          <PaneLayout
            width={width}
            fold={() => (shown() ? null : props.fold())}
            corner
          >
            {props.children}
          </PaneLayout>
        </View>
        {/* Built when the App comes beside, not on every resize: the view the
            host attached stays as the parts move. */}
        <If when={shown() || props.waits()}>
          <View
            class={!shown() ? 'hidden' : framed() ? frame() : 'bg-background'}
            style={{
              width: props.split()?.trailing,
              marginLeft: props.split()?.gutter,
            }}
          >
            <PaneLayout width={beside}>{untracked(props.column)}</PaneLayout>
          </View>
        </If>
      </View>
      <If when={edge()}>{untracked(desk.menuBar)}</If>
      <If when={desk.on()}>{untracked(desk.dock)}</If>
    </View>
  );
}
