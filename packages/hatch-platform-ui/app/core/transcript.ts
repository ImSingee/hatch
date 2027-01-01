/**
 * What a chat shows, row by row: the stored transcript (`GetSession`
 * messages), then the reply of the run the UI follows, live from its event
 * stream. A run's messages are saved when it ends, so while it works the
 * transcript holds the user's message and the stream holds the reply; once
 * the saved reply is in the transcript the live one gives way to it.
 */
import { readParts } from './mentions';
import type { AppMention, MessageText } from './mentions';
import { providerSearches } from './steps';
import type { ToolResult } from './steps';
import type { StreamState, ToolState } from './stream';
import type {
  AskQuestion,
  JsonValue,
  PendingEnv,
  RetryState,
  RunTiming,
} from './types';
import { record } from './types';
import { replyRows } from './work';
import type {
  WorkChoices,
  WorkItem,
  WorkNow,
  WorkPhase,
  WorkSegment,
  WorkTiming,
} from './work';

export type StepState = 'running' | 'done' | 'failed';
/** A step: thinking, a tool call, or earlier messages that were summarized
 * to make room (`before` and `after`: about how many tokens they took,
 * `summary`: what the model goes on from, once saved). `key` names it in its chat, a call the
 * same way live and stored; `purpose` is what the call says it is for
 * (`run_command`); `label` is the name the instance gave the tool while it
 * ran (live only). `args` and `result` are as they came: `steps.ts` reads
 * them when the step shows them. */
export type Step =
  | { kind: 'thinking'; key: string; text: string; state: StepState }
  | {
      kind: 'compaction';
      key: string;
      state: StepState;
      before: number | null;
      after: number | null;
      summary: string;
    }
  | {
      kind: 'tool';
      key: string;
      name: string;
      purpose: string | null;
      label: string | null;
      state: StepState;
      args: JsonValue | undefined;
      result: ToolResult | null;
    };

/** What a call says it is for, from its arguments. */
function purposeOf(args: JsonValue | undefined): string | null {
  if (!record(args) || typeof args.purpose !== 'string') return null;
  return args.purpose.replace(/\s+/g, ' ').trim() || null;
}

/** Why a reply ended early, or what happened along the way. */
export type NoticeKind =
  | 'failed'
  /** The model reached its output limit. */
  | 'cut_short'
  /** The reply ended before the tools the model asked for ran. */
  | 'ended_before_tools'
  /** The model stopped before it finished. */
  | 'ended_early'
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
      images: SentImage[];
      /** Names the user's choice to open it when it is long: the same live
       * and saved, which its key is not for one a run took in. */
      choice: string;
    }
  | { kind: 'agent'; key: string; text: string; streaming: boolean }
  /** The line over a reply's work. */
  | WorkItem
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
  | { kind: 'retry'; key: string; retry: RetryState }
  /** An App the chat built. */
  | { kind: 'app'; key: string; appId: string }
  /** The Apps a saved reply deployed, by id or slug, in call order. */
  | { kind: 'deployed'; key: string; apps: string[] };

/** A picture sent with a message; its bytes in base64, `null` while the
 * instance has only said that there is one. */
export type SentImage = { mimeType: string; data: string | null };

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

/** Tool results by the call they answer; the newest one counts. */
function resultsByCall(messages: JsonValue[]): Map<string, ToolResult> {
  const results = new Map<string, ToolResult>();
  for (const message of messages)
    if (
      record(message) &&
      message.role === 'toolResult' &&
      typeof message.toolCallId === 'string'
    )
      results.set(message.toolCallId, {
        isError: message.isError === true,
        text: parts(message)
          .map((part) =>
            record(part) &&
            part.type === 'text' &&
            typeof part.text === 'string'
              ? part.text
              : '',
          )
          .join(''),
        details: message.details,
      });
  return results;
}

/** What a live call has given back so far. A command that ended without a
 * word printed nothing, which is worth saying. A running call may have only
 * its details, which name the file it works on. */
function liveResult(tool: ToolState): ToolResult | null {
  const text =
    tool.output ?? (tool.done && tool.name === 'run_command' ? '' : null);
  if (text === null && !tool.done && tool.details === undefined) return null;
  return { isError: tool.isError === true, text, details: tool.details };
}

/**
 * Collects the rows of a reply, joining consecutive steps into one row. A
 * row's key names its kind and what it shows (a message part, a stream
 * block, a question), never its position: a thread keeps a row's kind by its
 * key, and rows come and go above others (an answered question, a saved
 * reply).
 */
class Rows {
  readonly segments: WorkSegment[] = [{ rows: [], steer: null }];
  private steps: Step[] | null = null;
  private said: { kind: 'agent'; text: string } | null = null;

  constructor(private readonly prefix: string) {}

