/**
 * An App's own steps in the tab's history, over a reload of the page. They
 * belong to its frame, and the page loaded again has another: the browser
 * still counts them, but Back does nothing on them. So the page says as it
 * goes where in the App they led. Loaded again, it passes them by at once,
 * and the UI writes entries of the page in their place
 * (`page-address.ts`).
 *
 * Needs the Navigation API. A browser that drops a frame's steps with the
 * frame has fewer entries after the reload: there is nothing to pass by.
 */
const KEPT = 'hatch.app-steps';

/** The UI writes an entry for each, which takes a moment. */
const MAX_ROUTES = 10;

type Kept = {
  /** The page's entry the steps were made over. */
  entry: string;
  /** How many entries the tab had. */
  entries: number;
  steps: number;
  /** Where the App was before each step, the first first. */
  routes: string[];
};

declare global {
  interface Window {
    /** Where the App of the address was before, for the UI to write. */
    hatchAppSteps?: string[];
  }
}

const entryNow = () => window.navigation?.currentEntry?.key ?? '';

export type AppSteps = {
  /** Follows the document a frame shows now. */
  follow(win: Window): void;
  dispose(): void;
};

/** `shown`: the frame of the App the address names, if one shows. */
export function followAppSteps(shown: () => Window | null): AppSteps {
  /** The page's entry each step was made over, and the frame that made it. */
  const madeOver = new Map<string, { entry: string; win: Window }>();
  const over = (step: string) => madeOver.get(step)?.entry;
  const keep = () => {
    sessionStorage.removeItem(KEPT);
    const entry = entryNow();
    const navigation = shown()?.navigation;
    const now = navigation?.currentEntry;
    if (!entry || !navigation || !now) return;
    const entries = navigation.entries();
    let first = now.index;
    while (first > 0 && over(entries[first].key) === entry) first -= 1;
    const steps = now.index - first;
    // Of another App beside it: whose step is whose, nobody can tell.
    const win = shown();
    const others = [...madeOver.values()].some(
      (step) => step.entry === entry && step.win !== win,
    );
    if (steps === 0 || others) return;
    const routes = entries
      .slice(first, now.index + 1)
      .map(({ url }) => new URL(url ?? '', location.href).hash.slice(1));
    const kept: Kept = {
      entry,
      entries: history.length,
      steps,
      // A step that changed no route would do nothing again.
      routes: routes
        .slice(0, -1)
        .filter((one, i) => one !== routes[i + 1])
        .slice(-MAX_ROUTES),
    };
    sessionStorage.setItem(KEPT, JSON.stringify(kept));
  };
  const leaving = () => {
    try {
      keep();
    } catch {
      // Storage is off or full, or the App went to another origin.
    }
  };
  addEventListener('pagehide', leaving);
  return {
    follow(win) {
      const { navigation } = win;
      navigation?.addEventListener('currententrychange', (event) => {
        const { navigationType } = event as Event & { navigationType?: string };
        const step = navigation.currentEntry?.key;
        if (navigationType === 'push' && step)
          madeOver.set(step, { entry: entryNow(), win });
      });
    },
    dispose: () => removeEventListener('pagehide', leaving),
  };
}

/** Passes the steps by, first thing in a page that was loaded again. */
export function passAppSteps(): void {
  let kept: Kept | null = null;
  try {
    kept = JSON.parse(sessionStorage.getItem(KEPT) ?? 'null') as Kept | null;
    sessionStorage.removeItem(KEPT);
  } catch {
    return;
  }
  const [navigation] = performance.getEntriesByType('navigation');
  if (
    !kept ||
    (navigation as PerformanceNavigationTiming | undefined)?.type !==
      'reload' ||
    kept.entry !== entryNow() ||
    kept.entries !== history.length
  )
    return;
  history.go(-kept.steps);
  // New entries would take the place of the pages Forward still leads to.
  if (!window.navigation?.canGoForward) window.hatchAppSteps = kept.routes;
}
