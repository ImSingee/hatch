/**
 * What the rows of a chat say, as plain text, for a host that finds and
 * copies the text of rows that are not on screen (`chat.text`). Each kind of
 * row is named here, so a new one says nothing until someone decides it may.
 */
import type { ChatItem, Step } from './transcript';

export type ChatWords = {
  /** An Agent's Markdown as it reads. */
  reply: (markdown: string) => string;
  /** A step's line. */
  step: (step: Step) => string;
  notice: (item: Extract<ChatItem, { kind: 'notice' }>) => string;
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
          prompt,
          ...options.map((option) => option.label),
        ])
        .join('\n');
    case 'app':
      return words.app(item.appId) ?? '';
    // The values typed there are secrets; nothing of the row leaves the UI.
    case 'env':
    case 'retry':
      return '';
  }
}

/** Whether the row's text still grows. */
export function isGrowing(item: ChatItem): boolean {
  return (
    (item.kind === 'agent' && item.streaming) ||
    (item.kind === 'steps' &&
      item.steps.some((step) => step.state === 'running'))
  );
}