  /** A step of the steps row that `id`, its first step, names. */
  step(id: string, step: Step): void {
    this.said = null;
    if (!this.steps) {
      this.steps = [];
      this.last.push({
        kind: 'steps',
        key: rowKey(this.prefix, 'steps', id),
        steps: this.steps,
      });
    }
    this.steps.push(step);
  }

  /** A part of a message's text. Parts that follow each other in one
   * message are one text, as they are while it streams. */
  say(id: string, text: string): void {
    if (this.said) {
      this.said.text += text;
      return;
    }
    if (!text.trim()) return;
    const row = {
      kind: 'agent' as const,
      key: rowKey(this.prefix, 'agent', id),
      text,
      streaming: false,
    };
    this.add(row);
    this.said = row;
  }

  /** The next text does not go on from the last. */
  message(): void {
    this.said = null;
  }

  /** A row with a key of its own (`askKey`, `envKey`). */
  add(item: ChatItem): void {
    this.steps = null;
    this.said = null;
    this.last.push(item);
  }

  push(id: string, item: DistributiveOmit<ChatItem, 'key'>): void {
    this.add({
      ...item,
      key: rowKey(this.prefix, item.kind, id),
    } as ChatItem);
  }

  /** A message the run took in while it worked: the reply goes on after
   * it. */
  steer(id: string, item: UserRow, at: string | null): void {
    this.steps = null;
    this.said = null;
    const key = rowKey(this.prefix, 'user', id);
    // `replyRows` names the choice: it knows the reply.
    const row = { ...item, key, choice: key };
    this.segments[this.segments.length - 1].steer = { row, at };
    this.segments.push({ rows: [], steer: null });
  }

  private get last(): ChatItem[] {
    return this.segments[this.segments.length - 1].rows;
  }
}

function rowKey(prefix: string, kind: ChatItem['kind'], id: string): string {
  return `${prefix}${kind}/${id}`;
}

/** The key of a call's step: the call's own id, so an opened step stays open
 * when the saved reply takes the live one's place. */
