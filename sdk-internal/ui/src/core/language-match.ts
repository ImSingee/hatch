/**
 * Which of an App's translations a preferred language means. NSH finds a
 * translation by the tag and what is left of it without its last parts
 * (`zh-Hans-CN`, `zh-Hans`, `zh`), so `zh-CN` is never found from
 * `zh-Hans-CN`, as iOS and Android write Simplified Chinese, and the App
 * would show English. Pure: no `nsh` import.
 */

type Tag = { language: string; script?: string; region?: string };

/** Where Chinese without a script is written in Traditional characters. */
const TRADITIONAL = new Set(['tw', 'hk', 'mo']);

const normal = (tag: string) => tag.toLowerCase().replaceAll('_', '-');

function readTag(tag: string): Tag {
  const [language = '', ...rest] = normal(tag).split('-');
  // Past a single letter come extensions (`-u-nu-latn`).
  const end = rest.findIndex((part) => part.length === 1);
  const parts = end < 0 ? rest : rest.slice(0, end);
  const region = parts.find((part) => /^(?:[a-z]{2}|\d{3})$/.test(part));
  const script = parts.find((part) => /^[a-z]{4}$/.test(part));
  if (script || language !== 'zh') return { language, script, region };
  return {
    language,
    script: TRADITIONAL.has(region ?? '') ? 'hant' : 'hans',
    region,
  };
}

/** Whether NSH finds a translation for `tag` by itself. */
function found(tag: string, available: ReadonlySet<string>): boolean {
  const parts = normal(tag).split('-');
  for (let length = parts.length; length > 0; length--)
    if (available.has(parts.slice(0, length).join('-'))) return true;
  return false;
}

/** The translation that `tag` means and NSH does not find: the same
 * language and script, in the same region. Chinese in the same script reads
 * the same in every region, so there any will do. */
function meant(tag: string, available: readonly string[]): string | null {
  const wanted = readTag(tag);
  const same = available
    .map((name) => ({ name, ...readTag(name) }))
    .filter(
      (have) =>
        have.language === wanted.language &&
        (!have.script || !wanted.script || have.script === wanted.script),
    )
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  return (
    (
      same.find((have) => have.region === wanted.region) ??
      same.find((have) => !have.region || wanted.language === 'zh') ??
      null
    )?.name ?? null
  );
}

/**
 * The translation to show for `languages` (most preferred first) where NSH
 * would miss it; `null` where NSH picks the right one, or there is none.
 */
export function missedTranslation(
  languages: readonly string[],
  available: readonly string[],
): string | null {
  const names = new Set(available.map(normal));
  for (const language of languages) {
    if (found(language, names)) return null;
    const name = meant(language, available);
    if (name) return name;
  }
  return null;
}

/**
 * The language of `languages` NSH shows a translation of, where `locale`
 * names another language, or the same one in another script; `null` where
 * they agree or NSH finds none. Dates and numbers follow `locale`, which on
 * iOS is always a language the host app itself is translated into: an App
 * in Italian inside Hatch would write its dates in English.
 */
export function languageBesideLocale(
  languages: readonly string[],
  locale: string,
  available: readonly string[],
): string | null {
  const names = new Set(available.map(normal));
  const shows = languages.find((language) => found(language, names));
  if (shows === undefined) return null;
  const [shown, given] = [readTag(shows), readTag(locale)];
  const agree =
    shown.language === given.language &&
    (!shown.script || !given.script || shown.script === given.script);
  return agree ? null : shows;
}
