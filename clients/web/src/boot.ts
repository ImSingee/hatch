/** The page's first script, before its first paint: the last theme, the
 * language, the steps of an App to pass by, the files to ask for at once, what shows until the UI does, and
 * where the way back to the React UI leads. */
import { firstScreens } from '../../../packages/hatch-platform-ui/app/core/first-screens';
import { readLocale } from '../../../src/i18n/locale';
import { passAppSteps } from './app-steps';
import type { EarlyFiles } from './early-files';
import { drawFirstPaint, readFirstPaint } from './first-paint';
import { start } from './start';

/** Written by the build (`scripts/build-platform-ui-web.ts`). */
declare const __EARLY_FILES__: EarlyFiles;

passAppSteps();
const paint = readFirstPaint();
if (paint) {
  drawFirstPaint(paint);
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', paint.background);
}
document.documentElement.lang = readLocale();

start(__EARLY_FILES__, firstScreens(location.href));

// The link alone drops the rest of the address.
document.addEventListener('click', (event) => {
  const link = (event.target as Element | null)?.closest?.('#classic');
  if (!(link instanceof HTMLAnchorElement)) return;
  const to = new URL(location.href);
  to.searchParams.set('web-ui', 'react');
  link.href = to.href;
});
