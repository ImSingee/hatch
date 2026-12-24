/**
 * For a shell UI that shows a host's view in a page that fills its pane
 * (`Page` with `scroll={false}`): an App's engine or a web page
 * (`@hatch/ui/surfaces`). Never used in an App.
 */
import { cleanup, context } from 'nsh';
import { look } from './env';

/** Told that the page holds such a view; returns how to say it is gone. */
export const HostedViewContext = context<(() => () => void) | null>(null);

/**
 * Says that the component calling this shows a host's view. On iOS the page
 * around it then leaves the keyboard no room while it shows: the keyboard
 * covers the view's end, and the view brings the field being edited into
 * sight itself, as it does with the whole screen. With room left as well,
 * an App's floating tab bar would rise over that field.
 *
 * Android keeps the room: `AppShell`'s bar is below the page there, never
 * over it, and a WebView before version 139 leaves a field under the
 * keyboard.
 */
export function holdsHostedView(): void {
  const hold = HostedViewContext();
  if (hold && look === 'ios') cleanup(hold());
}
