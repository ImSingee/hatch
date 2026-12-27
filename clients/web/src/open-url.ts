/** `url.open`: links that leave the platform UI, and downloads. */
import { pagePlace } from '../../../packages/hatch-platform-ui/app/core/pages';
import type {
  UrlOpenRequest,
  UrlOpenResponse,
} from '../../../packages/hatch-platform-ui/app/host/contract';

/** Follows `href` as a click on a link would. */
function click(href: string, set?: (link: HTMLAnchorElement) => void): void {
  const link = document.createElement('a');
  link.href = href;
  set?.(link);
  link.click();
}

/** Follows `href` in a tab of its own, or answers that the browser would not
 * let it: a tab opens only while a press is fresh, and with `noopener` the
 * browser does not say whether it did. */
function openTab(href: string): UrlOpenResponse {
  if (navigator.userActivation && !navigator.userActivation.isActive)
    return { opened: false };
  // Not `window.open`: for a link another program takes, Firefox leaves the
  // tab of that one behind, empty.
  click(href, (link) => {
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  });
  return { opened: true };
}

const withoutFragment = (href: string) => href.split('#')[0];

export function openUrl(
  { url, mode }: UrlOpenRequest,
  /** The address the instance answered with this page. */
  loadedFrom: string,
): UrlOpenResponse {
  const { protocol, href } = new URL(url);
  const place = pagePlace(url, location.origin);
  if (mode === 'download') {
    if (place !== 'download')
      throw new Error('Only a file of this instance downloads.');
    click(href, (link) => {
      link.download = '';
    });
    return { opened: true };
  }
  switch (protocol) {
    case 'mailto:':
    case 'tel:':
      // Also these: a web page may take them, such as a web mail, and this
      // page would go for it.
      return openTab(href);
    case 'http:':
    case 'https:':
      break;
    default:
      throw new Error(`${protocol} links do not open.`);
  }
  // A page of the platform that this UI has no screen for.
  if (place === 'page' || place === 'screen' || place === 'signIn') {
    // It would only bring this UI again, which would ask again, for ever.
    if (withoutFragment(href) === withoutFragment(loadedFrom))
      return { opened: false };
    location.assign(href);
    return { opened: true };
  }
  return openTab(href);
}
