/**
 * What would be lost with the page in a browser: a message not sent yet, a
 * dashboard's unsaved changes. While there is any, the browser asks the user
 * before the page goes (its tab closed, a reload, a link in the same tab).
 */
import { cleanup, computed, effect, signal, untracked } from 'nsh';
import type { Browser } from '../core/browser';

/** `browser`: the page's, `null` in an app, which stays. */
export function createLeaving(browser: Browser | null) {
  const holders = signal<readonly (() => boolean)[]>([]);
  const holds = computed(() => holders().some((holder) => holder()));
  if (browser)
    effect(() => {
      // Only while it matters: some browsers keep no page that asks for the
      // way back.
      if (holds()) cleanup(browser.askBeforeLeaving());
    });

  return {
    /** While `unsaved` answers true, the calling screen would lose something
     * with the page. */
    holds(unsaved: () => boolean): void {
      holders.set([...untracked(holders), unsaved]);
      cleanup(() =>
        holders.set(untracked(holders).filter((holder) => holder !== unsaved)),
      );
    },
  };
}
