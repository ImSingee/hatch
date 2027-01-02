/**
 * What a `ListItem` offers beyond its press: actions revealed by swiping
 * it on iOS and Android, and its context menu (a right click on the
 * desktops and the web, a held finger on touch screens). Internal: `List`
 * draws them from `ListItem`'s `swipeActions` and `menu`.
 */
import {
  AnimatedValue,
  Text,
  View,
  computed,
  effect,
  signal,
  untracked,
} from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton, ContextMenu } from 'nsh/base';
import { Each, If } from '../core/control';
import { byLook } from '../core/env';
import { PlainRowsContext } from '../core/list-top';
import { SURFACE_FILL, SurfaceContext } from '../core/surface';
import { SWIPE_ACTION_WIDTH, SWIPE_FLING_VELOCITY } from '../core/metrics';
import {
  BACKDROP,
  FOCUS_RING_INSET,
  POPUP,
  POPUP_ENDING,
  POPUP_STARTING,
  menuSides,
} from '../core/styles';
import type { Action } from '../core/types';
import { MenuEntries } from '../feedback/Menu';
import type { MenuEntry } from '../feedback/Menu';
import { Glyph } from '../icons/Icon';
import { IconChevronRight } from '../icons/icons.gen';

/** An action of a row: in its swipe actions and its context menu. */
export type RowAction = Action & {
  /** Drawn in red: for deleting and leaving. */
  destructive?: boolean;
};

/** The menu entries of row actions. */
export function rowActionEntries(actions: readonly RowAction[]): MenuEntry[] {
  return actions.map((action) => ({
    label: action.label,
    icon: action.icon,
    destructive: action.destructive,
    disabled: action.disabled,
    onSelect: action.onPress,
  }));
}

/** A row's context menu around it; the row alone without entries. */
export function RowMenu(props: {
  entries: readonly MenuEntry[];
  disabled?: boolean;
  /** What divides the rows, where a row draws it itself: with a menu around
   * it a row is the first of its parent, and draws none. */
  divider?: string;
  children: JSX.Element;
}): JSX.Element {
  return (
    <If when={props.entries.length > 0} else={props.children}>
      <ContextMenu
        disabled={props.disabled}
        offset={2}
        class={`self-stretch ${props.divider ?? ''}`}
        popupClass={`${POPUP} min-w-48`}
        popupStyle={menuSides()}
        popupStartingClass={POPUP_STARTING}
        popupEndingClass={POPUP_ENDING}
        backdropClass={BACKDROP}
        trigger={props.children}
      >
        <MenuEntries items={props.entries} />
      </ContextMenu>
    </If>
  );
}

/** What the content of a swiped row reads: whether its actions show, and
 * how to put it back (a press on an open row closes it), and the actions a
 * screen reader offers on the row's own element, which runs them by
 * name. */
export type SwipeState = {
  open: () => boolean;
  close: () => void;
  accessibilityActions: () => { name: string; label: string }[];
  runAccessibilityAction: (name: string) => void;
};

/** The row whose actions show: opening another closes it. */
let openRow: (() => void) | null = null;

/**
 * The motion of a swiped row whose actions are `width()` points wide:
 * where it rests (0 closed, `-width()` open), whether its actions show,
 * and the start and end of a swipe; the end springs it open or closed.
 */
function createSwipe(width: () => number) {
  const x = new AnimatedValue(0);
  const shown = signal(false);
  const open = signal(false);
  let rest = 0;
  // Each settle, and each new swipe, supersedes the spring before it: an
  // interrupted spring resolves late and must not touch the value or hide
  // the actions under the motion that replaced it.
  let motion = 0;
  const settle = (target: number) => {
    const mine = ++motion;
    rest = target;
    open.set(target !== 0);
    if (target !== 0) {
      if (openRow && openRow !== close) openRow();
      openRow = close;
    } else if (openRow === close) {
      openRow = null;
    }
    x.flattenOffset();
    void x.spring(target).then(() => {
      if (mine !== motion) return;
      x.extractOffset();
      if (target === 0) shown.set(false);
    });
  };
  /** A swipe began: its actions show, and no spring finishes under it. */
  const grab = () => {
    motion += 1;
    shown.set(true);
  };
  const close = () => {
    if (rest !== 0 || untracked(shown)) settle(0);
  };
  /** A swipe ended: a fling opens or closes the row whatever the
   * distance; else it stays open past half its actions. */
  const end = (translation: number, velocity: number) => {
    const moved = rest + translation;
    settle(
      velocity < -SWIPE_FLING_VELOCITY
        ? -width()
        : velocity > SWIPE_FLING_VELOCITY
          ? 0
          : moved < -width() / 2
            ? -width()
            : 0,
    );
  };
  return { x, shown, open, close, end, grab };
}

