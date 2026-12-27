/**
 * What the UI uses of the page it runs in on the web, where its code can
 * reach the page, and NSH has no module for. Pure: `host/browser.ts` holds
 * the one of the real page.
 */

/** What is used of the page's `window` (the UI has no DOM types). */
export type Page = {
  location: { href: string; assign: (url: string) => void };
  localStorage: {
    getItem: (key: string) => string | null;
    setItem: (key: string, value: string) => void;
  };
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
};

export type Browser = {
  /** Shows this page's address in the React UI instead, and remembers the
   * choice in this browser (`docs/web-ui.md`). */
  openClassic: () => void;
  /** An entry of this origin's `localStorage`, which the React UI shares:
   * NSH's `Storage` keeps its own apart. `null` where storage is off. */
  read: (key: string) => string | null;
  write: (key: string, value: string) => void;
  /** After each step through the history, by the user or the page. */
  onHistoryStep: (listener: () => void) => () => void;
};

export function browserOf(page: Page): Browser {
  return {
    openClassic() {
      const to = new URL(page.location.href);
      to.searchParams.set('web-ui', 'react');
      page.location.assign(to.href);
    },
    read(key) {
      try {
        return page.localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    write(key, value) {
      try {
        page.localStorage.setItem(key, value);
      } catch {
        // Off, or full: the choice lasts as long as the page.
      }
    },
    onHistoryStep(listener) {
      page.addEventListener('popstate', listener);
      return () => page.removeEventListener('popstate', listener);
    },
  };
}
