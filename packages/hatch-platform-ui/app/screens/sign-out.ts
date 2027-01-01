/** Signing out through the host (`hatch.host.session.signOut`), once the user
 * said so: from Me, and from the menu of a browser's menu bar. */
import { cleanup, signal } from 'nsh';
import { t } from 'nsh/i18n';
import { AlertDialog, Toast } from '@hatch/ui';
import type { HostApi } from '../host/api';
import { errorText } from './context';

/** After the host answers that it signed out, how long the UI waits for
 * its `session.changed` before it says it could not sign out. */
const SIGNED_OUT_WAIT_MS = 30_000;

/** `description`: what the user is asked before it, under "Sign out?"; `null`
 * does not ask, as the React UI. Call it while the screen is made. */
export function createSignOut(
  signOut: NonNullable<HostApi['signOut']>,
  description: (() => string) | null,
): { ask: () => Promise<void>; busy: () => boolean } {
  const controller = new AbortController();
  cleanup(() => controller.abort());
  const signingOut = signal(false);
  const ask = async () => {
    if (signingOut()) return;
    const sure =
      !description ||
      (await AlertDialog.confirm({
        title: t('me.signOutTitle'),
        description: description(),
        confirmLabel: t('me.signOut'),
        destructive: true,
      }));
    // Another user signed in while it asked: this screen is gone, and the
    // host's sign-out would end their session.
    if (!sure || controller.signal.aborted) return;
    signingOut.set(true);
    const failed = (description?: string) => {
      signingOut.set(false);
      Toast.error(t('me.signOutFailed'), description);
    };
    try {
      const answer = await signOut();
      if ('error' in answer) failed(answer.error.message || undefined);
      else if (!answer.signedOut) failed();
      // The host ends every App session and sends `session.changed` with
      // `null`: this goes with the rest of the signed-in screens. A host
      // that never does leaves the user where they were.
      else if (!controller.signal.aborted) {
        const timer = setTimeout(() => {
          if (!controller.signal.aborted) failed();
        }, SIGNED_OUT_WAIT_MS);
        controller.signal.addEventListener('abort', () => clearTimeout(timer));
      }
    } catch (error) {
      failed(errorText(error));
    }
  };
  return { ask, busy: signingOut };
}
