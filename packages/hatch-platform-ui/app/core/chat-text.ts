/**
 * What the rows of a chat say, as plain text, for a host that finds and
 * copies the text of rows that are not on screen (`chat.text`). Each kind of
 * row is named here, so a new one says nothing until someone decides it may.
 */
import type { ChatItem, Step } from './transcript';
import type { WorkItem } from './work';

export type ChatWords = {
  /** An Agent's Markdown as it reads. */
  reply: (markdown: string) => string;
  /** A step's line. */
  step: (step: Step) => string;
  notice: (item: Extract<ChatItem, { kind: 'notice' }>) => string;
  /** The line over a reply's work, once the reply ended. */
  work: (item: WorkItem) => string;
  /** The name of an App that shows; `null` for one that does not. */
  app: (appId: string) => string | null;
};

export function rowText(item: ChatItem, words: ChatWords): string {
  switch (item.kind) {
    case 'user':
      return [item.text, ...item.files.map((file) => file.name)]
        .filter(Boolean)
        .join('\n');
    case 'agent':
      return words.reply(item.text);
    case 'steps':
      return item.steps.map(words.step).join('\n');
    case 'notice':
      return words.notice(item);
    case 'ask':
      return item.questions
        .flatMap(({ prompt, options }) => [
          words.reply(prompt),
          ...options.map((option) => option.label),
        ])
        .join('\n');
    case 'app':
      return words.app(item.appId) ?? '';
    case 'deployed':
      return item.apps.map((app) => words.app(app) ?? app).join('\n');
    // While it runs its time counts on: what was read of it is soon wrong.
    case 'work':
      return item.phase === 'running' ? '' : words.work(item);
    // The values typed there are secrets; nothing of the row leaves the UI.
    case 'env':
    case 'retry':
      return '';
  }
}

/** How often a chat that changes is read, in milliseconds. */
const READ_MS = 500;
/** How long one part of a reading takes, in milliseconds: a long chat's
 * Markdown takes longer than a frame. */
const PART_MS = 8;

export type ChatReading = {
  /** The texts by row: of those that stay, and of those that grow. */
  texts: Record<string, string>;
  live: Record<string, string>;
  /** In how many milliseconds there is more to read; `null`: all is read. */
  more: number | null;
};

/** Reads what a chat's rows say, the last ones first, in parts. */
export function createChatReader(said: ChatWords) {
  /** The texts by the item they were read from. */
  let known = new WeakMap<object, string>();
  /** The replies' by their Markdown: reading the chat again makes new items
   * of the same messages. */
  const replies = new Map<string, string>();
  /** The Apps' names, until `renamed`. */
  const apps = new Map<string, string | null>();
  /** The rows that grow, as they were last read. */
  let growing = new Map<string, { item: ChatItem; text: string }>();
  /** What was read of the others, by row: a message made anew says that
   * until it is read again. */
  let last = new Map<string, string>();
  let before: ChatItem[] | null = null;
  let next = 0;

  const words: ChatWords = {
    ...said,
    reply(markdown) {
      const text = replies.get(markdown) ?? said.reply(markdown);
      replies.set(markdown, text);
      return text;
    },
    app(id) {
      const kept = apps.get(id);
      const name = kept === undefined ? said.app(id) : kept;
      apps.set(id, name);
      return name;
    },
  };

  return {
    /** In how many milliseconds a change is to be read. */
    due: () => Math.max(0, next - Date.now()),
    /** The words changed, as with the language. */
    forget() {
      known = new WeakMap();
      growing = new Map();
    },
    /** An App has another name, or shows no more. */
    renamed: (appId: string) => void apps.delete(appId),
    read(items: ChatItem[]): ChatReading {
      // A row that grows is read as often as the chat, not with each part:
      // a long one takes a part's time by itself.
      const due = Date.now() >= next;
      let behind = false;
      const grown: typeof growing = new Map();
      for (const item of items) {
        if (!isGrowing(item)) continue;
        const read = growing.get(item.key);
        if (read && read.item !== item && !due) behind = true;
        grown.set(
          item.key,
          read && (read.item === item || !due)
            ? read
            : { item, text: rowText(item, said) },
        );
      }
      growing = grown;
      if (due) next = Date.now() + READ_MS;

      const rows = [...items]
        .reverse()
        .filter((item) => !growing.has(item.key));
      const texts = new Map<string, string>();
      const until = Date.now() + PART_MS;
      let missing = false;
      let stale = false;
      // What was never read goes first.
      for (const fresh of [true, false])
        for (const item of rows) {
          const old = last.get(item.key);
          if ((old === undefined) !== fresh) continue;
          let text = known.get(item);
          if (text === undefined && Date.now() <= until) {
            text = rowText(item, words);
            if (item.kind !== 'app') known.set(item, text);
          }
          if (text === undefined) {
            if (old === undefined) missing = true;
            else stale = true;
          }
          text ??= old;
          if (text !== undefined) texts.set(item.key, text);
        }
      last = texts;
      const changed = items !== before;
      before = items;
      return {
        texts: Object.fromEntries(texts),
        live: Object.fromEntries(
          Array.from(growing, ([key, { text }]) => [key, text]),
        ),
        // A reply that streams makes all messages anew many times a second:
        // reading them again waits for the next time.
        more:
          missing || (stale && !changed)
            ? 0
            : stale || behind
              ? this.due()
              : null,
      };
    },
  };
}

/** Whether the row's text still grows. */
export function isGrowing(item: ChatItem): boolean {
  return (
    (item.kind === 'agent' && item.streaming) ||
    (item.kind === 'steps' &&
      item.steps.some((step) => step.state === 'running'))
  );
}
