/**
 * What a chat shows, row by row: the stored transcript (`GetSession`
 * messages), then the reply of the run the UI follows, live from its event
 * stream. A run's messages are saved when it ends, so while it works the
 * transcript holds the user's message and the stream holds the reply; once
 * the saved reply is in the transcript the live one gives way to it.
 */
import { readParts } from './mentions';
import type { AppMention, MessageText } from './mentions';
import type { StreamState } from './stream';
import type {
  AskQuestion,
  JsonValue,
  PendingEnv,
  RetryState,
  RunTiming,
} from './types';
import { record } from './types';

export type StepState = 'running' | 'done' | 'failed';
/** A step: thinking, or a tool call. `purpose` is what the call says it is
 * for (`run_command`); `label` is the name the instance gave the tool while
 * it ran (live only). */
export type Step =
  | { kind: 'thinking'; state: StepState }
  | {
      kind: 'tool';
      name: string;
      purpose: string | null;
      label: string | null;
      state: StepState;
    };

/** What a call says it is for, from its arguments. */
function purposeOf(args: JsonValue | undefined): string | null {
  if (!record(args) || typeof args.purpose !== 'string') return null;
  return args.purpose.replace(/\s+/g, ' ').trim() || null;
}

/** Why a reply ended early, or what happened along the way. */
export type NoticeKind =
  | 'compacting'
  | 'compacted'
  | 'compact_failed'
  | 'stopped'
  | 'failed'
  | 'cut_short'
  /** The live reply's connection broke; it resumes where it stopped. */
  | 'reconnecting';

/** A file of a sent message; `id` names it on the instance. */
export type SentFile = { id: string | null; name: string };

export type ChatItem =
  | {
      kind: 'user';
      key: string;
      text: string;
      /** The Apps its text mentions. */
      mentions: AppMention[];
      /** The files sent with it. */
      files: SentFile[];
      images: number;
    }
  | { kind: 'agent'; key: string; text: string; streaming: boolean }
  /** Tool calls and thinking, in a row of their own. */
  | { kind: 'steps'; key: string; steps: Step[] }
  | { kind: 'notice'; key: string; notice: NoticeKind; detail: string | null }
  | {
      kind: 'ask';
      key: string;
      askId: string;
      questions: AskQuestion[];
      /** The run took an answer, or this device sent one. */
      answered: boolean;
    }
  /** The run waits for environment values the user gives or declines. */
  | ({ kind: 'env'; key: string; runId: string } & PendingEnv)
  /** The failed turn can be replayed (`GetSession`'s `retry`). */
  | { kind: 'retry'; key: string; retry: RetryState };

type FileRef = { id: string; name: string; mimeType: string; size: number };

/** The note the instance appends to a stored message's text for its files
 * (`formatAttachmentPrompt` in `src/agent/attachments.ts`; a unit test keeps
 * the two equal). */
export function attachmentNote(files: readonly FileRef[]): string {
  return [
    '<hatch_attachments>',
    'These files are stored on the Platform and are not in the workspace yet.',
    'Call download_attachment with an id when you need a local copy.',
    ...files.map(
      (file) =>
        `- id=${file.id} name=${JSON.stringify(file.name)} ` +
        `type=${file.mimeType} size=${file.size}`,
    ),
    '</hatch_attachments>',
  ].join('\n');
}

/** A stored text without the exact note its files added; anything else,
 * a literal `<hatch_attachments>` the user typed included, stays. */
export function withoutAttachmentNote(
  text: string,
  files: readonly FileRef[],
): string {
  if (files.length === 0) return text;
  const note = attachmentNote(files);
  if (text === note) return '';
  return text.endsWith(`\n\n${note}`) ? text.slice(0, -note.length - 2) : text;
}

function fileRefs(value: JsonValue | undefined): FileRef[] {
  return Array.isArray(value)
    ? value.flatMap((item) =>
        record(item) &&
        typeof item.id === 'string' &&
        typeof item.name === 'string' &&
        typeof item.mimeType === 'string' &&
        typeof item.size === 'number'
          ? [
              {
                id: item.id,
                name: item.name,
                mimeType: item.mimeType,
                size: item.size,
              },
            ]
          : [],
      )
    : [];
}

function parts(message: Record<string, JsonValue>): JsonValue[] {
  return Array.isArray(message.content)
    ? message.content
    : typeof message.content === 'string'
      ? [{ type: 'text', text: message.content }]
      : [];
}

/** A user message's text: what the composer held, as written (mentions
 * as `@name`), else its stored text without the note its files added. */
