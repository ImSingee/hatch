/**
 * The Agent run event stream (`GET /api/agent/runs/:id/events`): the event
 * union, its validator, an incremental SSE parser, one connection's reader
 * and the reducer that turns events into what the live reply shows.
 * Ported from the Mobile app (`mobile/src/core/stream.ts`), which the iOS
 * shell replaces; keep the two in step until then.
 */
import { UiError, throwIfAborted } from './errors';
import { readParts } from './mentions';
import type { AppMention, MessageText } from './mentions';
import type {
  JsonValue,
  PendingAsk,
  PendingEnv,
  StoredAttachment,
} from './types';

export type AgentStreamEvent =
  | { type: 'assistant_start' }
  | { type: 'text' | 'thinking'; delta: string }
  | ({ type: 'ask' } & PendingAsk)
  | { type: 'ask_answered'; askId: string }
  | ({ type: 'env_request' } & PendingEnv)
  | {
      type: 'env_stored';
      requestId: string;
      variables: { key: string; secret: boolean }[];
    }
  | {
      type: 'tool_start';
      id: string;
      name: string;
      label?: string;
      args: JsonValue;
      details?: JsonValue;
    }
  | { type: 'tool_update'; id: string; name: string; output: string }
  | {
      type: 'tool_end';
      id: string;
      name: string;
      isError: boolean;
      output?: string;
      details?: JsonValue;
      summary?: string;
    }
  | { type: 'turn_end' | 'cancelled' }
  | {
      /** A steer message the run took in while working. */
      type: 'user_message';
      pendingId: string;
      text: string;
      images?: { mimeType: string }[];
      attachments?: StoredAttachment[];
      /** The text with its mentions, when it has any. */
      composerContent?: JsonValue[];
      /** When the run took it in. */
      injectedAt?: string;
    }
  | {
      type: 'compact';
      reason: 'threshold' | 'overflow';
      phase: 'start' | 'done' | 'failed';
      tokensBefore?: number;
      tokensAfter?: number;
    }
  // `stopReason`: the reply ended early (`length`: the output limit).
  | { type: 'done'; stopReason?: string }
  | { type: 'error'; message: string };
export type RunStreamEvent = { seq: number; event: AgentStreamEvent };

export type ToolState = {
  id: string;
  name: string;
  label?: string;
  args?: JsonValue;
  details?: JsonValue;
  output?: string;
  summary?: string;
  done: boolean;
  isError?: boolean;
};
export type StreamBlock =
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'tool'; id: string }
  /** A context compaction, a step of its own; the newest open one closes.
   * `before` and `after`: about how many tokens the context took. */
  | {
      kind: 'compact';
      status: 'running' | 'done' | 'failed';
      before: number | null;
      after: number | null;
    }
  /** A steer message the run took in, where it was injected. */
  | {
      kind: 'steer';
      id: string;
      text: string;
      imageCount: number;
      attachments: StoredAttachment[];
      /** The Apps the text mentions. */
      mentions: AppMention[];
      /** When the run took it in, if the instance says. */
      at: string | null;
    };
/** A steer message's text with its mentions, from its parts. */
function steered(content: readonly JsonValue[]): MessageText {
  const { text, mentions } = readParts(content);
  return { text, mentions };
}

export type StreamState = {
  lastSeq: number;
  text: string;
  thinking: string;
  tools: ToolState[];
  blocks: StreamBlock[];
  messageStart: number;
  pendingAsk: PendingAsk | null;
  pendingEnv: PendingEnv | null;
  terminal: 'done' | 'cancelled' | 'error' | null;
  error: string | null;
  /** Non-`stop` terminal reason the run reported on `done`, when it ended early. */
  stopReason: string | null;
};

/** Keep this whole state in memory across reconnects; on cold start replay from 0. */
export function initialStreamState(): StreamState {
  return {
    lastSeq: 0,
    text: '',
    thinking: '',
    tools: [],
    blocks: [],
    messageStart: 0,
    pendingAsk: null,
    pendingEnv: null,
    terminal: null,
    error: null,
    stopReason: null,
  };
}

