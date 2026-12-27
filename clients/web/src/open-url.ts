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

/** The frame that links for another program load in. */
const HANDS_OVER = 'hatch-hands-over';

/** Follows a link another program takes, in a frame of its own: the page
 * stays, but Chromium would ask as if it went while the UI holds something
 * unsaved. */
function handOver(href: string): void {
  if (!document.querySelector(`iframe[name="${HANDS_OVER}"]`)) {
    const frame = document.createElement('iframe');
    frame.name = HANDS_OVER;
    frame.hidden = true;
    document.body.append(frame);
  }
  click(href, (link) => {
    link.target = HANDS_OVER;
  });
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
      handOver(href);
      return { opened: true };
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
  // A browser opens a tab only while a press is fresh, and with `noopener`
  // it does not say whether it did.
  if (navigator.userActivation && !navigator.userActivation.isActive)
    return { opened: false };
  window.open(href, '_blank', 'noopener,noreferrer');
  return { opened: true };
}
