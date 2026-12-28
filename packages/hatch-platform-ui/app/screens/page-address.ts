/**
 * In a page of the instance, the page's address: it says what is on screen,
 * so a reload, a bookmark and a shared link show it again, and the browser's
 * Back and Forward lead through what the user saw.
 *
 * NSH keeps the history's entries (`UrlScheme`): a page pushed over another
 * gets one of its own, and Back pops it. Here, another section or chat adds
 * an entry. Where the browser itself led to an entry, what shows there may
 * only correct that entry's address: a new entry would undo the step, and
 * Back would lead there again for ever. A page may lie over a section the
 * user never was in (a run opened from a chat lies over the App list): Back
 * from it leads to what the entry names, not to that section.
 */
import { UrlScheme, cleanup, effect, untracked } from 'nsh';
import { linkTarget } from '../core/links';
import { screenPath } from '../core/pages';
import { browser } from '../host/browser';
import type { ScreenPath } from './ctx';

/** An App may change its route as often as it likes, and browsers refuse
 * more than about a hundred changes of the address in half a minute. */
const ROUTE_WRITE_MS = 400;

/** Within this after a step through the history, what shows is what the step
 * led to: a page Back takes away slides out for 300 ms where the pages do,
 * and only then the UI drops it. */
const STEP_MS = 500;

/** How long NSH may take to name the entry Back led to (`change`), once the
 * page there is gone: it waits 1500 ms for that at most. */
const NAMED_MS = 2000;

const withoutRoute = (url: string) => url.split('#')[0];

/** `path` as an address, without a route too long for a link to carry. */
function addressOf(path: string, origin: string): string {
  const { href } = new URL(path, origin);
  return linkTarget(screenPath(href), origin) ? href : withoutRoute(href);
}

/** Whether `to` is what looking for the page at `from` cannot end in: a page
 * of another section, or another chat. */
function leaves(from: string, to: string, origin: string): boolean {
  const [was, is] = [from, to].map((url) =>
    linkTarget(screenPath(url), origin),
  );
  const section = (target: typeof was) =>
    target?.kind === 'app' ||
    target?.kind === 'appDetails' ||
    target?.kind === 'appTasks' ||
    target?.kind === 'executions'
      ? 'apps'
      : target?.kind;
  if (section(was) !== section(is)) return true;
  return (
    was?.kind === 'agent' &&
    is?.kind === 'agent' &&
    is.chatId !== undefined &&
    is.chatId !== was.chatId
  );
}

export type PageAddress = {
  /** What the page was opened at. */
  readonly first: string;
  /** Follows what is on screen, and the browser: `open` shows the page an
   * entry of the history names, `within` when only the route differs from
   * the page that shows. */
  follow: (
    shown: () => ScreenPath,
    open: (path: string, within: boolean) => void,
  ) => void;
};

/** The path of a page that is known, `/` where nothing has one. */
const pathOf = (page: Exclude<ScreenPath, undefined>): string =>
  typeof page === 'string' ? page : (page?.path ?? '/');

/** `null` outside a page of the instance. */
export function pageAddress(origin: string): PageAddress | null {
  const url = UrlScheme.url();
  if (!browser || !url || new URL(url).origin !== origin) return null;
  return {
    first: screenPath(url),
    follow(shown, open) {
      /** The browser led here, or the page has just loaded: until what that
       * changed is written. */
      let led = true;
      /** What it led to is still looked for; the user may leave meanwhile. */
      let looking = false;
      /** It was a step, and nothing is opened for it yet. */
      let stepped = false;
      /** What showed last, as an address. */
      let last = '';
      let ledEnds: ReturnType<typeof setTimeout> | undefined;
      /** When the browser last led somewhere. */
      let steppedAt = 0;
      /** What shows changed with that step, not some time after it. */
      let atOnce = false;
      /** What shows changed while NSH heard of the step that is being told. */
      let inStep = false;
      let later: ReturnType<typeof setTimeout> | undefined;
      let queued = false;
      let writtenAt = 0;
      /** The page the address names, where its path may change. */
      let named: string | null = null;
      const write = () => {
        clearTimeout(later);
        const page = untracked(shown);
        if (page === undefined) {
          looking = led;
          return;
        }
        const from = UrlScheme.url() ?? '';
        const to = addressOf(pathOf(page), origin);
        const away = leaves(from, to, origin);
        if (led && stepped && away && !leaves(last, to, origin)) {
          // Back took a page away, and what lay under it is not where the
          // user was. NSH says so next, unless an address is set.
          later = setTimeout(
            () => {
              led = false;
              write();
            },
            Math.max(0, steppedAt + NAMED_MS - Date.now()),
          );
          return;
        }
        last = to;
        // Once it shows what the entry names, the next step is the user's.
        clearTimeout(ledEnds);
        ledEnds = setTimeout(
          () => {
            led = false;
          },
          atOnce && to === from
            ? 0
            : Math.max(0, steppedAt + STEP_MS - Date.now()),
        );
        const of = page !== null && typeof page === 'object' ? page.of : null;
        if (to !== from) {
          const sameScreen =
            withoutRoute(to) === withoutRoute(from) ||
            (of !== null && of === named);
          const wait = writtenAt + ROUTE_WRITE_MS - Date.now();
          if (sameScreen && wait > 0) {
            later = setTimeout(write, wait);
            return;
          }
          writtenAt = Date.now();
          // In another section, the user went on after the step.
          const corrects = led && !((looking || stepped) && away);
          UrlScheme.setUrl(to, {
            history: corrects || sameScreen ? 'replace' : 'push',
          });
        }
        looking = false;
        named = of;
      };
      /** Once everything a step changes has changed, and before NSH adds the
       * entry of a page pushed with it: both then share that one. */
      const soon = () => {
        if (queued) return;
        queued = true;
        void Promise.resolve().then(() => {
          queued = false;
          write();
        });
      };
      const leads = (byStep: boolean) => {
        clearTimeout(ledEnds);
        led = true;
        stepped = byStep;
        looking = false;
        atOnce = false;
        steppedAt = Date.now();
      };
      effect(() => {
        shown();
        if (browser!.inHistoryStep()) {
          leads(true);
          inStep = true;
        }
        soon();
      });
      const show = (to: string, within: boolean) => {
        leads(false);
        open(screenPath(to), within);
        soon();
      };
      cleanup(
        UrlScheme.on('change', ({ url: to }) => {
          const page = untracked(shown);
          const { href } = new URL(to);
          const now =
            page === undefined ? null : addressOf(pathOf(page), origin);
          if (now === href) {
            // Back uncovered the page itself: to open it would make it anew,
            // without the pages under it.
            return;
          }
          show(to, now !== null && withoutRoute(now) === withoutRoute(href));
        }),
      );
      cleanup(UrlScheme.on('open', ({ url: to }) => show(to, false)));
      // NSH pops a page for Back without a word about the address.
      cleanup(
        browser!.onHistoryStep(() => {
          // The user asked for another page, which is still looked for: NSH
          // took away those it takes the place of. If it was Back instead,
          // NSH says next what that led to.
          if (!led && untracked(shown) === undefined) return;
          leads(true);
          atOnce = inStep;
          inStep = false;
          // Else what it leads to is still on its way, and is written then.
          clearTimeout(later);
          later = setTimeout(write, atOnce ? 0 : STEP_MS);
        }),
      );
      cleanup(() => {
        clearTimeout(ledEnds);
        clearTimeout(later);
      });
    },
  };
}
