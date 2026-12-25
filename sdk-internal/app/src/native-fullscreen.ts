// @ts-self-types="./native-fullscreen.d.ts"
/**
 * @hatch/app/native/fullscreen — the whole screen for an App that holds the
 * native capability `fullscreen`: without the shell around it or the
 * system's bars.
 */
import { host } from 'nsh';
import { native } from './native.js';

const FULLSCREEN = 'fullscreen';

/**
 * Check `native.supports('fullscreen')` first. The user can always leave (on
 * Android by going back and on a Mac by pressing Esc, neither of which the App
 * hears of), and the shell leaves by itself, for example when a phone's client
 * goes to the background: follow `onChange` instead of remembering what was
 * asked for.
 */
export const fullscreen = {
  /**
   * Enters full screen and resolves once the App fills the screen. Call it
   * as the user presses something in the App. Fails with a `HostCallError`,
   * whose `code` says why: `needs_touch` (they did not touch the App in the
   * last five seconds, or not since they last left its full screen; while a
   * screen reader runs, only: it ended less than five seconds ago),
   * `not_in_front` (the App is not on screen, or a dialog of the system is
   * over it, on a phone any dialog) or `failed` (the system did not make the
   * change, or full screen ended before it was complete). `onChange` hears of
   * it first.
   */
  async enter(): Promise<void> {
    await native.call(FULLSCREEN, 'enter');
  },

  /** Leaves full screen. No error when the App is not in it. */
  async exit(): Promise<void> {
    await native.call(FULLSCREEN, 'exit');
  },

  /** The App entered or left full screen, whoever ended it. */
  onChange(listener: (active: boolean) => void): () => void {
    return host.on('hatch.fullscreen', (payload) => {
      const active = (payload as { active?: unknown } | null)?.active;
      if (typeof active === 'boolean') listener(active);
    });
  },
};
