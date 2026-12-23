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
  return Math.max(start, after.length - commonEnd(before, after));
}

/**
 * The mentions after the user changed the text: those before the change
 * stay, those after it move with it, and one the change went into is plain
 * text again.
 */
export function moveMentions<T extends ComposerMention>(
  before: string,
  after: string,
  mentions: readonly T[],
): T[] {
  const start = commonStart(before, after);
  const end = before.length - commonEnd(before, after);
  const moved = after.length - before.length;
  return mentionsIn(
    after,
    mentions.flatMap((mention) =>
      endOf(mention) <= start
        ? [mention]
        : mention.start >= end
          ? [{ ...mention, start: mention.start + moved }]
          : [],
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

/** The mentions of `text` without the white space around it, as a message
 * is sent. */
export function trimMentions<T extends ComposerMention>(
  text: string,
  mentions: readonly T[],
): T[] {
  const cut = text.length - text.trimStart().length;
  return mentionsIn(
    text.trim(),
    mentionsIn(text, mentions).map((mention) => ({
      ...mention,
      start: mention.start - cut,
    })),
  );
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
