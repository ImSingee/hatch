import {
  View,
  computed,
  effect,
  platform,
  safeArea,
  signal,
  untracked,
  windowSize,
} from 'nsh';
import type { JSX, ViewRef } from 'nsh';
import {
  NavPage,
  NavStack as BaseNavStack,
  createNavStack as createBaseNavStack,
} from 'nsh/base';
import type { NavStackState } from 'nsh/base';
import {
  GroundContext,
  StackInsetsContext,
  currentPane,
  mobileLook,
  webRuntime,
} from '../core/env';
import type { StackInsets } from '../core/env';
import { ShellScopeContext, normalizeRoute } from '../core/shell';
import type { RoutePath } from '../core/shell';
import { claimBack } from './back';
import {
  BottomChromeContext,
  CoversBarContext,
  PageNavContext,
  StackOriginContext,
  StillPagesContext,
  WayOutContext,
} from './nav-context';

export type { NavStackState };

/**
 * The state of a `NavStack`: its routes, with `push`, `pop`, `popToRoot`,
 * `replace` and `setRoutes`. Make it once, outside components, with the
 * first route: `const nav = createNavStack<Route>([{ name: 'list' }])`.
 */
export function createNavStack<R>(routes: R[]): NavStackState<R> {
  return createBaseNavStack(routes);
}

/**
 * How a stack's pages map to the App's address, so a deep link, a reload or
 * the shell's back button shows the same pages.
 */
export type NavRoutes<R> = {
  /** The address of a stack, from its first page to the top one:
   * `''` for the first page alone, `/notes/42` for a note pushed on it. */
  path: (stack: readonly R[]) => string;
  /** The stack an address shows, first page included, or `null` for an
   * address the App does not know (the first page is shown). */
  parse: (path: string) => R[] | null;
};

export type NavStackProps<R> = {
  /** From `createNavStack`. */
  stack: NavStackState<R>;
  /** The page of a route: a `Page`, or a page pattern. */
  children: (route: R) => JSX.Element;
  /** Keeps the stack in the App's address (deep links, reloads, the
   * shell's back button). Without it the address names only the section. */
  routes?: NavRoutes<R>;
};

/** Where a stack is in the window: its bottom edge now, and its top edge
 * while nothing above it covers the window's top inset. `null` until its
 * first layout says so: it fills the window. */
type Place = { top: () => number | null; bottom: () => number | null };

/** How far the window's insets reach into a stack at `place`. */
function stackInsets(place: Place): StackInsets {
  return {
    top: computed(() => Math.max(0, safeArea().top - (place.top() ?? 0))),
    bottom: computed(() => {
      const bottom = place.bottom();
      const under = bottom === null ? 0 : windowSize().height - bottom;
      return Math.max(0, safeArea().bottom - Math.max(0, under));
    }),
  };
}

/** UIKit shows the pages. NSH's headless tests also run as iOS, but have no
 * version of it and never report a page shown; the web player in an iOS
 * shell draws its own. */
const uikit = platform.os === 'ios' && platform.version !== '0.0';

/**
 * `stack` as UIKit may see it: the pages it is rendered with, those effects
 * set right after (an address the App opens at) among them, and every change
 * once UIKit has shown these.
 *
 * A change before that goes wrong in NSH (0.12.0). One that slides never
 * ends, and NSH holds every later change back until it does: the stack stays
 * as it is, blank if its page was replaced. One made at once is over for NSH
 * before UIKit has shown it: a page pushed meanwhile waits in UIKit, and NSH
 * takes it for one the user swiped away. Once the first pages are shown,
 * every change slides, and NSH keeps the next one back until it is over.
 *
 * Pages are compared by their route: `replace` with the very route object
 * the top page has keeps that page, where NSH alone makes it again.
 */
function afterShown<R>(stack: NavStackState<R>): {
  stack: NavStackState<R>;
  /** A page of the stack is shown. */
  onShown: () => void;
} {
  const given = createBaseNavStack([...untracked(stack.routes)]);
  const shown = signal(false);
  let rendering = true;
  queueMicrotask(() => {
    rendering = false;
  });
  effect(() => {
    const routes = stack.routes();
    if (!shown() && !rendering) return;
    const current = untracked(given.routes);
    if (
      routes.length !== current.length ||
      routes.some((route, index) => route !== current[index])
    )
      given.setRoutes([...routes]);
  });
  return { stack: given, onShown: () => shown.set(true) };
}

/** Longer than a page's slide, for one whose end is never told. */
const SLIDE_MAX_MS = 700;

/** `''` or a path starting with `/`. */
function stackPath(path: string): RoutePath {
  const normalized = normalizeRoute(path);
  return normalized === '/' ? '' : normalized;
}

/**
 * Pages pushed on top of each other, with the platform's back gestures and
 * keys. Each page above the first gets a back button in its title row. Only
 * the top page counts as shown: it names the App's title.
 */
