import {
  View,
  computed,
  effect,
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
  StackInsetsContext,
  hostPlatform,
  mobileLook,
  webRuntime,
} from '../core/env';
import type { StackInsets } from '../core/env';
import { ShellScopeContext, normalizeRoute } from '../core/shell';
import type { RoutePath } from '../core/shell';
import { claimBack } from './back';
import { PageNavContext } from './nav-context';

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

/**
 * How far the window's insets reach into a stack at `place`, which fills the
 * window until its first layout says where it is.
 */
function stackInsets(
  place: () => { top: number; height: number } | null,
): StackInsets {
  return {
    top: computed(() => Math.max(0, safeArea().top - (place()?.top ?? 0))),
    bottom: computed(() => {
      const at = place();
      const under = at ? windowSize().height - at.top - at.height : 0;
      return Math.max(0, safeArea().bottom - Math.max(0, under));
    }),
  };
}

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
  claimBack(() => scope.active() && props.stack.routes().length > 1);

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

  // On iOS a change of pages that slides must not start before UIKit has
  // shown the stack's first page: `UINavigationController` then never ends
  // the transition, and NSH (0.10.1) holds every later change back until it
  // does, so the stack stays as it is, blank if its page was replaced. Until
  // then pages change at once. Other hosts have no such state, and Android's
  // first page never reports its transition.
  const settled = signal(hostPlatform !== 'ios');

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

  const pages = () => (
    <BaseNavStack state={props.stack} class="flex-1 self-stretch">
      {(route, index) => (
        <NavPage
          headerVisible={false}
          class="flex-1 bg-surface-window"
          animation={settled() ? 'default' : 'none'}
          onTransitionEnd={() => settled.set(true)}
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
                backLabel: () => titles().get(index() - 1)?.(),
                nameTitle: (title) => nameTitle(untracked(index), title),
              }}
            >
              {props.children(route)}
            </PageNavContext.Provider>
          </ShellScopeContext.Provider>
        </NavPage>
      )}
    </BaseNavStack>
  );
  // The system's own stacks only: elsewhere a page has the window's insets.
  if (!mobileLook || webRuntime) return pages();
  const frame = signal<ViewRef | null>(null);
  const place = signal<{ top: number; height: number } | null>(null);
  return (
    <View
      class="flex-1 self-stretch"
      ref={(view: ViewRef) => frame.set(view)}
      onLayout={() => {
        void untracked(frame)
          ?.measure()
          .then((at) => {
            // A section out of sight has no place: it keeps the one it had.
            if (at && at.bounds.size.height > 0)
              place.set({
                top: at.pagePosition.y,
                height: at.bounds.size.height,
              });
          });
      }}
    >
      <StackInsetsContext.Provider value={stackInsets(place)}>
        {pages()}
      </StackInsetsContext.Provider>
    </View>
  );
}
