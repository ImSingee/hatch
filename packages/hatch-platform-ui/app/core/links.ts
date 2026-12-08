/**
 * What a link in a chat may open, as the Mobile app decides it
 * (`externalUrl` in `mobile/src/core/surface-navigation.ts`), and where a
 * notification's link goes.
 */
import {
  hatchLinkPath,
  isDeepLink,
  linkFragment,
  linkPathSegments,
  parseHatchLink,
} from './shared/deep-link.gen';

/** Schemes a link may open: web pages, mail and calls. */
const OPENABLE_SCHEMES = new Set(['https:', 'http:', 'mailto:', 'tel:']);
/** Where a browser takes a sign-in handoff: its address is a credential. */
const HANDOFF_PREFIX = '/api/auth/handoffs/';

/** `value` with ASCII percent escapes decoded, up to four times; `null`
 * when escapes remain, as an address that hides its path. */
function decodeAscii(value: string): string | null {
  let text = value;
  for (let depth = 0; depth < 4; depth++) {
    const decoded = text.replace(/%([0-7][0-9a-f])/gi, (_escape, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
    if (decoded === text) return text;
    text = decoded;
  }
  return /%[0-7][0-9a-f]/i.test(text) ? null : text;
}

/** The machine a web address names, whatever the scheme and port: the
 * name without trailing dots (`host.` is `host`), and an IPv4-mapped IPv6
 * address (`[::ffff:7f00:1]`) as its IPv4 one. URL has already written
 * other IP spellings one way. */
function hostIdentity(url: URL): string {
  const host = url.hostname.replace(/\.+$/, '');
  const mapped = /^\[::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/.exec(host);
  if (!mapped) return host;
  const [high, low] = [mapped[1], mapped[2]].map((part) =>
    Number.parseInt(part, 16),
  );
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

function parse(value: string, base?: string): URL | null {
  try {
    return new URL(value, base);
  } catch {
    return null;
  }
}

/**
 * The address the host may open for a link in a chat, or `null` when it
 * must not open: another scheme (`javascript:`, `data:`, `file:` and the
 * like), a web address with a user name or password, or the sign-in
 * handoff on the instance's machine, over either web scheme and any port,
 * in any case and with empty path segments.
 * A relative link is on the instance.
 */
export function openableLink(value: string, origin: string): string | null {
  // Both addresses as the URL standard writes them: `https://127.1` is the
  // instance at `https://127.0.0.1`.
  const base = parse(`${origin}/`);
  const instance = base?.origin;
  if (!base || !instance || instance === 'null') return null;
  const url = parse(value.trim(), `${instance}/`);
  if (!url || !OPENABLE_SCHEMES.has(url.protocol)) return null;
  const web = url.protocol === 'https:' || url.protocol === 'http:';
  if (web && (url.username || url.password)) return null;
  const path = decodeAscii(url.pathname);
  if (decodeAscii(url.href) === null || path === null) return null;
  if (web && hostIdentity(url) === hostIdentity(base)) {
    // URL normalizes dot segments and backslashes after decoding as well;
    // the instance's routes match any case and empty segments.
    const normalized = parse(`${url.origin}${path}`)
      ?.pathname.replace(/\/{2,}/g, '/')
      .toLowerCase();
    if (
      !normalized ||
      normalized === HANDOFF_PREFIX.slice(0, -1) ||
      normalized.startsWith(HANDOFF_PREFIX)
    )
      return null;
  }
  return url.href;
}

/** Where a notification's link goes: an App, another notification, or an
 * address the host opens. */
export type NotificationLink =
  | { kind: 'app'; slug: string; route: string }
  | { kind: 'notification'; id: string }
  | { kind: 'url'; url: string };

/** The page a path on the instance names, as the Mobile app reads it
 * (`/app/<slug>`, `/notifications/log/<id>`); `null` for any other. */
function instancePage(
  segments: readonly string[],
  hash: string,
): NotificationLink | null {
  if (segments[0] === 'app' && segments.length === 2 && segments[1])
    return { kind: 'app', slug: segments[1], route: hash };
  if (
    segments.length === 3 &&
    segments[0] === 'notifications' &&
    segments[1] === 'log' &&
    segments[2]
  )
    return { kind: 'notification', id: segments[2] };
  return null;
}

/**
 * What a notification's link (its own, or one in its content) opens, as
 * the Mobile app decides it (`notificationUrlAction`): an App or a
 * notification on this instance opens here, by a `hatch:` link or by its
 * address; another page of a `hatch:` link opens on the instance it names;
 * any other link opens outside as `openableLink` allows. `null`: it must
 * not open.
 */
export function notificationLink(
  value: string,
  origin: string,
): NotificationLink | null {
  const base = parse(`${origin}/`);
  if (!base) return null;
  if (isDeepLink(value)) {
    const link = parseHatchLink(value, {
      allowLoopbackHttp: base.protocol === 'http:',
    });
    if (!link) return null;
    const instance = link.instance ?? base.origin;
    if (instance === base.origin) {
      const page = instancePage(link.segments, link.hash ?? '');
      if (page) return page;
    }
    const url = openableLink(
      new URL(hatchLinkPath(link), instance).href,
      instance,
    );
    return url ? { kind: 'url', url } : null;
  }
  const url = openableLink(value, origin);
  if (!url) return null;
  const parsed = parse(url);
  if (parsed && parsed.origin === base.origin) {
    // Read as a `hatch:` link's path is: an encoded slash or dot segment
    // names no page here, and the address opens outside as it is.
    const segments = linkPathSegments(parsed.pathname);
    const hash = linkFragment(parsed.hash.slice(1));
    const page =
      segments && hash !== null ? instancePage(segments, hash ?? '') : null;
    if (page) return page;
  }
  return { kind: 'url', url };
}
