/**
 * Where a file of an App may go and come from: the App's own webhook, and
 * nowhere else. The rules are those of `docs/media.md` ("Where the token
 * goes") for an upload, and `clients/phone-core/fixtures/media/addresses.json`
 * holds every client to them.
 */

const HEX = /^[0-9a-f]{2}$/i;

/**
 * Printable ASCII without the signs an address may not hold as they are,
 * every `%` an escape and none of a control character: what no URL parser
 * reads its own way.
 */
function isStrict(text: string): boolean {
  if (!/^[\x21-\x7e]*$/.test(text) || /["<>\\^`{|}#]/.test(text)) return false;
  return text
    .split('%')
    .slice(1)
    .every((rest) => {
      const code = rest.slice(0, 2);
      const value = Number.parseInt(code, 16);
      return HEX.test(code) && value >= 0x20 && value !== 0x7f;
    });
}

/** Decodes every escape once; a `%` that begins none stays. */
function decode(bytes: readonly number[]): number[] {
  const decoded: number[] = [];
  for (let at = 0; at < bytes.length; at++) {
    const code = String.fromCharCode(...bytes.slice(at + 1, at + 3));
    if (bytes[at] === 0x25 && HEX.test(code)) {
      decoded.push(Number.parseInt(code, 16));
      at += 2;
    } else decoded.push(bytes[at]);
  }
  return decoded;
}

/**
 * A path that begins with `/` and whose segments stay what they are however
 * often they are decoded: none is `.` or `..`, holds a slash, is not UTF-8 or
 * is empty, but for the last.
 */
function isClean(path: string): boolean {
  if (!path.startsWith('/')) return false;
  const segments = path.slice(1).split('/');
  return segments.every((segment, index) => {
    if (!segment) return index === segments.length - 1;
    let bytes = [...new TextEncoder().encode(segment)];
    for (;;) {
      let text: string;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(
          new Uint8Array(bytes),
        );
      } catch {
        // Bytes that are no text are read in more than one way.
        return false;
      }
      if (text === '.' || text === '..' || /[/\\]/.test(text)) return false;
      const decoded = decode(bytes);
      if (decoded.length === bytes.length) return true;
      bytes = decoded;
    }
  });
}

/** The address of `path` in the App's webhook; null when it is refused. */
export function webhookAddress(
  origin: string,
  appId: string,
  path: string,
): string | null {
  if (!isStrict(path) || !isClean(path.split('?', 1)[0])) return null;
  const webhook = `/api/app/${appId}/hook/`;
  const address = `${origin}${webhook.slice(0, -1)}${path}`;
  try {
    const url = new URL(address);
    // And once more as the browser reads it.
    return url.origin === origin && url.pathname.startsWith(webhook)
      ? url.href
      : null;
  } catch {
    return null;
  }
}

const MAX_LINK_BYTES = 8192;

/**
 * Whether an App may have the system open `url`: `http(s)` with a host and no
 * name or password before it, `mailto` and `tel`.
 * `clients/phone-core/fixtures/device/links.json` holds every client to it.
 */
export function isLink(url: string): boolean {
  if (url.length > MAX_LINK_BYTES || !/^[\x21-\x7e]+$/.test(url)) return false;
  if (/^(?:mailto|tel):./i.test(url)) return true;
  return /^https?:\/\/[^/?#\\@]+(?:[/?#]|$)/i.test(url) && URL.canParse(url);
}