function appendBlock(
  state: StreamState,
  kind: 'text' | 'thinking',
  delta: string,
): StreamBlock[] {
  const blocks = [...state.blocks];
  const last = blocks.at(-1);
  if (last?.kind === kind && blocks.length > state.messageStart) {
    blocks[blocks.length - 1] = { kind, text: last.text + delta };
  } else blocks.push({ kind, text: delta });
  return blocks;
}

export function reduceStreamEvent(
  state: StreamState,
  packet: RunStreamEvent,
): StreamState {
  if (packet.seq <= state.lastSeq || state.terminal) return state;
  const next = { ...state, lastSeq: packet.seq };
  const event = packet.event;
  switch (event.type) {
    case 'assistant_start':
      return { ...next, messageStart: state.blocks.length };
    case 'text':
      return {
        ...next,
        text: state.text + event.delta,
        blocks: appendBlock(state, 'text', event.delta),
      };
    case 'thinking':
      return {
        ...next,
        thinking: state.thinking + event.delta,
        blocks: appendBlock(state, 'thinking', event.delta),
      };
    case 'ask':
      return {
        ...next,
        pendingAsk: { askId: event.askId, questions: event.questions },
        pendingEnv: null,
      };
    case 'ask_answered':
      return {
        ...next,
        pendingAsk:
          state.pendingAsk?.askId === event.askId ? null : state.pendingAsk,
      };
    case 'env_request':
      return {
        ...next,
        pendingEnv: {
          requestId: event.requestId,
          reason: event.reason,
          variables: event.variables,
        },
        pendingAsk: null,
      };
    case 'env_stored':
      return {
        ...next,
        pendingEnv:
          state.pendingEnv?.requestId === event.requestId
            ? null
            : state.pendingEnv,
      };
    case 'tool_start':
      return {
        ...next,
        tools: [
          ...state.tools.filter((tool) => tool.id !== event.id),
          { ...event, done: false },
        ],
        blocks: state.tools.some((tool) => tool.id === event.id)
          ? state.blocks
          : [...state.blocks, { kind: 'tool', id: event.id }],
      };
    case 'tool_update':
      return {
        ...next,
        tools: state.tools.map((tool) =>
          tool.id === event.id ? { ...tool, output: event.output } : tool,
        ),
      };
    case 'tool_end':
      return {
        ...next,
        tools: state.tools.map((tool) =>
          tool.id === event.id
            ? {
                ...tool,
                done: true,
                isError: event.isError,
                output: event.output ?? tool.output,
                details: event.details ?? tool.details,
                summary: event.summary,
              }
            : tool,
        ),
      };
    case 'compact': {
      if (event.phase === 'start') {
        return {
          ...next,
          blocks: [
            ...state.blocks,
            {
              kind: 'compact',
              status: 'running',
              before: event.tokensBefore ?? null,
              after: null,
            },
          ],
        };
      }
      let open = state.blocks.length - 1;
      while (open >= 0) {
        const block = state.blocks[open];
        if (block.kind === 'compact' && block.status === 'running') break;
        open -= 1;
      }
      const started = state.blocks[open];
      if (started?.kind !== 'compact') return next;
      const blocks = [...state.blocks];
      blocks[open] = {
        kind: 'compact',
        status: event.phase === 'done' ? 'done' : 'failed',
        before: event.tokensBefore ?? started.before,
        after: event.tokensAfter ?? null,
      };
      return { ...next, blocks };
    }
    case 'user_message':
      return state.blocks.some(
        (block) => block.kind === 'steer' && block.id === event.pendingId,
      )
        ? next
        : {
            ...next,
            blocks: [
              ...state.blocks,
              {
                kind: 'steer',
                id: event.pendingId,
                ...(event.composerContent
                  ? steered(event.composerContent)
                  : { text: event.text, mentions: [] }),
                imageCount: event.images?.length ?? 0,
                attachments: event.attachments ?? [],
                at: event.injectedAt ?? null,
              },
            ],
          };
    case 'done':
    case 'cancelled':
    case 'error':
      return {
        ...next,
        terminal: event.type,
        error: event.type === 'error' ? event.message : null,
        stopReason: event.type === 'done' ? (event.stopReason ?? null) : null,
        // The run ended: a compaction it left open did not finish.
        blocks: next.blocks.map((block) =>
          block.kind === 'compact' && block.status === 'running'
            ? { ...block, status: 'failed' as const }
            : block,
        ),
        pendingAsk: null,
        pendingEnv: null,
      };
    default:
      return next;
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function question(value: unknown): boolean {
  return (
    record(value) &&
    typeof value.id === 'string' &&
    typeof value.prompt === 'string' &&
    typeof value.allowMultiple === 'boolean' &&
    Array.isArray(value.options) &&
    value.options.every(
      (option) =>
        record(option) &&
        typeof option.id === 'string' &&
        typeof option.label === 'string',
    )
  );
}
function validEvent(value: unknown): value is AgentStreamEvent {
  if (!record(value)) return false;
  switch (value.type) {
    case 'assistant_start':
    case 'turn_end':
    case 'cancelled':
      return true;
    case 'done':
      return (
        value.stopReason === undefined || typeof value.stopReason === 'string'
      );
    case 'text':
    case 'thinking':
      return typeof value.delta === 'string';
    case 'error':
      return typeof value.message === 'string';
    case 'ask':
      return (
        typeof value.askId === 'string' &&
        Array.isArray(value.questions) &&
        value.questions.every(question)
      );
    case 'ask_answered':
      return typeof value.askId === 'string';
    case 'env_request':
      return (
        typeof value.requestId === 'string' &&
        typeof value.reason === 'string' &&
        Array.isArray(value.variables) &&
        value.variables.every(
          (item) =>
            record(item) &&
            typeof item.key === 'string' &&
            typeof item.description === 'string' &&
            typeof item.secret === 'boolean',
        )
      );
    case 'env_stored':
      return (
        typeof value.requestId === 'string' &&
        Array.isArray(value.variables) &&
        value.variables.every(
          (item) =>
            record(item) &&
            typeof item.key === 'string' &&
            typeof item.secret === 'boolean',
        )
      );
    case 'tool_start':
      return (
        typeof value.id === 'string' &&
        typeof value.name === 'string' &&
        'args' in value
      );
    case 'user_message':
      return (
        typeof value.pendingId === 'string' &&
        typeof value.text === 'string' &&
        (value.images === undefined || Array.isArray(value.images)) &&
        (value.injectedAt === undefined ||
          typeof value.injectedAt === 'string') &&
        (value.composerContent === undefined ||
          Array.isArray(value.composerContent)) &&
        (value.attachments === undefined ||
          (Array.isArray(value.attachments) &&
            value.attachments.every(
              (item) =>
                record(item) &&
                typeof item.id === 'string' &&
                typeof item.name === 'string',
            )))
      );
    case 'tool_update':
      return (
        typeof value.id === 'string' &&
        typeof value.name === 'string' &&
        typeof value.output === 'string'
      );
    case 'tool_end':
      return (
        typeof value.id === 'string' &&
        typeof value.name === 'string' &&
        typeof value.isError === 'boolean' &&
        (value.output === undefined || typeof value.output === 'string')
      );
    case 'compact':
      return (
        (value.reason === 'threshold' || value.reason === 'overflow') &&
        (value.phase === 'start' ||
          value.phase === 'done' ||
          value.phase === 'failed') &&
        [value.tokensBefore, value.tokensAfter].every(
          (tokens) => tokens === undefined || typeof tokens === 'number',
        )
      );
    default:
      return false;
  }
}
export function parseRunStreamEvent(input: string): RunStreamEvent {
  let value: unknown;
  try {
    value = JSON.parse(input);
  } catch {
    throw new UiError(
      'invalid_response',
      'The instance sent an invalid stream event.',
    );
  }
  if (
    !record(value) ||
    !Number.isSafeInteger(value.seq) ||
    Number(value.seq) < 1 ||
    !validEvent(value.event)
  ) {
    throw new UiError(
      'invalid_response',
      'The instance sent an invalid stream event.',
    );
  }
  return { seq: Number(value.seq), event: value.event };
}

/** Incremental SSE parsing: comments, CR/LF/CRLF, multi-line data, split UTF-8. */
export class SseParser {
  private line = '';
  private data: string[] = [];
  private dataLength = 0;
  private previousCR = false;
  private decoder = new TextDecoder();
  constructor(
    private readonly emit: (data: string) => void,
    private readonly maxEventSize = 2 * 1024 * 1024,
  ) {}

  push(bytes: Uint8Array): void {
    this.consume(this.decoder.decode(bytes, { stream: true }));
  }
  finish(): void {
    this.consume(this.decoder.decode());
    // SSE only dispatches complete, blank-line-terminated events. A torn tail
    // is discarded and recovered by replay from the last delivered sequence.
  }
  private consume(text: string): void {
    for (const char of text) {
      if (char === '\n' && this.previousCR) {
        this.previousCR = false;
        continue;
      }
      this.previousCR = char === '\r';
      if (char === '\r' || char === '\n') {
        this.consumeLine(this.line);
        this.line = '';
      } else this.line += char;
      if (this.line.length + this.dataLength > this.maxEventSize) {
        throw new UiError(
          'invalid_response',
          'The instance sent an oversized stream event.',
        );
      }
    }
  }
  private consumeLine(line: string): void {
    if (line === '') {
      if (this.data.length) this.emit(this.data.join('\n'));
      this.data = [];
      this.dataLength = 0;
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') {
      this.data.push(value);
      this.dataLength += value.length + 1;
    }
  }
}

export type StreamOptions = {
  after?: number;
  signal?: AbortSignal;
  /** Server heartbeats arrive every 20 seconds, even while a run is blocked. */
  idleTimeoutMs?: number;
  /** Bounds initial connection independently from the live body watchdog. */
  headerTimeoutMs?: number;
  /** The instance took the request and the stream is open: events follow,
   * or only heartbeats while the run waits. */
  onOpen?: () => void;
  onEvent: (packet: RunStreamEvent) => void;
};
export type StreamResult = {
  reason: 'terminal' | 'disconnected';
  lastSeq: number;
};

/** How `readEventStream` reads a response. */
export type EventStreamOptions = {
  signal?: AbortSignal;
  /** The longest quiet stretch, in ms, before the connection counts as
   * dead; the instance sends a heartbeat every 20 seconds. */
  idleTimeoutMs: number;
  /** The response is an event stream, about to be read. */
  onOpen?: () => void;
  /** One event's data. `true` ends the reading: nothing after it counts. */
  onData: (data: string) => boolean | void;
  /** The connection stopped responding. */
  idleMessage: string;
  /** The connection broke. */
  brokenMessage: string;
};

/** How long the chunks of a response may take, and what to say when they do
 * not come. */
export type ChunkOptions = Pick<
  EventStreamOptions,
  'signal' | 'idleTimeoutMs' | 'idleMessage' | 'brokenMessage'
>;

/**
 * Gives `take` a body's chunks as they come, to its end or until `take`
 * answers `true`, and says whether it was `take` that ended it. A quiet
 * connection and a broken one fail as `stream_interrupted`, an abort as
 * `cancelled`; an `UiError` of `take` goes through.
 */
export async function readChunks(
  body: ReadableStream<Uint8Array>,
  options: ChunkOptions,
  take: (chunk: Uint8Array) => boolean | void,
): Promise<boolean> {
  const { idleTimeoutMs } = options;
  if (!Number.isFinite(idleTimeoutMs) || idleTimeoutMs <= 0) {
    throw new RangeError('Stream idle timeout must be positive.');
  }
  let lastActivity = Date.now();
  const reader = body.getReader();
  let cancellationRequested = false;
  const cancelReader = () => {
    if (cancellationRequested) return;
    cancellationRequested = true;
    // A broken native transport can leave cancel() pending too. Request cleanup
    // without making foreground reconnect or explicit cancellation wait on it.
    void reader.cancel().catch(() => undefined);
  };
  const readNext = () =>
    new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
      };
      const interrupt = (error: UiError) => {
        if (settled) return;
        settled = true;
        cleanup();
        cancelReader();
        reject(error);
      };
      const onAbort = () => interrupt(new UiError('cancelled', 'Cancelled.'));
      const timer = setTimeout(
        () => interrupt(new UiError('stream_interrupted', options.idleMessage)),
        // Clamped: a wall clock set back must not stretch the wait.
        Math.min(
          idleTimeoutMs,
          Math.max(0, idleTimeoutMs - (Date.now() - lastActivity)),
        ),
      );
      options.signal?.addEventListener('abort', onAbort, { once: true });
      if (options.signal?.aborted) {
        onAbort();
        return;
      }
      reader.read().then(
        (result) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(result);
        },
        (error: unknown) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(error);
        },
      );
    });
  try {
    throwIfAborted(options.signal);
    for (;;) {
      const { done, value } = await readNext();
      throwIfAborted(options.signal);
      if (done) return false;
      if (value?.byteLength) {
        lastActivity = Date.now();
        if (take(value) === true) return true;
      }
    }
  } catch (error) {
    throwIfAborted(options.signal);
    if (error instanceof UiError) throw error;
    throw new UiError('stream_interrupted', options.brokenMessage);
  } finally {
    cancelReader();
    reader.releaseLock();
  }
}

