/** The page's first script, before its first paint: the last theme, the
 * language, and where the way back to the React UI leads. */
import { readLocale } from '../../../src/i18n/locale';
import { drawFirstPaint, readFirstPaint } from './first-paint';

const paint = readFirstPaint();
if (paint) {
  drawFirstPaint(paint);
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', paint.background);
}
document.documentElement.lang = readLocale();

// The link alone drops the rest of the address.
document.addEventListener('click', (event) => {
  const link = (event.target as Element | null)?.closest?.('#classic');
  if (!(link instanceof HTMLAnchorElement)) return;
  const to = new URL(location.href);
  to.searchParams.set('web-ui', 'react');
  link.href = to.href;
});
