/** The page around the UI; `null` in a native app. */
import { platform } from 'nsh';
import { browserOf } from '../core/browser';
import type { Browser, Page } from '../core/browser';

/** NSH's player runs the UI's code in an empty frame of its own
 * (`about:blank`): the address, and the steps through it, are the page's
 * around that. */
export const browser: Browser | null =
  platform.os === 'web'
    ? browserOf((globalThis as unknown as { parent: Page }).parent)
    : null;