export function NavStack<R>(props: NavStackProps<R>): JSX.Element {
  const scope = ShellScopeContext();
  const first = untracked(props.stack.routes).slice(0, 1);
  claimBack(
    () => scope.active() && props.stack.routes().length > 1,
    () => props.stack.pop(),
  );

  // The bar that pages over the first cover comes back once the last of them
  // is gone: after its slide. One swiped away is gone already.
  const covering = signal(untracked(props.stack.routes).length > 1);
  const swiped = signal(false);
  const chrome = BottomChromeContext();
  const coversBar = CoversBarContext();
  coversBar?.(
    () => scope.active() && (props.stack.routes().length > 1 || covering()),
  );

  const origin = StackOriginContext();
  // Whatever took the pages away: their button, a gesture, the system's or
  // the browser's back.
  let depth = untracked(props.stack.routes).length;
  effect(() => {
    const now = props.stack.routes().length;
    const left = depth > 1 && now === 1;
    depth = now;
    if (left) untracked(() => origin()?.back());
    const slides = left && uikit && !untracked(swiped);
    swiped.set(false);
    untracked(() => covering.set(now > 1 || slides));
    if (!slides) return;
    const late = setTimeout(() => covering.set(false), SLIDE_MAX_MS);
    return () => clearTimeout(late);
  });

  /** The stack for `path`, keeping the pages that stay the same. */
  const stackFor = (routes: NavRoutes<R>, path: RoutePath): R[] => {
    const target = (path === '' ? null : routes.parse(path)) ?? first;
    const current = untracked(props.stack.routes);
    return target.map((route, index) => {
      const kept = current[index];
      return kept !== undefined &&
        stackPath(routes.path(current.slice(0, index + 1))) ===
          stackPath(routes.path(target.slice(0, index + 1)))
        ? kept
        : route;
    });
  };

  // Each page's title, by its index, for the back button above it.
  const titles = signal<ReadonlyMap<number, () => string>>(new Map());
  const nameTitle = (index: number, title: () => string) => {
    titles.set(new Map(untracked(titles)).set(index, title));
    return () => {
      const next = new Map(untracked(titles));
      if (next.get(index) === title) next.delete(index);
      titles.set(next);
    };
  };

  // What this stack last showed or reported, so its own reports do not come
  // back to it as navigations.
  let shown: RoutePath | undefined;
  effect(() => {
    const routes = props.routes;
    if (!routes) return;
    const path = stackPath(scope.route());
    if (path === shown) return;
    shown = path;
    const next = stackFor(routes, path);
    const current = untracked(props.stack.routes);
    if (
      next.length !== current.length ||
      next.some((route, index) => route !== current[index])
    )
      props.stack.setRoutes(next);
  });
  effect(() => {
    const routes = props.routes;
    if (!routes) return;
    const path = stackPath(routes.path(props.stack.routes()));
    if (!scope.active() || path === untracked(() => shown)) return;
    shown = path;
    scope.report(path);
  });

  const ground = GroundContext();
  const native = uikit ? afterShown(props.stack) : null;
  const still = StillPagesContext();
  let swipedAside: (() => boolean) | undefined;
  const leadsOut = (): boolean =>
    swipedAside?.() === true &&
    props.stack.routes().length === 2 &&
    origin() !== null;
  swipedAside = WayOutContext()?.({
    leads: () => scope.active() && leadsOut(),
    page: () => props.stack.routes().at(-1),
    back: () => props.stack.pop(),
  });

  const pages = () => (
    <BaseNavStack
      state={native?.stack ?? props.stack}
      class="flex-1 self-stretch"
    >
      {(route, index) => {
        const quiet = signal(untracked(() => still.enters(route)));
        return (
          <NavPage
            animation={quiet() || still.leaves?.(route) ? 'none' : 'default'}
            headerVisible={false}
            popOnSwipe={!leadsOut() && still.stays?.(route) !== true}
            class={`flex-1 ${ground() && index() === 0 ? '' : 'bg-surface-window'}`}
            contentBackground={!(ground() && index() === 0)}
            onTransitionEnd={() => {
              native?.onShown();
              quiet.set(false);
              if (untracked(props.stack.routes).length === 1)
                covering.set(false);
            }}
            onDismiss={
              native
                ? () => {
                    swiped.set(true);
                    props.stack.remove(route);
                  }
                : undefined
            }
          >
            <ShellScopeContext.Provider
              value={{
                ...scope,
                active: () =>
                  scope.active() && index() === props.stack.routes().length - 1,
              }}
            >
              <PageNavContext.Provider
                value={{
                  canGoBack: () => index() > 0,
                  back: () => props.stack.pop(),
                  backLabel: () =>
                    (index() === 1 ? origin()?.title : undefined) ??
                    titles().get(index() - 1)?.(),
                  nameTitle: (title) => nameTitle(untracked(index), title),
                }}
              >
                <StackOriginContext.Provider value={() => null}>
                  {/* Made once: a page made again for what its function read
                    would lose its input and scroll position. */}
                  <BottomChromeContext.Provider
                    value={() => (coversBar && index() > 0 ? '' : chrome())}
                  >
                    {untracked(() => props.children(route))}
                  </BottomChromeContext.Provider>
                </StackOriginContext.Provider>
              </PageNavContext.Provider>
            </ShellScopeContext.Provider>
          </NavPage>
        );
      }}
    </BaseNavStack>
  );
  // The system's own stacks only: elsewhere a page has the window's insets.
  if (!mobileLook || webRuntime) return pages();
  const pane = currentPane();
  const frame = signal<ViewRef | null>(null);
  // Below something over the window's top inset (an announcement) the top is
  // another one, which no page asks for: it is left out, so that the pages
  // keep clear of the inset at once when that goes, not a measurement later.
  const top = signal<number | null>(null);
  const bottom = signal<number | null>(null);
  return (
    <View
      class="flex-1 self-stretch"
      ref={(view: ViewRef) => frame.set(view)}
      onLayout={() => {
        const below = untracked(pane.belowTop);
        void untracked(frame)
          ?.measure()
          .then((at) => {
            // A section out of sight has no place: it keeps the one it had.
            if (!at || at.bounds.size.height === 0) return;
            bottom.set(at.pagePosition.y + at.bounds.size.height);
            if (!below && !untracked(pane.belowTop)) top.set(at.pagePosition.y);
          });
      }}
    >
      <StackInsetsContext.Provider value={stackInsets({ top, bottom })}>
        {pages()}
      </StackInsetsContext.Provider>
    </View>
  );
}
