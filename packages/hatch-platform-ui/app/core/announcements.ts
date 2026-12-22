/**
 * Announcements of the central server as the UI shows them
 * (`docs/central-server-protocol.md`): which language of their text, and
 * which links open. Pure: no `nsh` import.
 */

/** What a language tag says, for matching: `zh-Hant-TW` as iOS writes it is
 * `zh-TW` as an announcement does. */
type Tag = { tag: string; language: string; script?: string; region?: string };

function readTag(written: string): Tag {
  const tag = written.toLowerCase().replaceAll('_', '-');
  const [language = '', ...rest] = tag.split('-');
  // Past a single letter come extensions (`-u-nu-latn`).
  const end = rest.findIndex((part) => part.length === 1);
  const parts = end < 0 ? rest : rest.slice(0, end);
  const region = parts.find((part) => /^(?:[a-z]{2}|\d{3})$/.test(part));
  const script = parts.find((part) => /^[a-z]{4}$/.test(part));
  return {
    tag,
    language,
    region,
    script:
      script ??
      (language === 'zh'
        ? ['tw', 'hk', 'mo'].includes(region ?? '')
          ? 'hant'
          : 'hans'
        : undefined),
  };
}

/** How far `have` is from `wanted`, of the same language; 4: in another
 * script. */
function distance(wanted: Tag, have: Tag): number {
  if (wanted.tag === have.tag) return 0;
  if (wanted.script && have.script && wanted.script !== have.script) return 4;
  if (wanted.region === have.region) return 1;
  return have.region ? 3 : 2;
}

/** `text` in the first of `languages` (most preferred first) it has: the
 * exact tag, else the same region, else the language without one, else
 * another region of it. Else in another script of one of them, else in
 * English. Never by the order of its keys. */
export function announcementText(
  text: Readonly<Record<string, string>>,
  languages: readonly string[],
): string {
  const have = Object.keys(text)
    .sort()
    .map((key) => ({ key, ...readTag(key) }));
  const wanted = languages.map(readTag);
  for (const furthest of [3, 4]) {
    for (const want of wanted) {
      const [best] = have
        .filter(({ language }) => language === want.language)
        .map((one) => ({ key: one.key, far: distance(want, one) }))
        .filter(({ far }) => far <= furthest)
        .sort((a, b) => a.far - b.far);
      if (best) return text[best.key] ?? '';
    }
  }
  return text.en ?? '';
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