/** The text of a swiped row's action, on its fill: red for a destructive
 * one, else the accent (iOS's and Material's filled swipe buttons). */
const ACTION_TEXT = byLook({
  web: 'text-caption font-label',
  ios: 'text-ios-footnote font-semibold',
  android: 'text-m3-label-md font-medium',
  macos: 'text-mac-callout font-semibold',
  windows: 'text-win-caption font-semibold',
});

/**
 * A row that a finger swipes toward the start to reveal its actions at the
 * end; a fling or a swipe past half of them leaves them open, a press on
 * one runs it and closes the row. Screen readers offer the actions on the
 * row's own element instead (`SwipeState`). Without actions it neither
 * swipes nor draws anything of its own.
 */
export function SwipeRow(props: {
  actions: readonly RowAction[];
  disabled?: boolean;
  children: (swipe: SwipeState) => JSX.Element;
}): JSX.Element {
  // The content covers the actions with the fill the row sits on.
  const surface = SurfaceContext();
  const plain = PlainRowsContext();
  // The App may replace the actions, or disable the row, while it shows.
  const count = computed(() => props.actions.length);
  const width = () => count() * SWIPE_ACTION_WIDTH;
  const { x, shown, open, close, end, grab } = createSwipe(width);
  // An open row rests at the width of its actions then: when their number
  // changes, it closes rather than hide one or show a gap.
  effect(() => {
    count();
    untracked(close);
  });
  const run = (action: RowAction) => {
    if (props.disabled || action.disabled) return;
    close();
    action.onPress();
  };
  const swipe: SwipeState = {
    open,
    close,
    accessibilityActions: () =>
      props.disabled
        ? []
        : props.actions
            .filter((action) => !action.disabled)
            .map((action) => ({ name: action.label, label: action.label })),
    runAccessibilityAction: (name) => {
      const action = props.actions.find((item) => item.label === name);
      if (action) run(action);
    },
  };
  const swipes = () => count() > 0;
  return (
    // Clipped, filled and moved only while it has actions: a row without
    // them draws as it would outside a `SwipeRow`.
    <View class="self-stretch" classList={{ 'overflow-hidden': swipes() }}>
      <If when={shown()}>
        <View
          class="absolute inset-y-0 right-0 flex-row"
          accessibilityElementsHidden={!open()}
        >
          <Each of={props.actions}>
            {(action) => (
              <BaseButton
                onPress={() => run(action())}
                disabled={props.disabled === true || action().disabled === true}
                accessibilityLabel={action().label}
                class={`w-19 items-center justify-center gap-1 px-1 disabled:opacity-50 ${action().destructive ? 'bg-danger' : 'bg-primary'} ${FOCUS_RING_INSET}`}
              >
                <Glyph
                  icon={action().icon ?? IconChevronRight}
                  size="lg"
                  color={
                    action().destructive
                      ? 'destructive-foreground'
                      : 'primary-foreground'
                  }
                />
                <Text
                  class={`${ACTION_TEXT} truncate ${action().destructive ? 'text-destructive-foreground' : 'text-primary-foreground'}`}
                >
                  {action().label}
                </Text>
              </BaseButton>
            )}
          </Each>
        </View>
      </If>
      <View
        class={`self-stretch ${plain ? (shown() ? 'rounded-(--radius-md) bg-background' : '') : swipes() ? SURFACE_FILL[surface] : ''}`}
        style={{
          transform: swipes()
            ? [
                {
                  translateX: x.interpolate({
                    inputRange: [-width(), 0],
                    outputRange: [-width(), 0],
                  }),
                },
              ]
            : [],
        }}
        pan={props.disabled || !swipes() ? undefined : { x }}
        // A closed row opens only toward the start: a drag the other way
        // stays with the scroll views and pagers around it.
        panActivation={
          open()
            ? { activeOffsetX: 12, failOffsetY: 10 }
            : { activeOffsetX: 12, failOffsetY: 10, direction: 'left' }
        }
        onPanStart={grab}
        onPanEnd={(event) => end(event.translation.x, event.velocity.x)}
      >
        {props.children(swipe)}
      </View>
    </View>
  );
}
