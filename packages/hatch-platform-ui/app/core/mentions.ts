/**
 * The Apps a message mentions. On screen a mention is `@` and the App's name
 * in the text; the instance keeps it as a part of its own between the text
 * (`src/agent/composer-content.ts`), and gives the model the App's id and
 * slug with it.
 */
import type { JsonValue } from './types';
import { record } from './types';

/** A mention in a text: `@` and the name, from `start` on. */
export type AppMention = {
  id: string;
  name: string;
  slug: string;
  start: number;
};
export type MessageText = { text: string; mentions: AppMention[] };
/** What a waiting message keeps of its pictures and files; left out: all. */
export type PendingFiles = {
  images?: readonly { data: string; mimeType: string }[];
  attachmentIds?: readonly string[];
};
export type MessagePart =
  | { type: 'text'; text: string }
  | { type: 'app'; id: string; name: string; slug: string };

/** The most Apps one message mentions, as the instance takes them. */
export const MAX_MENTIONS = 32;

/** Stored parts as the text the user wrote. `complete` is false when a part
 * is none this UI knows: it could not be written back. */
export function readParts(
  content: readonly JsonValue[],
): MessageText & { complete: boolean } {
  let text = '';
  let complete = true;
  const mentions: AppMention[] = [];
  for (const part of content) {
    if (record(part) && part.type === 'text' && typeof part.text === 'string') {
      text += part.text;
    } else if (
      record(part) &&
      typeof part.id === 'string' &&
      typeof part.name === 'string'
    ) {
      const { id, name } = part;
      if (part.type === 'app' && typeof part.slug === 'string')
        mentions.push({ id, name, slug: part.slug, start: text.length });
      else complete = false;
      text += `@${name}`;
    } else {
      complete = false;
    }
  }
  return { ...trimmed({ text, mentions }), complete };
}

/** Without the white space around the text; the mentions move with it, and
 * one the text ends with stays whole (a name may end in white space). */
function trimmed({ text, mentions }: MessageText): MessageText {
  const cut = text.length - text.trimStart().length;
  const last = mentions.at(-1);
  const end = Math.max(
    cut,
    text.trimEnd().length,
    last ? last.start + last.name.length + 1 : 0,
  );
  return {
    text: text.slice(cut, end),
    mentions: mentions.map((mention) => ({
      ...mention,
      start: mention.start - cut,
    })),
  };
}

/** The parts of a message as the run and tray routes take them; none for
 * a message of files only. */
export function messageParts({ text, mentions }: MessageText): MessagePart[] {
  const parts: MessagePart[] = [];
  let at = 0;
  for (const { id, name, slug, start } of mentions) {
    if (start > at) parts.push({ type: 'text', text: text.slice(at, start) });
    parts.push({ type: 'app', id, name, slug });
    at = start + name.length + 1;
  }
  if (at < text.length) parts.push({ type: 'text', text: text.slice(at) });
  return parts;
}
