/** What a `SearchPalette` offers for the words in its field. */
import type { IconData } from '../core/types';

export type SearchOption = {
  id: string;
  label: string;
  /** A line under the label, which is searched too. */
  detail?: string;
  /** Other words that find it, not shown. */
  keywords?: readonly string[];
} & (
  | { icon: IconData }
  | {
      /** Its picture, else a monogram on the colour of `id`. */
      src: string | null;
    }
);

export type SearchGroup = {
  label: string;
  options: readonly SearchOption[];
};

/** Lower case, letter by letter: a letter whose lower case is longer (`İ`)
 * stays, so that places in the text stay what they are. */
const fold = (text: string): string =>
  [...text]
    .map((letter) => {
      const lower = letter.toLowerCase();
      return lower.length === letter.length ? lower : letter;
    })
    .join('');

const wordsOf = (query: string): string[] =>
  fold(query)
    .split(/\s+/)
    .filter((word) => word !== '');

/**
 * The options that have every word of `query` in their label, detail or
 * keywords: in each group those with all of them in the label first, else in
 * the order given. So are the groups: those with such a label first. A group
 * without any option is left out. No words: everything.
 */
export function searchGroups(
  groups: readonly SearchGroup[],
  query: string,
): SearchGroup[] {
  const words = wordsOf(query);
  const byName: SearchGroup[] = [];
  const byOther: SearchGroup[] = [];
  for (const { label, options } of groups) {
    const named: SearchOption[] = [];
    const others: SearchOption[] = [];
    for (const option of options) {
      const name = fold(option.label);
      const all = fold(
        [option.label, option.detail ?? '', ...(option.keywords ?? [])].join(
          '\n',
        ),
      );
      if (words.every((word) => name.includes(word))) named.push(option);
      else if (words.every((word) => all.includes(word))) others.push(option);
    }
    const found = { label, options: [...named, ...others] };
    if (named.length > 0) byName.push(found);
    else if (others.length > 0) byOther.push(found);
  }
  return [...byName, ...byOther];
}

/** `text` cut where the words of `query` are in it. */
export function searchHits(
  text: string,
  query: string,
): { text: string; hit: boolean }[] {
  const folded = fold(text);
  const hit = Array.from({ length: text.length }, () => false);
  for (const word of wordsOf(query))
    for (
      let at = folded.indexOf(word);
      at !== -1;
      at = folded.indexOf(word, at + 1)
    )
      hit.fill(true, at, at + word.length);
  const parts: { text: string; hit: boolean }[] = [];
  for (let at = 0; at < text.length; at += 1) {
    const last = parts.at(-1);
    if (last && last.hit === hit[at]) last.text += text[at];
    else parts.push({ text: text[at], hit: hit[at] });
  }
  return parts;
}
