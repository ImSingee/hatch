/**
 * Hands what a chat says to a host that finds and copies the text of rows
 * that are not on screen (`chat.text`; `rowText` says what goes).
 */
import { batch, cleanup, effect, locale, signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { createChatReader } from '../core/chat-text';
import type { ChatWords } from '../core/chat-text';
import type { ChatItem } from '../core/transcript';
import type { HostApi } from '../host/api';
import type { ChatState } from './chat-state';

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
  const reader = createChatReader(said);
  const names = new Map<string, string | null>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  function read() {
    timer = undefined;
    const rows = items();
    const reading = reader.read(rows);
    const order = rows.map((item) => item.key);
    // What did not change is not sent again: a long chat's text is long.
    batch(() => {
      if (!same(order, keys())) keys.set(order);
      if (!same(reading.texts, texts())) texts.set(reading.texts);
      if (!same(reading.live, live())) live.set(reading.live);
    });
    if (reading.more !== null)
      timer = setTimeout(() => untracked(read), reading.more);
  }

  effect(() => {
    locale();
    reader.forget();
  });
  effect(() => {
    // The Apps' names may come later than the chat.
    for (const item of items()) {
      if (item.kind !== 'app') continue;
      const name = said.app(item.appId);
      if (names.get(item.appId) !== name) reader.renamed(item.appId);
      names.set(item.appId, name);
    }
    locale();
    timer ??= setTimeout(() => untracked(read), reader.due());
  });
  cleanup(() => clearTimeout(timer));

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