function userText(message: Record<string, JsonValue>): MessageText {
  if (
    Array.isArray(message.composerContent) &&
    message.composerContent.length > 0
  ) {
    const { text, mentions } = readParts(message.composerContent);
    return { text, mentions };
  }
  const stored = parts(message)
    .map((part) =>
      record(part) && part.type === 'text' && typeof part.text === 'string'
        ? part.text
        : '',
    )
    .join('');
  return {
    text: withoutAttachmentNote(stored, fileRefs(message.attachments)).trim(),
    mentions: [],
  };
}

function sentFiles(value: JsonValue | undefined): SentFile[] {
  return Array.isArray(value)
    ? value.flatMap((item) =>
        record(item) && typeof item.name === 'string'
          ? [
              {
                id: typeof item.id === 'string' ? item.id : null,
                name: item.name,
              },
            ]
          : [],
      )
    : [];
}

/** Tool results by the call they answer. */
function resultsByCall(messages: JsonValue[]): Map<string, boolean> {
  const results = new Map<string, boolean>();
  for (const message of messages)
    if (
      record(message) &&
      message.role === 'toolResult' &&
      typeof message.toolCallId === 'string'
    )
      results.set(message.toolCallId, message.isError === true);
  return results;
}

/**
 * Collects rows, joining consecutive steps into one row. A row's key names
 * its kind and what it shows (a message part, a stream block, a question),
 * never its position: a thread keeps a row's kind by its key, and rows come
 * and go above others (an answered question, a saved reply).
 */
class Rows {
  readonly items: ChatItem[] = [];
  private steps: Step[] | null = null;

  constructor(private readonly prefix: string) {}

  /** A step of the steps row that `id`, its first step, names. */
  step(id: string, step: Step): void {
    if (!this.steps) {
      this.steps = [];
      this.items.push({
        kind: 'steps',
        key: rowKey(this.prefix, 'steps', id),
        steps: this.steps,
      });
    }
    this.steps.push(step);
  }

  /** A row with a key of its own (`askKey`, `envKey`). */
  add(item: ChatItem): void {
    this.steps = null;
    this.items.push(item);
  }

  push(id: string, item: DistributiveOmit<ChatItem, 'key'>): void {
    this.steps = null;
    this.items.push({
      ...item,
      key: rowKey(this.prefix, item.kind, id),
    } as ChatItem);
  }
}

function rowKey(prefix: string, kind: ChatItem['kind'], id: string): string {
  return `${prefix}${kind}/${id}`;
}

/** The key of a run's open question, from its stream or, before the stream
 * reaches it, from the chat. */
export function askKey(runId: string, askId: string): string {
  return rowKey(`${runId}:`, 'ask', askId);
}

