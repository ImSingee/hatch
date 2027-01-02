/**
 * The strip along a side of an iPhone Duo's displays. Its status bar stands
 * there, in an inset as tall as the window, and the Desk's phone app puts its
 * tab bar and Back below it, as iOS puts a system bar's: the pages keep the
 * display's whole height. Only a shell UI makes one (`SideStripFrame`).
 */
import {
  View,
  cleanup,
  computed,
  context,
  signal,
  untracked,
  windowSize,
} from 'nsh';
import type { JSX } from 'nsh';
import { Each, If } from '../core/control';
import { windowSides } from '../core/corner';
import { deskPhone, look } from '../core/env';
import { BarActionsContext } from '../core/overlay';
import { PhoneGround } from '../layout/Ground';

/** The narrowest inset that holds controls 44 points wide. The camera of an
 * iPhone held sideways takes less, and the same on both sides. */
const STRIP_MIN = 60;
/** The widest the other side's may be then. */
const OTHER_MAX = 24;
/** Where the controls start: below the status bar's icons, which take more of
 * the strip on a display that is taller than wide. */
const BELOW_STATUS = { tall: 174, wide: 123 };

/** Whether a window with these side insets has the strip. */
export function sideStripOn(sides: { left: number; right: number }): boolean {
  const { left, right } = sides;
  return (
    deskPhone &&
    look === 'ios' &&
    Math.max(left, right) >= STRIP_MIN &&
    Math.min(left, right) < OTHER_MAX
  );
}

/** A page, as the strip beside it knows it. */
export type StripPage = {
  /** How many pages enclose it: of those on screen the deepest counts. */
  depth: number;
  shown: () => boolean;
  /** It has the Desk's ground, which goes on under the strip. */
  ground: () => boolean;
  /** Its Back, and the actions it has under that; `null` for none. */
  controls: () => (() => JSX.Element) | null;
};

export type SideStrip = {
  /** Whether there is one (reactive). */
  on: () => boolean;
  /** The caller's page, until it goes. */
  page: (page: StripPage) => void;
  /** The tabs of the caller's `AppShell`, while `shown`, until it goes. */
  tabs: (tabs: { shown: () => boolean; content: () => JSX.Element }) => void;
};

/** `null` in an App, and wherever nothing draws the strip. */
export const SideStripContext = context<SideStrip | null>(null);

function collect<T>() {
  const all = signal<readonly T[]>([]);
  return {
    all,
    add(one: T) {
      all.set([...untracked(all), one]);
      cleanup(() => all.set(untracked(all).filter((other) => other !== one)));
    },
  };
}

/**
 * Its children, in a view that keeps clear of the window's side insets
 * itself, and the strip over the inset where a side has one.
 */
export function SideStripFrame(props: { children?: JSX.Element }): JSX.Element {
  const on = computed(() => sideStripOn(windowSides()));
  const atLeft = computed(() => windowSides().left > windowSides().right);
  const width = () => Math.max(windowSides().left, windowSides().right);
  const pages = collect<StripPage>();
  const shells = collect<{
    shown: () => boolean;
    content: () => JSX.Element;
  }>();
  const front = computed(() => {
    let found: StripPage | null = null;
    for (const page of pages.all())
      if (page.shown() && (!found || page.depth >= found.depth)) found = page;
    return found;
  });
  const tabs = computed(() => shells.all().find((one) => one.shown()) ?? null);
  const controls = computed(() => front()?.controls() ?? null);
  const top = () => {
    const { width: wide, height } = windowSize();
    return wide > height ? BELOW_STATUS.wide : BELOW_STATUS.tall;
  };
  return (
    <>
      <SideStripContext.Provider
        value={{ on, page: pages.add, tabs: shells.add }}
      >
        {props.children}
      </SideStripContext.Provider>
      <If when={on()}>
        <View
          class="absolute inset-y-0 overflow-hidden bg-background"
          style={{ width: width(), ...(atLeft() ? { left: 0 } : { right: 0 }) }}
        >
          <If when={front()?.ground() === true}>
            <PhoneGround
              offset={() => (atLeft() ? 0 : windowSize().width - width())}
            />
          </If>
          <Each of={controls() ? [controls() as () => JSX.Element] : []}>
            {(content) => (
              <View
                class="absolute inset-x-0 items-center gap-3"
                style={{ top: top() }}
              >
                <BarActionsContext.Provider value>
                  {untracked(() => content()())}
                </BarActionsContext.Provider>
              </View>
            )}
          </Each>
          <Each of={tabs() ? [tabs() as { content: () => JSX.Element }] : []}>
            {(shell) => (
              <View class="absolute inset-x-0 bottom-6 items-center">
                {untracked(() => shell().content())}
              </View>
            )}
          </Each>
        </View>
      </If>
    </>
  );
}
