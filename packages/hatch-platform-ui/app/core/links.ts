/**
 * What a link in a chat may open, as the Mobile app decides it
 * (`externalUrl` in `mobile/src/core/surface-navigation.ts`).
 */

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
 * like), a web address with a user name or password, or the instance's
 * sign-in handoff. A relative link is on the instance.
 */
export function openableLink(value: string, origin: string): string | null {
  // Both origins as the URL standard writes them: `https://127.1` is the
  // instance at `https://127.0.0.1`.
  const instance = parse(`${origin}/`)?.origin;
  if (!instance || instance === 'null') return null;
  const url = parse(value.trim(), `${instance}/`);
  if (!url || !OPENABLE_SCHEMES.has(url.protocol)) return null;
  const web = url.protocol === 'https:' || url.protocol === 'http:';
  if (web && (url.username || url.password)) return null;
  const path = decodeAscii(url.pathname);
  if (decodeAscii(url.href) === null || path === null) return null;
  if (web && url.origin === instance) {
    // URL normalizes dot segments and backslashes after decoding as well.
    const normalized = parse(`${url.origin}${path}`)?.pathname;
    if (
      !normalized ||
      normalized === HANDOFF_PREFIX.slice(0, -1) ||
      normalized.startsWith(HANDOFF_PREFIX)
    )
      return null;
  }
  return url.href;
}
