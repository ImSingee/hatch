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
import { View, computed, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Each,
  Heading,
  IconButton,
  IconEyeOff,
  IconX,
  If,
  Row,
} from '@hatch/ui';
import { PaneLayout, splitAtFold } from '@hatch/ui/surfaces';
import type { PaneFold, PaneSplit } from '@hatch/ui/surfaces';
import { sessionOf } from '../core/app-sessions';
import type { AppSummary } from '../core/apps';
import type { HostFold } from '../host/contract';
import { Detail } from './Apps';
import type { AppActions } from './Apps';
import type { AppThemes } from './app-themes-state';

/** The narrowest an App beside the sections, and the sections beside it,
 * may be. */
const BESIDE_MIN = 320;
/** The room between them where no fold sets it. */
const BESIDE_GAP = 16;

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

/**
 * `children` (the sections) in the pane, and `column` beside them while
 * `split` gives them room. The sections keep their place as the App beside
 * comes and goes: only their pane narrows. Over a fold each part's pane has
 * none, so the sections lay out as on a narrower display.
 */
export function BesideLayout(props: {
  /** The pane the window is: its width and fold. */
  width: () => number;
  fold: () => PaneFold | null;
  /** Where the parts go while an App is beside; `null`: no App, or no room. */
  split: () => PaneSplit | null;
  column: () => JSX.Element;
  children?: JSX.Element;
}) {
  const shown = () => props.split() !== null;
  return (
    <View class="flex-1 flex-row self-stretch">
      <View
        class={shown() ? '' : 'flex-1'}
        style={shown() ? { width: props.split()?.leading } : undefined}
      >
        <PaneLayout
          width={() => props.split()?.leading ?? props.width()}
          fold={() => (shown() ? null : props.fold())}
          corner
        >
          {props.children}
        </PaneLayout>
      </View>
      {/* Built when the App comes beside, not on every resize: the view the
          host attached stays as the parts move. */}
      <If when={shown()}>
        <View
          class="bg-background"
          style={{
            width: props.split()?.trailing,
            marginLeft: props.split()?.gutter,
          }}
        >
          <PaneLayout width={() => props.split()?.trailing ?? 0}>
            {untracked(props.column)}
          </PaneLayout>
        </View>
      </If>
    </View>
  );
}

/** The App beside the sections: its name, Hide (it keeps running) and
 * Close, over what Apps shows of it (`Detail`). */
export function BesideApp(props: {
  app: () => AppSummary | null;
  actions: AppActions;
  themes: AppThemes;
  hide: () => void;
}) {
  const { actions } = props;
  const { sessions } = actions.state;
  const key = computed(() => props.app()?.id ?? null);
  return (
    <Each of={key() === null ? [] : [key() as string]}>
      {() =>
        untracked(() => {
          const app = () => props.app() as AppSummary;
          const name = () => props.app()?.name ?? '';
          /** Ends the App where it runs (`actions.close` takes it from
           * beside); one that has ended only leaves. */
          const close = () => {
            const current = untracked(app);
            const now = sessionOf(untracked(sessions), current.id);
            if (now?.kind === 'running' || now?.kind === 'opening')
              void actions.close(current);
            else props.hide();
          };
          // The panes are inside the window's left and right safe area
          // (`Root`); the top one is the column's to keep clear of.
          return (
            <View class="flex-1 self-stretch pt-[env(safe-area-inset-top)]">
              <Row gap="xs" align="center">
                <View class="min-w-0 flex-1 pl-3">
                  <Heading level={4} lines={1}>
                    {name()}
                  </Heading>
                </View>
                <IconButton
                  icon={IconEyeOff}
                  label={t('apps.hideBeside', { name: name() })}
                  onPress={props.hide}
                />
                <IconButton
                  icon={IconX}
                  label={t('apps.closeBeside', { name: name() })}
                  onPress={close}
                />
              </Row>
              <Detail
                app={app}
                actions={actions}
                bare
                theme={() => props.themes.of(app().id)}
              />
            </View>
          );
        })
      }
    </Each>
  );
}