/**
 * Reads one SSE response to its end, or until `onData` ends it: `ended`
 * when the instance closed it, `stopped` when `onData` did. A quiet
 * connection, a broken one and an unreadable event fail as
 * `stream_interrupted` or the `UiError` the event raised; an abort is
 * `cancelled`.
 */
export async function readEventStream(
  response: Response,
  options: EventStreamOptions,
): Promise<'ended' | 'stopped'> {
  if (options.signal?.aborted) {
    void response.body?.cancel().catch(() => undefined);
    throwIfAborted(options.signal);
  }
  if (
    !response.ok ||
    !response.headers
      .get('content-type')
      ?.toLowerCase()
      .startsWith('text/event-stream') ||
    !response.body
  ) {
    // Not followed: a body left open (a proxy's page) would hold the
    // connection while the caller connects again.
    void response.body?.cancel().catch(() => undefined);
    throw new UiError(
      'invalid_response',
      'The instance did not return an event stream.',
      response.status,
    );
  }
  options.onOpen?.();
  let stopped = false;
  const parser = new SseParser((data) => {
    if (stopped) return;
    if (options.onData(data) === true) stopped = true;
  });
  await readChunks(response.body, options, (chunk) => {
    parser.push(chunk);
    return stopped;
  });
  if (!stopped) parser.finish();
  return stopped ? 'stopped' : 'ended';
}

/** One connection only. The caller controls backoff/foreground reconnects. */
export async function streamRunEvents(
  response: Response,
  options: StreamOptions,
): Promise<StreamResult> {
  let lastSeq = options.after ?? 0;
  const end = await readEventStream(response, {
    signal: options.signal,
    onOpen: options.onOpen,
    idleTimeoutMs: options.idleTimeoutMs ?? 45_000,
    idleMessage:
      'The connection stopped responding. Reconnect to resume this run.',
    brokenMessage:
      'The connection was interrupted. Reconnect to resume this run.',
    onData: (data) => {
      const packet = parseRunStreamEvent(data);
      if (packet.seq <= lastSeq) return false;
      if (packet.seq !== lastSeq + 1) {
        throw new UiError(
          'invalid_response',
          'The event stream has a gap. Reload the chat and replay this run.',
        );
      }
      options.onEvent(packet);
      lastSeq = packet.seq;
      return ['done', 'cancelled', 'error'].includes(packet.event.type);
    },
  });
  return { reason: end === 'stopped' ? 'terminal' : 'disconnected', lastSeq };
}
