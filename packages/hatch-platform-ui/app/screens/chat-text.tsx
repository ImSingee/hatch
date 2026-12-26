/**
 * Hands what a chat says to a host that finds and copies the text of rows
 * that are not on screen (`chat.text`; `rowText` says what goes).
 */
import { batch, cleanup, effect, locale, signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { isGrowing, rowText } from '../core/chat-text';
import type { ChatWords } from '../core/chat-text';
import type { ChatItem } from '../core/transcript';
import type { HostApi } from '../host/api';
import type { ChatState } from './chat-state';

/** How often a chat that changes is read, in milliseconds. */
const READ_MS = 500;
/** How long one part of a reading takes, in milliseconds: a long chat's
 * Markdown takes longer than a frame. */
const PART_MS = 8;

/** Whether two lists, or two records, hold the same strings. */
function same<T extends object>(a: T, b: T): boolean {
  const entries = Object.entries(a);
  return (
    entries.length === Object.keys(b).length &&
    entries.every(
      ([key, value]) => (b as Record<string, unknown>)[key] === value,
    )
  );
}

/** What the chat's rows say, read again as they change. */
function followTexts(items: () => ChatItem[], said: ChatWords) {
  const keys = signal<string[]>([]);
  const texts = signal<Record<string, string>>({});
  const live = signal<Record<string, string>>({});
  /** The texts by the item they were read from. */
  let known = new WeakMap<object, string>();
  /** The replies' by their Markdown: reading the chat again makes new items
   * of the same messages. */
  let replies = new Map<string, string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let next = 0;

  const words: ChatWords = {
    ...said,
    reply(markdown) {
      const text = replies.get(markdown) ?? said.reply(markdown);
      replies.set(markdown, text);
      return text;
    },
  };

  function read() {
    timer = undefined;
    const rows = items();
    const until = Date.now() + PART_MS;
    const settled: Record<string, string> = {};
    const growing: Record<string, string> = {};
    let whole = true;
    for (const item of rows.toReversed()) {
      if (isGrowing(item)) {
        growing[item.key] = rowText(item, said);
        continue;
      }
      let text = known.get(item);
      if (text === undefined) {
        if (Date.now() > until) {
          whole = false;
          continue;
        }
        text = rowText(item, words);
        if (item.kind !== 'app') known.set(item, text);
      }
      settled[item.key] = text;
    }
    const order = rows.map((item) => item.key);
    // What did not change is not sent again: a long chat's text is long.
    batch(() => {
      if (!same(order, keys())) keys.set(order);
      if (!same(settled, texts())) texts.set(settled);
      if (!same(growing, live())) live.set(growing);
    });
    next = Date.now() + READ_MS;
    if (!whole) timer = setTimeout(() => untracked(read), 0);
  }

  effect(() => {
    locale();
    known = new WeakMap();
  });
  effect(() => {
    // The Apps' names may come later than the chat.
    for (const item of items()) if (item.kind === 'app') said.app(item.appId);
    locale();
    timer ??= setTimeout(() => untracked(read), Math.max(0, next - Date.now()));
  });
  cleanup(() => {
    clearTimeout(timer);
    replies = new Map();
  });

  return { keys, texts, live };
}

export function ChatTexts(props: {
  chat: ChatState;
  words: ChatWords;
  /** What the rows' test ids start with. */
  rows: string;
  Host: NonNullable<HostApi['ChatText']>;
  onReveal: (key: string) => void;
}): JSX.Element {
  const { keys, texts, live } = followTexts(props.chat.items, props.words);
  return (
    <props.Host
      rows={props.rows}
      keys={keys()}
      texts={texts()}
      live={live()}
      onReveal={props.onReveal}
    />
  );
}
