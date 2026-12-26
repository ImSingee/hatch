/**
 * In a page of the instance, the page's address: it says what is on screen,
 * so a reload, a bookmark and a shared link show it again, and the browser's
 * Back and Forward lead through what the user saw.
 *
 * NSH keeps the history's entries (`UrlScheme`): a page pushed over another
 * gets one of its own, and Back pops it. Here, another section or chat adds
 * an entry. Where the browser itself led to an entry, what shows there may
 * only correct that entry's address: a new entry would undo the step, and
 * Back would lead there again for ever.
 */
import { UrlScheme, cleanup, effect, untracked } from 'nsh';
import { linkTarget } from '../core/links';
import { browser } from '../host/browser';
import type { ScreenPath } from './ctx';

/** An App may change its route as often as it likes, and browsers refuse
 * more than about a hundred changes of the address in half a minute. */
const ROUTE_WRITE_MS = 400;

const pathOf = (url: string): string => {
  const { pathname, search, hash } = new URL(url);
  return `${pathname}${search}${hash}`;
};
const withoutRoute = (url: string) => url.split('#')[0];

/** `path` as an address, without a route too long for a link to carry. */
function addressOf(path: string, origin: string): string {
  const { href } = new URL(path, origin);
  return linkTarget(pathOf(href), origin) ? href : withoutRoute(href);
}

export type PageAddress = {
  /** What the page was opened at. */
  readonly first: string;
  /** Follows what is on screen, and the browser: `open` shows the page an
   * entry of the history names. */
  follow: (shown: () => ScreenPath, open: (path: string) => void) => void;
};

/** `null` outside a page of the instance. */
export function pageAddress(origin: string): PageAddress | null {
  const url = UrlScheme.url();
  if (!browser || !url || new URL(url).origin !== origin) return null;
  return {
    first: pathOf(url),
    follow(shown, open) {
      /** The browser led here, or the page has just loaded: until what that
       * changed is written. */
      let led = true;
      let ledEnds: ReturnType<typeof setTimeout> | undefined;
      let later: ReturnType<typeof setTimeout> | undefined;
      let queued = false;
      let writtenAt = 0;
      const write = () => {
        clearTimeout(later);
        const path = untracked(shown);
        if (path === undefined) return;
        clearTimeout(ledEnds);
        ledEnds = setTimeout(() => {
          led = false;
        }, 0);
        const from = UrlScheme.url() ?? '';
        const to = addressOf(path ?? '/', origin);
        if (to !== from) {
          const sameScreen = withoutRoute(to) === withoutRoute(from);
          const wait = writtenAt + ROUTE_WRITE_MS - Date.now();
          if (sameScreen && wait > 0) {
            later = setTimeout(write, wait);
            return;
          }
          writtenAt = Date.now();
          UrlScheme.setUrl(to, {
            history: led || sameScreen ? 'replace' : 'push',
          });
        }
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
      const leads = () => {
        clearTimeout(ledEnds);
        led = true;
      };
      effect(() => {
        shown();
        soon();
      });
      const show = ({ url: to }: { url: string }) => {
        leads();
        open(pathOf(to));
        soon();
      };
      cleanup(UrlScheme.on('change', show));
      cleanup(UrlScheme.on('open', show));
      // NSH pops a page for Back without a word about the address.
      cleanup(
        browser!.onHistoryStep(() => {
          leads();
          soon();
        }),
      );
      cleanup(() => {
        clearTimeout(ledEnds);
        clearTimeout(later);
      });
    },
  };
}
