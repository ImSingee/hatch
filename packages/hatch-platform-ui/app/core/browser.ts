/**
 * What the UI uses of the page it runs in on the web, where its code can
 * reach the page, and NSH has no module for. Pure: `host/browser.ts` holds
 * the one of the real page.
 */

/** What is used of the page's `window` (the UI has no DOM types). */
export type Page = {
  /** What its listeners are being told, while they are. */
  event?: { type: string };
  location: { href: string; assign: (url: string) => void; reload: () => void };
  document: {
    getElementById: (id: string) => { textContent: string | null } | null;
    createElement: (tag: 'textarea') => {
      value: string;
      style: { position: string; opacity: string };
      select: () => void;
      remove: () => void;
    };
    body: { append: (node: unknown) => void };
    execCommand: (command: 'copy') => boolean;
  };
  /** Browsers have it only over HTTPS and on localhost. */
  navigator: { clipboard?: { writeText: (text: string) => Promise<void> } };
  fetch: (
    url: string,
    init: { method: string; cache: 'no-store'; signal: unknown },
  ) => Promise<{ status: number }>;
  /** The page's own, as its `fetch` is. */
  AbortController: new () => { signal: unknown; abort: () => void };
  localStorage: {
    getItem: (key: string) => string | null;
    setItem: (key: string, value: string) => void;
  };
  /** Set by the page host (`clients/web/src/app-steps.ts`). */
  hatchAppSteps?: string[];
  /** `null` when the browser does not let it. */
  open: (url: string, target: '_blank') => unknown;
  addEventListener: (type: string, listener: PageListener) => void;
  removeEventListener: (type: string, listener: PageListener) => void;
};

type PageListener = (event: { preventDefault: () => void }) => void;

export type Browser = {
  /** Shows this page's address in the React UI instead, and remembers the
   * choice in this browser (`docs/web-ui.md`). */
  openClassic: () => void;
  /** An entry of this origin's `localStorage`, which the React UI shares:
   * NSH's `Storage` keeps its own apart. `null` where storage is off. */
  read: (key: string) => string | null;
  write: (key: string, value: string) => void;
  /** Whether the browser says right now that it made a step through the
   * history: NSH hears of one before `onHistoryStep`'s listeners do. */
  inHistoryStep: () => boolean;
  /** After each step through the history, by the user or the page. */
  onHistoryStep: (listener: () => void) => () => void;
  /** The routes the App of the address went through before the page was
   * loaded again, which have no entries of the history any more. Answers them
   * once. */
  takeAppSteps: () => string[];
  /** Has the browser ask the user before the page goes: its tab closed, a
   * reload, a link in the same tab. Answers how to stop. */
  askBeforeLeaving: () => () => void;
  /** Opens `url` in a tab of its own, so what is typed here stays. Only a
   * press may; whether the browser did. */
  openTab: (url: string) => boolean;
  /** Loads the page again. */
  reload: () => void;
  /** Whether the instance no longer has a file this page may still load: it
   * has another build since. `false` when it cannot be asked, or does not
   * answer in a few seconds: the user waits for this. */
  isOutdated: () => Promise<boolean>;
  /** Puts `text` on the clipboard; rejects when the browser does not let
   * it. */
  copy: (text: string) => Promise<void>;
};

/** How long to wait for what the instance says of its files. */
const ASK_FOR_MS = 3000;

/** The files a page may load later, as `nsh package` lists them in it. */
function laterFiles(page: Page): string[] {
  const { chunks, sides } = JSON.parse(
    page.document.getElementById('nsh-app')?.textContent ?? '{}',
  ) as {
    chunks?: Record<string, string>;
    sides?: Record<string, { url: string }>;
  };
  return [
    ...Object.values(chunks ?? {}),
    ...Object.values(sides ?? {}).map(({ url }) => url),
  ];
}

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
    inHistoryStep: () => page.event?.type === 'popstate',
    onHistoryStep(listener) {
      page.addEventListener('popstate', listener);
      return () => page.removeEventListener('popstate', listener);
    },
    takeAppSteps() {
      const steps = page.hatchAppSteps ?? [];
      page.hatchAppSteps = undefined;
      return steps;
    },
    askBeforeLeaving() {
      const ask: PageListener = (event) => event.preventDefault();
      page.addEventListener('beforeunload', ask);
      return () => page.removeEventListener('beforeunload', ask);
    },
    openTab: (url) => page.open(url, '_blank') !== null,
    reload: () => page.location.reload(),
    async copy(text) {
      const { clipboard } = page.navigator;
      if (clipboard) return clipboard.writeText(text);
      const { document } = page;
      const field = document.createElement('textarea');
      field.value = text;
      field.style.position = 'fixed';
      field.style.opacity = '0';
      document.body.append(field);
      try {
        field.select();
        if (!document.execCommand('copy')) throw new Error('not copied');
      } finally {
        field.remove();
      }
    },
    async isOutdated() {
      const asking = new page.AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const missing = laterFiles(page).map(async (url) => {
          const { status } = await page.fetch(url, {
            method: 'HEAD',
            cache: 'no-store',
            signal: asking.signal,
          });
          if (status !== 404) throw new Error(`${url}: ${status}`);
          return true;
        });
        // The first missing file is enough, whatever becomes of the others.
        return await Promise.race([
          Promise.any(missing),
          new Promise<false>((resolve) => {
            timer = setTimeout(() => resolve(false), ASK_FOR_MS);
          }),
        ]);
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
        // The next try needs the connections.
        asking.abort();
      }
    },
  };
}