/** The key of a run's environment request, wherever it is read from. */
export function envKey(runId: string, requestId: string): string {
  return rowKey(`${runId}:`, 'env', requestId);
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;

/** The rows of the stored transcript. A turn whose latest run failed or
 * was interrupted before it saved a reply says so under its message, from
 * what `runs` recorded; a later run of the turn (a retry) replaces it.
 * `live` names the run whose own ending the live reply shows. */
export function storedItems(
  messages: JsonValue[],
  runs: RunTiming[] = [],
  live: string | null = null,
): ChatItem[] {
  const rows = new Rows('m:');
  const results = resultsByCall(messages);
  const latest = new Map<number, RunTiming>();
  for (const run of runs) {
    const before = latest.get(run.userTurn);
    if (!before || Date.parse(run.startedAt) >= Date.parse(before.startedAt))
      latest.set(run.userTurn, run);
  }
  const unanswered = new Map<number, RunTiming>();
  for (const run of latest.values())
    if (
      run.id !== live &&
      (run.status === 'failed' || run.status === 'interrupted') &&
      !replySaved(messages, run.userTurn)
    )
      unanswered.set(run.userTurn, run);
  let turn = -1;
  messages.forEach((message, index) => {
    if (!record(message)) return;
    if (message.role === 'user') {
      // A steered message joins the running turn; it starts none.
      const starts = role(message) === 'user';
      if (starts) turn += 1;
      const images = parts(message).filter(
        (part) => record(part) && part.type === 'image',
      ).length;
      const { text, mentions } = userText(message);
      const files = sentFiles(message.attachments);
      if (text || files.length || images)
        rows.push(`${index}`, { kind: 'user', text, mentions, files, images });
      const ended = starts ? unanswered.get(turn) : undefined;
      if (ended)
        rows.push(`${index}.run`, {
          kind: 'notice',
          notice: 'failed',
          detail: ended.error,
        });
    } else if (message.role === 'assistant') {
      parts(message).forEach((part, at) => {
        const id = `${index}.${at}`;
        if (!record(part)) return;
        if (part.type === 'text' && typeof part.text === 'string') {
          if (part.text.trim())
            rows.push(id, { kind: 'agent', text: part.text, streaming: false });
        } else if (part.type === 'thinking') {
          rows.step(id, { kind: 'thinking', state: 'done' });
        } else if (part.type === 'toolCall' && typeof part.name === 'string') {
          const failed =
            typeof part.id === 'string' ? results.get(part.id) : undefined;
          rows.step(id, {
            kind: 'tool',
            name: part.name,
            purpose: purposeOf(part.arguments),
            label: null,
            state: failed === undefined ? 'done' : failed ? 'failed' : 'done',
          });
        }
      });
      const end = `${index}.end`;
      if (message.stopReason === 'length')
        rows.push(end, { kind: 'notice', notice: 'cut_short', detail: null });
      else if (message.stopReason === 'error')
        rows.push(end, {
          kind: 'notice',
          notice: 'failed',
          detail:
            typeof message.errorMessage === 'string'
              ? message.errorMessage
              : null,
        });
      else if (message.stopReason === 'aborted')
        rows.push(end, { kind: 'notice', notice: 'stopped', detail: null });
    } else if (message.role === 'compactionSummary') {
      rows.push(`${index}`, {
        kind: 'notice',
        notice: 'compacted',
        detail: null,
      });
    }
  });
  return rows.items;
}

/** The rows of a live reply, keyed by its run so they keep their rows as it
 * streams. `answered`: this device sent an answer to the open question. */
export function liveItems(
  runId: string,
  state: StreamState,
  answered: ReadonlySet<string>,
): ChatItem[] {
  const rows = new Rows(`${runId}:`);
  const tools = new Map(state.tools.map((tool) => [tool.id, tool]));
  const last = state.blocks.length - 1;
  state.blocks.forEach((block, index) => {
    const id = `${index}`;
    switch (block.kind) {
      case 'text':
        if (block.text)
          rows.push(id, {
            kind: 'agent',
            text: block.text,
            streaming: !state.terminal && index === last,
          });
        break;
      case 'thinking':
        rows.step(id, {
          kind: 'thinking',
          state: !state.terminal && index === last ? 'running' : 'done',
        });
        break;
      case 'tool': {
        const tool = tools.get(block.id);
        if (tool)
          rows.step(id, {
            kind: 'tool',
            name: tool.name,
            purpose: purposeOf(tool.args),
            label: tool.label || null,
            state: !tool.done
              ? state.terminal
                ? 'failed'
                : 'running'
              : tool.isError
                ? 'failed'
                : 'done',
          });
        break;
      }
      case 'compact':
        rows.push(id, {
          kind: 'notice',
          notice:
            block.status === 'running'
              ? 'compacting'
              : block.status === 'done'
                ? 'compacted'
                : 'compact_failed',
          detail: null,
        });
        break;
      case 'steer':
        rows.push(id, {
          kind: 'user',
          text: block.text,
          mentions: block.mentions,
          files: sentFiles(block.attachments),
          images: block.imageCount,
        });
        break;
    }
  });
  if (state.pendingAsk)
    rows.push(state.pendingAsk.askId, {
      kind: 'ask',
      askId: state.pendingAsk.askId,
      questions: state.pendingAsk.questions,
      answered: answered.has(state.pendingAsk.askId),
    });
  if (state.pendingEnv)
    rows.add({
      kind: 'env',
      key: envKey(runId, state.pendingEnv.requestId),
      runId,
      ...state.pendingEnv,
    });
  if (state.terminal === 'cancelled')
    rows.push('end', { kind: 'notice', notice: 'stopped', detail: null });
  else if (state.terminal === 'error')
    rows.push('end', { kind: 'notice', notice: 'failed', detail: state.error });
  else if (state.terminal === 'done' && state.stopReason === 'length')
    rows.push('end', { kind: 'notice', notice: 'cut_short', detail: null });
  return rows.items;
}

function role(message: JsonValue): string | undefined {
  if (!record(message)) return undefined;
  // A message steered into a running run belongs to that run's reply.
  return message.role === 'user' && message.steered === true
    ? 'steered'
    : typeof message.role === 'string'
      ? message.role
      : undefined;
}

/** The index of the message that starts the given (zero-based) user
 * turn; -1 when the transcript has none. */
export function userMessageIndex(
  messages: JsonValue[],
  userTurn: number,
): number {
  let turn = -1;
  for (let index = 0; index < messages.length; index += 1)
    if (role(messages[index]) === 'user') {
      turn += 1;
      if (turn === userTurn) return index;
    }
  return -1;
}

/** Whether the transcript holds a reply to the given (zero-based) user
 * turn: the live reply of that turn's run can give way to it. */
export function replySaved(messages: JsonValue[], userTurn: number): boolean {
  let turn = -1;
  for (const message of messages) {
    const kind = role(message);
    if (kind === 'user') {
      turn += 1;
      if (turn > userTurn) return false;
    } else if (kind === 'assistant' && turn === userTurn) return true;
  }
  return false;
}
