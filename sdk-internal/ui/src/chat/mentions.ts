/**
 * The rules of a composer's `@` mentions, apart from what draws them. The
 * field holds plain text, so a mention is a place in it: `@` and the name,
 * and what they stand for. Pure, so the tests can drive them without a
 * screen. Offsets are JavaScript's own (UTF-16), as NSH's `Input` counts.
 */

/** A mention as the text shows it. */
export const mentionText = (mention: { name: string }) => `@${mention.name}`;

/** Something a message can mention. */
export type MentionOption = {
  /** The App's id of it. */
  id: string;
  /** What the message shows after the `@`. */
  name: string;
  /** A short line under the name, which the search looks at too: a
   * path, a role. */
  detail?: string;
  /** Its picture; a monogram of the name without one. */
  src?: string;
};

/** A mention in a composer's text: `@` and the name, from `start` on. */
export type ComposerMention = { id: string; name: string; start: number };

const endOf = (mention: ComposerMention) =>
  mention.start + mentionText(mention).length;

/** The mentions that `text` still holds, in its order: a text the App set
 * itself (an emptied field) may hold none of them. */
export function mentionsIn<T extends ComposerMention>(
  text: string,
  mentions: readonly T[],
): T[] {
  const kept: T[] = [];
  for (const mention of [...mentions].sort((a, b) => a.start - b.start))
    if (
      mention.start >= (kept.length ? endOf(kept[kept.length - 1]) : 0) &&
      text.startsWith(mentionText(mention), mention.start)
    )
      kept.push(mention);
  return kept;
}

/** How many characters two texts start with alike. */
function commonStart(a: string, b: string): number {
  const most = Math.min(a.length, b.length);
  let count = 0;
  while (count < most && a[count] === b[count]) count += 1;
  return count;
}

/** How many characters two texts end with alike. */
function commonEnd(a: string, b: string): number {
  const most = Math.min(a.length, b.length);
  let count = 0;
  while (count < most && a[a.length - 1 - count] === b[b.length - 1 - count])
    count += 1;
  return count;
}

/** Where an edit from `before` to `after` left the caret: the end of what
 * it put in. */
export function caretAfterEdit(before: string, after: string): number {
  const start = commonStart(before, after);
  // A letter typed after its like is in the start as well as in the end.
  const end = Math.min(commonEnd(before, after), before.length - start);
  return Math.max(start, after.length - end);
}

/**
 * The mentions after the user changed the text: those before the change
 * stay, those after it move with it, and one the change went into is plain
 * text again.
 *
 * Where a text repeats itself, the two texts do not tell where the change
 * was: of two names alike, either may be the one deleted. A mention is kept
 * only where every such place leaves it, so a message never names an App
 * whose mention may be the one that went.
 */
export function moveMentions<T extends ComposerMention>(
  before: string,
  after: string,
  mentions: readonly T[],
): T[] {
  if (!mentions.length) return [];
  const shorter = Math.min(before.length, after.length);
  const last = commonStart(before, after);
  const same = commonEnd(before, after);
  const first = Math.min(last, shorter - same);
  const cut = before.length - first - Math.min(same, shorter - first);
  const moved = after.length - before.length;

  /** The mentions after a change at `at`, and whether it leaves each one
   * whole or takes it out whole. */
  const changedAt = (at: number) => {
    const kept: T[] = [];
    let clean = true;
    for (const mention of mentions)
      if (endOf(mention) <= at) kept.push(mention);
      else if (mention.start >= at + cut)
        kept.push({ ...mention, start: mention.start + moved });
      else if (mention.start < at || endOf(mention) > at + cut) clean = false;
    return { kept, clean };
  };

  const places = Array.from({ length: last - first + 1 }, (_, index) =>
    changedAt(first + index),
  );
  // A change through the middle of a name counts only if it must be one.
  const clean = places.filter((place) => place.clean);
  const [one, ...others] = (clean.length ? clean : places).map(
    (place) => place.kept,
  );
  return mentionsIn(
    after,
    one.filter((mention) =>
      others.every((kept) =>
        kept.some(
          ({ id, start }) => id === mention.id && start === mention.start,
        ),
      ),
    ),
  );
}

/** What is being looked up: the text from an `@` to the caret. */
export type MentionQuery = { start: number; end: number; query: string };

/**
 * The mention being written at the caret: from the last `@` on its line
 * that starts the line, follows a space or follows another mention. The
 * query may hold spaces, as names do.
 */
export function mentionQuery(
  text: string,
  caret: number,
  mentions: readonly ComposerMention[],
): MentionQuery | null {
  let from = text.lastIndexOf('\n', caret - 1) + 1;
  for (const mention of mentionsIn(text, mentions)) {
    // The caret is in or right after a mention: that one is done.
    if (mention.start < caret && caret <= endOf(mention)) return null;
    if (endOf(mention) <= caret) from = Math.max(from, endOf(mention));
  }
  for (let at = caret - 1; at >= from; at -= 1)
    if (text[at] === '@' && (at === from || /\s/.test(text[at - 1])))
      return { start: at, end: caret, query: text.slice(at + 1, caret) };
  return null;
}

/** The options whose name or detail holds the query, in their order. */
export function matchMentions(
  options: readonly MentionOption[],
  query: string,
): MentionOption[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [...options];
  return options.filter((option) =>
    [option.name, option.detail ?? ''].some((value) =>
      value.toLocaleLowerCase().includes(needle),
    ),
  );
}

/** A text without the white space around it, as a message is sent, and its
 * mentions there. A name that ends in white space keeps it: the text ends
 * with that mention whole. */
export function trimMentioned<T extends ComposerMention>(
  text: string,
  mentions: readonly T[],
): { text: string; mentions: T[] } {
  const kept = mentionsIn(text, mentions);
  const cut = text.length - text.trimStart().length;
  const end = Math.max(cut, text.trimEnd().length, ...kept.map(endOf));
  return {
    text: text.slice(cut, end),
    mentions: kept.map((mention) => ({
      ...mention,
      start: mention.start - cut,
    })),
  };
}

/** A text with its mentions, piece by piece: what a message carries. */
export function splitMentions(
  text: string,
  mentions: readonly ComposerMention[],
): Array<string | ComposerMention> {
  const pieces: Array<string | ComposerMention> = [];
  let at = 0;
  for (const mention of mentionsIn(text, mentions)) {
    if (mention.start > at) pieces.push(text.slice(at, mention.start));
    pieces.push(mention);
    at = endOf(mention);
  }
  if (at < text.length) pieces.push(text.slice(at));
  return pieces;
}

/** The text mentions something and says nothing else. */
export function onlyMentions(
  text: string,
  mentions: readonly ComposerMention[],
): boolean {
  const pieces = splitMentions(text, mentions);
  return (
    pieces.some((piece) => typeof piece !== 'string') &&
    pieces.every((piece) => typeof piece !== 'string' || !piece.trim())
  );
}
