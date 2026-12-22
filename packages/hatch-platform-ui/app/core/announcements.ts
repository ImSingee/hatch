/**
 * Announcements of the central server as the UI shows them
 * (`docs/central-server-protocol.md`): which language of their text, and
 * which links open. Pure: no `nsh` import.
 */

/** `text` in the UI's language: the exact tag, else its base language, else
 * another region of it, else English. */
export function announcementText(
  text: Readonly<Record<string, string>>,
  locale: string,
): string {
  const tags = new Map(
    Object.entries(text).map(([tag, words]) => [tag.toLowerCase(), words]),
  );
  const wanted = locale.toLowerCase().replaceAll('_', '-');
  const base = wanted.split('-')[0] ?? wanted;
  const region = [...tags.keys()].find((tag) => tag.startsWith(`${base}-`));
  return (
    tags.get(wanted) ??
    tags.get(base) ??
    (region ? tags.get(region) : undefined) ??
    tags.get('en') ??
    ''
  );
}

/** Whether an announcement may open `url`: a web page and nothing else, in
 * printable ASCII, without a user name in front of the host (which can pass
 * for another site). The hosts check actions the same way. */
export function isWebLink(url: string): boolean {
  return (
    url.length <= 2048 &&
    /^[\x21-\x7e]+$/.test(url) &&
    /^https?:\/\/[^/?#@\\]+(?:[/?#][^\\]*)?$/i.test(url)
  );
}