function callKey(id: string): string {
  return `call/${id}`;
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

const isActive = (run: RunTiming) =>
  run.status === 'running' || run.status === 'blocked';
const hasFailed = (run: RunTiming) =>
  run.status === 'failed' || run.status === 'interrupted';

/** Why a reply that nothing broke ended before it was done; `null` when it
 * was done. */
function endedEarly(stopReason: string | null): NoticeKind | null {
  switch (stopReason) {
    case 'length':
      return 'cut_short';
    case 'toolUse':
      return 'ended_before_tools';
    case 'pending':
      return 'ended_early';
    default:
      return null;
  }
}

/** How a saved reply ended. An interrupted run saves its partial reply as
 * aborted: the user did not stop it, so what the run says wins. */
function savedPhase(
  run: RunTiming | undefined,
  stopReason: string | null,
): WorkPhase {
  if (run && isActive(run)) return 'running';
  if (stopReason === 'error' || (run && hasFailed(run))) return 'failed';
  if (stopReason === 'aborted' || run?.status === 'cancelled')
    return 'cancelled';
  return endedEarly(stopReason) ? 'incomplete' : 'completed';
}

/** A run's times, on the instance's clock. */
export function runTiming(run: RunTiming | undefined): WorkTiming {
  const startedAt = run ? Date.parse(run.startedAt) : Number.NaN;
  if (!run || Number.isNaN(startedAt)) return null;
  const endedAt = run.completedAt ? Date.parse(run.completedAt) : Number.NaN;
  return { startedAt, endedAt: Number.isNaN(endedAt) ? null : endedAt };
}

/** A user's message before it has a place in the chat. */
type UserRow = Omit<Extract<ChatItem, { kind: 'user' }>, 'key' | 'choice'>;

/** A user's message as it shows; `null` for one with nothing in it. */
function userRow(message: Record<string, JsonValue>): UserRow | null {
  const images = parts(message).flatMap((part): SentImage[] =>
    record(part) && part.type === 'image'
      ? [
          {
            mimeType:
              typeof part.mimeType === 'string' ? part.mimeType : 'image/jpeg',
            data: typeof part.data === 'string' ? part.data : null,
          },
        ]
      : [],
  );
  const { text, mentions } = userText(message);
  const files = sentFiles(message.attachments);
  return text || files.length || images.length
    ? { kind: 'user', text, mentions, files, images }
    : null;
}

/** A saved message of the Agent's, into its reply. */
function savedMessage(
  rows: Rows,
  message: Record<string, JsonValue>,
  index: number,
  results: Map<string, ToolResult>,
): void {
  const searches = providerSearches(message.nativeWebSearches);
  const showSearches = (before: number) => {
    while (searches.length && searches[0].at <= before) {
      const { id, name, args, result } = searches.shift()!;
      rows.step(`${index}.${id}`, {
        kind: 'tool',
        key: callKey(id),
        name,
        purpose: null,
        label: null,
        state: result.isError ? 'failed' : 'done',
        args,
        result,
      });
    }
  };
  rows.message();
  parts(message).forEach((part, at) => {
    showSearches(at);
    const id = `${index}.${at}`;
    if (!record(part)) return;
    if (part.type === 'text' && typeof part.text === 'string') {
      rows.say(id, part.text);
      return;
    }
    // Texts are one only next to each other: a blank thought, which has no
    // step, comes between them as well.
    rows.message();
    if (
      part.type === 'thinking' &&
      typeof part.thinking === 'string' &&
      part.thinking.trim()
    ) {
      rows.step(id, {
        kind: 'thinking',
        key: `m:${id}`,
        text: part.thinking,
        state: 'done',
      });
    } else if (part.type === 'toolCall' && typeof part.name === 'string') {
      const call = typeof part.id === 'string' ? part.id : null;
      const result = (call !== null && results.get(call)) || null;
      rows.step(id, {
        kind: 'tool',
        key: call === null ? `m:${id}` : callKey(call),
        name: part.name,
        purpose: purposeOf(part.arguments),
        label: null,
        state: result?.isError ? 'failed' : 'done',
        args: part.arguments,
        result,
      });
    }
  });
  showSearches(Infinity);
}

/** The Apps the calls of a reply deployed. Only a call that came back without
 * an error did; `deploy_app` is the tool chats from before the CLI have. */
function deployedApps(segments: readonly WorkSegment[]): string[] {
  const apps = new Set<string>();
  for (const { rows } of segments)
    for (const row of rows) {
      if (row.kind !== 'steps') continue;
      for (const step of row.steps) {
        if (step.kind !== 'tool' || !step.result || step.state === 'failed')
          continue;
        const args = record(step.args) ? step.args : {};
        const named =
          step.name === 'report_deployed_apps' && Array.isArray(args.app_ids)
            ? args.app_ids
            : step.name === 'deploy_app'
              ? [args.id]
              : [];
        for (const app of named)
          if (typeof app === 'string' && app.trim()) apps.add(app.trim());
      }
    }
  return [...apps];
}

/** The rows of the stored transcript, each reply's work under its line. A
 * turn whose latest run ended before it saved a reply says so under its
 * message, from what `runs` recorded; a later run of the turn (a retry)
 * replaces it. `live` names the run whose reply shows live, in place of what
 * is saved of it. `choices`: what the user opened and closed. */
export function storedItems(
  messages: JsonValue[],
  runs: RunTiming[] = [],
  live: string | null = null,
  choices: WorkChoices = {},
): ChatItem[] {
  const items: ChatItem[] = [];
  const results = resultsByCall(messages);
  const latest = new Map<number, RunTiming>();
  for (const run of runs) {
    const before = latest.get(run.userTurn);
    if (!before || Date.parse(run.startedAt) >= Date.parse(before.startedAt))
      latest.set(run.userTurn, run);
  }
  let turn = -1;
  /** The message that started the turn. */
  let asked = -1;
  /** The turn's reply so far: `from` and `to` are its first and its last
   * message. */
  let reply: {
    rows: Rows;
    from: number;
    to: number;
    stopReason: string | null;
    error: string | null;
  } | null = null;
  const replyAt = (index: number) => {
    reply ??= {
      rows: new Rows('m:'),
      from: index,
      to: index,
      stopReason: null,
      error: null,
    };
    reply.to = index;
    return reply;
  };
  const endTurn = () => {
    const run = latest.get(turn);
    const saved = reply;
    reply = null;
    if (run && run.id === live) return;
    if (!saved && (!run || isActive(run) || run.status === 'completed')) return;
    const { rows, from, to, stopReason, error } = saved ?? {
      rows: new Rows('m:'),
      from: asked,
      to: asked,
      stopReason: null,
      error: null,
    };
    const phase = savedPhase(run, stopReason);
    const end = saved ? `${to}.end` : `${to}.run`;
    const apps = deployedApps(rows.segments);
    if (apps.length > 0) rows.push(`${to}.apps`, { kind: 'deployed', apps });
    if (phase === 'failed')
      rows.push(end, {
        kind: 'notice',
        notice: 'failed',
        detail: stopReason === 'error' ? error : (run?.error ?? null),
      });
    else if (phase === 'incomplete')
      rows.push(end, {
        kind: 'notice',
        notice: endedEarly(stopReason) ?? 'ended_early',
        detail: null,
      });
    items.push(
      ...replyRows(
        run?.id ?? `m${from}`,
        { segments: rows.segments, phase, timing: runTiming(run) },
        choices,
      ),
    );
  };
  messages.forEach((message, index) => {
    if (!record(message)) return;
    switch (role(message)) {
      case 'user': {
        endTurn();
        turn += 1;
        asked = index;
        const row = userRow(message);
        if (row) {
          const key = rowKey('m:', 'user', `${index}`);
          items.push({ ...row, key, choice: key });
        }
        break;
      }
      case 'steered': {
        // It joins the running turn; it starts none.
        const row = userRow(message);
        if (row)
          replyAt(index).rows.steer(
            `${index}`,
            row,
            typeof message.injectedAt === 'string' ? message.injectedAt : null,
          );
        break;
      }
      case 'assistant': {
        const into = replyAt(index);
        savedMessage(into.rows, message, index, results);
        if (typeof message.stopReason === 'string')
          into.stopReason = message.stopReason;
        if (typeof message.errorMessage === 'string')
          into.error = message.errorMessage;
        break;
      }
      case 'compactionSummary':
        replyAt(index).rows.step(`${index}`, {
          kind: 'compaction',
          key: `m:${index}`,
          state: 'done',
          before:
            typeof message.tokensBefore === 'number'
              ? message.tokensBefore
              : null,
          after: null,
          summary:
            typeof message.summary === 'string' ? message.summary.trim() : '',
        });
        break;
    }
  });
  endTurn();
  return items;
}

function livePhase(state: StreamState): WorkPhase {
  switch (state.terminal) {
    case null:
      return 'running';
    case 'cancelled':
      return 'cancelled';
    case 'error':
      return 'failed';
    case 'done':
      return endedEarly(state.stopReason) ? 'incomplete' : 'completed';
  }
}

/** The rows of a live reply, keyed by its run so they keep their rows as it
 * streams. `answered`: this device sent an answer to the open question. */
export function liveItems(
  runId: string,
  state: StreamState,
  answered: ReadonlySet<string>,
  timing: WorkTiming = null,
  choices: WorkChoices = {},
): ChatItem[] {
  const rows = new Rows(`${runId}:`);
  const tools = new Map(state.tools.map((tool) => [tool.id, tool]));
  const last = state.blocks.length - 1;
  /** What the run is at: a step, or the words it writes. */
  let now: WorkNow | null = null;
  state.blocks.forEach((block, index) => {
    const id = `${index}`;
    const grows =
      !state.terminal && index === last && last >= state.messageStart;
    switch (block.kind) {
      case 'text':
        if (!block.text.trim()) break;
        if (grows) now = 'writing';
        rows.push(id, { kind: 'agent', text: block.text, streaming: grows });
        break;
      case 'thinking': {
        if (!block.text.trim()) break;
        const step: Step = {
          kind: 'thinking',
          key: `${runId}:${id}`,
          text: block.text,
          state: grows ? 'running' : 'done',
        };
        if (grows) now = step;
        rows.step(id, step);
        break;
      }
      case 'tool': {
        const tool = tools.get(block.id);
        if (!tool) break;
        const step: Step = {
          kind: 'tool',
          key: callKey(tool.id),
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
          args: tool.args,
          result: liveResult(tool),
        };
        if (step.state === 'running') now = step;
        rows.step(id, step);
        break;
      }
      case 'compact': {
        const step: Step = {
          kind: 'compaction',
          // Not the key of the thought that showed in its place before it.
          key: `${runId}:compact/${id}`,
          state: block.status,
          before: block.before,
          after: block.after,
          summary: '',
        };
        if (step.state === 'running') now = step;
        rows.step(id, step);
        break;
      }
      case 'steer':
        rows.steer(
          id,
          {
            kind: 'user',
            text: block.text,
            mentions: block.mentions,
            files: sentFiles(block.attachments),
            images: Array.from({ length: block.imageCount }, () => ({
              mimeType: 'image/jpeg',
              data: null,
            })),
          },
          block.at,
        );
        break;
    }
  });
  const asks =
    (state.pendingAsk && !answered.has(state.pendingAsk.askId)) ||
    state.pendingEnv;
  if (asks) now = 'waiting';
  if (!state.terminal && now === null) {
    // Nothing shows that the run works on: before its first word, between
    // its steps. It is thinking, in the row its next step will take.
    const blank = state.blocks[last];
    const next =
      blank?.kind === 'thinking' && !blank.text.trim() ? last : last + 1;
    rows.step(`${next}`, {
      kind: 'thinking',
      key: `${runId}:${next}`,
      text: '',
      state: 'running',
    });
  }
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
  const phase = livePhase(state);
  if (phase === 'failed')
    rows.push('end', { kind: 'notice', notice: 'failed', detail: state.error });
  else if (phase === 'incomplete')
    rows.push('end', {
      kind: 'notice',
      notice: endedEarly(state.stopReason) ?? 'ended_early',
      detail: null,
    });
  return replyRows(
    runId,
    { segments: rows.segments, phase, timing, now: now ?? 'thinking' },
    choices,
  );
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
