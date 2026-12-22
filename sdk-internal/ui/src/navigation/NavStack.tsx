import { cleanup, effect, signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import {
  NavPage,
  NavStack as BaseNavStack,
  createNavStack as createBaseNavStack,
} from 'nsh/base';
import type { NavStackState } from 'nsh/base';
import { hostPlatform } from '../core/env';
import { ShellScopeContext, normalizeRoute } from '../core/shell';
import type { RoutePath } from '../core/shell';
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

/** Frames without a change after which UIKit has shown a stack's page. */
const SETTLE_FRAMES = 4;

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

  // On iOS pages must not slide before UIKit has shown the ones before them.
  // A slide that starts before the stack's first page is shown never ends,
  // and NSH (0.10.1) holds every later change back until it does: the stack
  // stays as it is, blank if its page was replaced. A slide that starts
  // before UIKit has told of the last change is taken for the user going
  // back, and its page leaves again. So pages change at once until a page
  // was shown and nothing changed for a few frames: a page changed at once
  // reports its end before UIKit shows it. Then every change slides, and
  // UIKit keeps them apart itself. Other hosts have no such state, and
  // Android's first page never reports its transition.
  const settled = signal(hostPlatform !== 'ios');
  const reports = signal(0);
  let frame: number | undefined;
  const settleIn = (frames: number) => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = undefined;
      if (frames > 1) settleIn(frames - 1);
      else settled.set(true);
    });
  };
  effect(() => {
    props.stack.routes();
    if (reports() > 0 && !untracked(settled)) settleIn(SETTLE_FRAMES);
  });
  cleanup(() => {
    if (frame !== undefined) cancelAnimationFrame(frame);
  });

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

  return (
    <BaseNavStack state={props.stack} class="flex-1 self-stretch">
      {(route, index) => (
        <NavPage
          headerVisible={false}
          class="flex-1 bg-surface-window"
          animation={settled() ? 'default' : 'none'}
          onTransitionEnd={() => {
            if (!settled()) reports.set(reports() + 1);
          }}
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
}
