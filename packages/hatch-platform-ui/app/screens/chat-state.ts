/**
 * One open chat: its stored transcript, the run it follows live, the
 * question and the environment request it shows, the attachments and the
 * model of the next message, sending (into the chat's tray while a run
 * works), the tray's messages and replaying a failed turn.
 */
import { batch, cleanup, computed, effect, signal, untracked } from 'nsh';
import {
  REFUSED_RETRY_MS,
  UiError,
  UnauthenticatedError,
} from '../core/errors';
import type { AskDraft, ComposerMention } from '@hatch/ui';
import type {
  EnvEntry,
  MessageImage,
  NewMessage,
  PendingResult,
  RunCreated,
} from '../core/instance';
import type { MessageMode } from '../core/account';
import type { AppMention, MessageText } from '../core/mentions';
import type {
  ModelSelection,
  PendingMessage,
  PendingMessages,
} from '../core/types';
import { initialStreamState, reduceStreamEvent } from '../core/stream';
import type { StreamState } from '../core/stream';
import { newestAnswers } from '../core/promises';
import {
  askKey,
  envKey,
  liveItems,
  replySaved,
  storedItems,
  userMessageIndex,
} from '../core/transcript';
import type { ChatItem } from '../core/transcript';
import { withoutRefusedLevel } from '../core/types';
import type { AskAnswer, SessionDetail } from '../core/types';
import { PHOTO_TYPES } from '../core/attachment-limits';
import type { HandedFile, LocalFile } from '../host/api';
import { base64Of } from '../core/bytes';
import type { Ctx } from './context';
import { chatErrorText, isCancelled, randomId } from './context';
import { sameModel } from './models-state';

/** What the user typed for one environment request, in memory only: never
 * stored, logged or sent anywhere but the request's run. `private` keeps
 * a value from the model, as the Web's "Keep private" (by key, else what
 * the Agent asked for). */
export type EnvDraft = {
  /** The run that asked: what was typed goes once it ends. */
  runId: string;
  values: Record<string, string>;
  private: Record<string, boolean>;
};

/** A file of the next message. */
export type Upload = {
  id: string;
  name: string;
  size: number;
  image: boolean;
  /** 0–1 while it uploads or is read; 1 once ready. */
  progress: number;
  /** A file: the instance's id once stored. */
  storedId: string | null;
  /** A photo: the image the message carries, once read. */
  inline: MessageImage | null;
  /**
   * `too_large`: over the 25 MB a file may have; `limit`: past the six
   * photos or six files of a message; `photo`: a photo the model cannot
   * take (its type, or past the photos' size budget); `folder`,
   * `remote` and `unreadable`: pasted or dropped, and a folder, on a
   * network share, or not to be read; `upload`: the upload or the read failed.
   */
  failed:
    | 'too_large'
    | 'limit'
    /** The message's photos together. */
    | 'full'
    | 'photo'
    | 'folder'
    | 'remote'
    | 'unreadable'
    | 'upload'
    | null;
};

/** What a message carries, as the instance's run API limits it: six
 * photos and files together. */
const MAX_ATTACHMENTS = 6;
const MAX_PHOTO_CHARS = 8_000_000;
/** The photos of one message together, inside the 25 MB request. */
const MAX_PHOTOS_CHARS = 24_000_000;

/** Whether an upload goes with the next message. */
export function ready(upload: Upload): boolean {
  return !upload.failed && (upload.storedId !== null || upload.inline !== null);
}

/** All of a stream's bytes, reporting how many came. */
async function readAll(
  stream: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onRead: (read: number) => void,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const cancel = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw new UiError('cancelled', 'Cancelled.');
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
      onRead(total);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

/** Re-reads of a chat after its run ended, until the reply is saved. */
const SETTLE_DELAYS_MS = [0, 1000, 2000, 4000, 8000];
/** Waits between reconnects of a broken event stream. */
const RECONNECT_DELAYS_MS = [500, 1000, 2000, 5000, 10_000];
/** Waits before reading a chat again after a read of a change failed. */
const CHANGE_RETRY_DELAYS_MS = [2000, 5000, 15_000, 30_000];
/** Reads of an idle chat whose tray waits, or whose automatic retry is
 * due: the instance starts the run on its own. */
const DELIVERY_DELAYS_MS = [1500, 1500, 3000, 5000, 10_000];
/** After a scheduled automatic retry is due, the chat is read again. */
const AUTO_RETRY_READ_MS = 1500;

const modelKey = (model: ModelSelection) =>
  JSON.stringify([model.providerId, model.modelId]);

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What the user typed, picked and attached in a chat and did not send yet.
 * Its owner keeps it, so leaving the chat and coming back loses nothing. */
export function createDraft() {
  return {
    /** What is typed in the composer. */
    text: signal(''),
    /** The Apps `text` mentions, as the composer keeps them. */
    mentions: signal<ComposerMention[]>([]),
    uploads: signal<Upload[]>([]),
    /** The model the user picked for this chat's next messages; `null`
     * replies with the chat's own (`detail`), else the instance's default. */
    picked: signal<ModelSelection | null>(null),
    /** The answers drafted to each question. */
    askDrafts: signal<Record<string, AskDraft>>({}),
    /** What each file was picked as, to upload it again. */
    sources: new Map<string, LocalFile>(),
    /** Files of a message whose send was ambiguous, by the id it went
     * under: a changed draft uploads them again, since one upload belongs to
     * one message. */
    sentWith: new Map<string, string>(),
    /** The draft last sent and its id: every send of an unchanged draft
     * carries the same id, so the instance takes it once; a changed draft is
     * a new message with a new id. `model` is null once the instance stopped
     * offering it: the next send looks up the current default, under the
     * same id. `mentions` name the Apps as they were at the first send: an
     * App renamed since does not make it another message. */
    sent: null as {
      key: string;
      mentions: AppMention[];
      clientMessageId: string;
      model: ModelSelection | null;
    } | null,
  };
}

export type ChatDraft = ReturnType<typeof createDraft>;

/**
 * `changed` names the chat's latest change as the list last read it (its
 * time and activity): a change made elsewhere, while no run of this chat
 * is followed, reads the chat again.
 */
/** A failure the chat shows above its composer. */
export type ChatProblem = { title: string; detail: string | null };

export function createChat(
  ctx: Ctx,
  sessionId: string,
  onChange: () => void,
  changed: () => string | null = () => null,
  unsent: ChatDraft = createDraft(),
) {
  const { text, mentions, uploads, picked, askDrafts, sources, sentWith } =
    unsent;
  const detail = signal<SessionDetail | null>(null);
  const loadError = signal<unknown>(null);
  /** The run followed live and what its stream showed. */
  const live = signal<{ runId: string; state: StreamState } | null>(null);
  const reconnecting = signal(false);
  /** Answers this device sent, by question. */
  const answers = signal<Record<string, AskAnswer[]>>({});
  const answering = signal(false);
  const sending = signal(false);
  /** The steps the user opened, by key. */
  const openSteps = signal<ReadonlySet<string>>(new Set());
  /** A change to the tray is out: one at a time. */
  const trayBusy = signal(false);
  /** The environment values typed, by request: see `EnvDraft`. */
  const envDrafts = signal<Record<string, EnvDraft>>({});
  /** The environment request whose values are being sent. */
  const envSending = signal<string | null>(null);
  /**
   * The chat's latest failure, shown above the composer (as Mobile shows
   * it) rather than as a toast, which would sit on the composer and its
   * Send button. Kept as a function so it is translated as it shows.
   */
  const problem = signal<(() => ChatProblem) | null>(null);
  /** Shows a failure: `title` names what failed (else the error is the
   * whole message) and `why` says why, as an error or a sentence. */
  function report(title: (() => string) | null, why: unknown) {
    const reason = () =>
      typeof why === 'function' ? why() : chatErrorText(why);
    problem.set(() =>
      title
        ? { title: title(), detail: reason() }
        : { title: reason(), detail: null },
    );
  }
  const retrying = signal(false);
  const stoppingRetry = signal(false);
  /** The instance's clock minus this device's, from the chat's last read:
   * the automatic retry's time is the instance's. */
  const clockOffset = signal(0);
  let alive = true;
  let following: string | null = null;
  /** The run whose requests take typed values: the one followed, until
   * its stream ends. A request still shown after that (until the chat is
   * read again) waits no more. */
  let envRun: string | null = null;
  let controller: AbortController | null = null;
  /** The model the instance last refused for this chat: while the chat
   * still names it, replies take the default instead. */
  const refusedModel = signal<string | null>(null);
  const uploadControllers = new Map<string, AbortController>();
  /** Pasted and dropped files not looked at yet: what they are decides
   * whether they take a place in the message. */
  const looking = new Set<string>();
  const lifetime = new AbortController();
  /** Changes to the tray made here: a read that began before one shows
   * the tray that change answered with, not its own older one. */
  let trayWrites = 0;
  let deliveryTimer: ReturnType<typeof setTimeout> | undefined;
  let deliveryWaits = 0;
  let autoRetryTimer: ReturnType<typeof setTimeout> | undefined;
  /** Reads since the automatic retry fell due, for their backoff. */
  let overdueReads = 0;

  cleanup(() => {
    alive = false;
    lifetime.abort();
    controller?.abort();
    for (const upload of uploadControllers.values()) upload.abort();
    clearTimeout(deliveryTimer);
    clearTimeout(autoRetryTimer);
    // The typed secrets go with the chat.
    envDrafts.set({});
  });

  /** Waits for the host to replace the token the instance refused: `true`
   * once it has (at once if it already did), `false` if `signal` ends
   * first. */
  const tokenWaiters = new Set<() => void>();
  effect(() => {
    ctx.token();
    untracked(() => {
      // A waiter that resolves leaves the set: a Set iterates on past it.
      for (const waiter of tokenWaiters) waiter();
    });
  });
  function tokenReplaced(refused: string | null, signal: AbortSignal) {
    return new Promise<boolean>((resolve) => {
      let late = false;
      const check = () => {
        const over = !alive || signal.aborted;
        if (!over && !late && untracked(ctx.token) === refused) return;
        clearTimeout(timer);
        tokenWaiters.delete(check);
        signal.removeEventListener('abort', check);
        resolve(!over);
      };
      const timer = setTimeout(() => {
        late = true;
        check();
      }, REFUSED_RETRY_MS);
      tokenWaiters.add(check);
      signal.addEventListener('abort', check, { once: true });
      check();
    });
  }

  let reopening = false;
  // Reads may overlap (the list saw a change while the first one was out):
  // only the newest one's answer is shown.
  const readChat = newestAnswers(() => ctx.instance.session(sessionId));
  /** The chat as this read found it; `null` when it failed, or when a read
   * started after it already answered. */
  async function reload(): Promise<SessionDetail | null> {
    const writes = trayWrites;
    try {
      let next = await readChat();
      if (!alive || next === null) return null;
      if (writes !== trayWrites)
        next = { ...next, pending: untracked(detail)?.pending ?? next.pending };
      const read = next;
      batch(() => {
        detail.set(read);
        loadError.set(null);
        if (read.serverTime)
          clockOffset.set(Date.parse(read.serverTime) - Date.now());
        settleLive(read);
      });
      watchDelivery(read);
      watchAutoRetry(read);
      return next;
    } catch (error) {
      if (!alive || isCancelled(error)) return null;
      loadError.set(error);
      if (error instanceof UnauthenticatedError && !reopening) {
        // Read it again with the host's new token.
        reopening = true;
        void tokenReplaced(error.token, lifetime.signal).then((replaced) => {
          reopening = false;
          if (replaced) void open();
        });
      }
      return null;
    }
  }

  /**
   * A live reply no run follows any more, squared with what the chat now
   * holds: gone once its reply is saved (or the run is gone), and ended as
   * its run ended when that run is no longer active, so the composer is
   * not left waiting on it. Its reply stays shown until it is saved.
   */
  function settleLive(next: SessionDetail) {
    const current = untracked(live);
    if (!current || following !== null) return;
    if (next.activeRun?.id === current.runId) return;
    const run = next.runs.find((entry) => entry.id === current.runId);
    if (!run || replySaved(next.messages, run.userTurn)) {
      live.set(null);
      return;
    }
    if (
      current.state.terminal !== null ||
      run.status === 'running' ||
      run.status === 'blocked'
    )
      return;
    live.set({
      runId: current.runId,
      state: {
        ...current.state,
        terminal:
          run.status === 'completed'
            ? 'done'
            : run.status === 'cancelled'
              ? 'cancelled'
              : 'error',
        error:
          run.status === 'failed' || run.status === 'interrupted'
            ? run.error
            : null,
        pendingAsk: null,
        pendingEnv: null,
      },
    });
  }

  /** Reads the chat until the followed run's reply is saved, then lets the
   * live reply go. A stopped run may end before its reply is saved: the
   * live reply stays until it is. */
  async function settle(runId: string) {
    for (const delay of SETTLE_DELAYS_MS) {
      if (delay) await sleep(delay);
      if (!alive || following !== runId) return;
      const next = await reload();
      if (!next) continue;
      if (next.activeRun && next.activeRun.id !== runId) {
        void follow(next.activeRun.id);
        return;
      }
      const run = next.runs.find((entry) => entry.id === runId);
      if (!run || replySaved(next.messages, run.userTurn)) {
        if (following === runId) live.set(null);
        release(runId);
        return;
      }
    }
    // No reply came (the run failed or stopped before it answered): its
    // ending stays shown, and the chat follows what happens next.
    release(runId);
  }

  /** The run is followed no more: the chat reads a change the list saw
   * meanwhile, and what it sees change next. */
  function release(runId: string) {
    if (following !== runId) return;
    following = null;
    readPendingChange();
    const now = untracked(detail);
    if (now) watchDelivery(now);
  }

  /**
   * An idle chat whose tray waits (not paused): the instance starts the
   * run that delivers it on its own, so the chat is read until that run
   * shows (and is followed) or the tray empties.
   */
  function watchDelivery(next: SessionDetail) {
    if (deliveryTimer !== undefined || following !== null) return;
    if (
      next.activeRun ||
      next.pending.paused ||
      next.pending.messages.length === 0
    ) {
      deliveryWaits = 0;
      return;
    }
    const delay =
      DELIVERY_DELAYS_MS[
        Math.min(deliveryWaits, DELIVERY_DELAYS_MS.length - 1)
      ];
    deliveryWaits += 1;
    deliveryTimer = setTimeout(() => {
      deliveryTimer = undefined;
      if (alive && following === null) void open();
    }, delay);
  }

  /** A scheduled automatic retry starts a run on the instance: the chat is
   * read once it is due, to follow it, and less often while the instance
   * has not started it yet. */
  function watchAutoRetry(next: SessionDetail) {
    clearTimeout(autoRetryTimer);
    autoRetryTimer = undefined;
    const at = next.retry?.nextRetryAt;
    if (!at || next.activeRun) {
      overdueReads = 0;
      return;
    }
    const due = Date.parse(at) - untracked(clockOffset) - Date.now();
    let delay = due + AUTO_RETRY_READ_MS;
    if (due > 0) overdueReads = 0;
    else {
      delay =
        DELIVERY_DELAYS_MS[
          Math.min(overdueReads, DELIVERY_DELAYS_MS.length - 1)
        ];
      overdueReads += 1;
    }
    autoRetryTimer = setTimeout(() => {
      autoRetryTimer = undefined;
      if (alive && following === null) void open();
    }, delay);
  }

  /** Follows a run's events, replaying them from the start, and
   * reconnecting where the stream breaks off. */
  async function follow(runId: string): Promise<void> {
    if (following === runId) return;
    following = runId;
    // One run works at a time: a run followed now means any other ended,
    // and what was typed for it goes.
    forgetEnvDrafts((draft) => draft.runId !== runId);
    envRun = runId;
    controller?.abort();
    const own = new AbortController();
    controller = own;
    let state = initialStreamState();
    live.set({ runId, state });
    /** The last event shown before the stream started over from the run's
     * start: the chat reconnects until the replay is back there. */
    let replayTo = 0;
    const caughtUp = () => {
      if (state.lastSeq >= replayTo) reconnecting.set(false);
    };
    let attempt = 0;
    let streamErrors = 0;
    while (alive && !own.signal.aborted) {
      try {
        const result = await ctx.instance.streamRun(runId, {
          after: state.lastSeq,
          signal: own.signal,
          // A run that waits (on a question, on values) sends only
          // heartbeats: the stream is back once it opens.
          onOpen: caughtUp,
          onEvent: (packet) => {
            state = reduceStreamEvent(state, packet);
            attempt = 0;
            caughtUp();
            // Values typed for a request the run has taken are forgotten
            // at once, whoever gave them.
            if (packet.event.type === 'env_stored') {
              const taken = packet.event.requestId;
              forgetEnvDrafts((_draft, requestId) => requestId === taken);
            }
            if (following === runId) live.set({ runId, state });
          },
        });
        reconnecting.set(false);
        if (result.reason === 'terminal') {
          if (state.terminal !== 'error') break;
          // The instance ends a stream with an error event of its own when
          // it cannot read the run (its numbering takes the next event's
          // place): while the run is still active, follow it again from
          // its start, keeping what is shown.
          // A read that failed tells nothing: the run is followed again,
          // and its replay ends as the run did.
          const now = await reload();
          if (!alive || own.signal.aborted) return;
          if (now && now.activeRun?.id !== runId) break;
          live.set({ runId, state: { ...state, terminal: null, error: null } });
          // Shown up to the event before the error.
          replayTo = Math.max(replayTo, state.lastSeq - 1);
          state = initialStreamState();
          reconnecting.set(true);
          await sleep(
            RECONNECT_DELAYS_MS[
              Math.min(streamErrors, RECONNECT_DELAYS_MS.length - 1)
            ],
          );
          streamErrors += 1;
          continue;
        }
      } catch (error) {
        if (isCancelled(error) || own.signal.aborted) return;
        if (error instanceof UnauthenticatedError) {
          // Go on where the stream stopped once the host has a new token.
          reconnecting.set(false);
          if (!(await tokenReplaced(error.token, own.signal))) return;
          continue;
        }
        // The instance no longer has the run (or lets this user see it):
        // stop following and read the chat again.
        if (
          error instanceof UiError &&
          (error.code === 'not_found' || error.code === 'forbidden')
        )
          break;
        if (error instanceof UiError && error.code === 'invalid_response') {
          // A gap or an unreadable event: replay the run from its start.
          replayTo = Math.max(replayTo, state.lastSeq);
          state = initialStreamState();
        }
      }
      reconnecting.set(true);
      await sleep(
        RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)],
      );
      attempt += 1;
    }
    reconnecting.set(false);
    if (!alive || own.signal.aborted) return;
    // The run ended, or this user can no longer see it: its requests wait
    // no more.
    if (envRun === runId) envRun = null;
    forgetEnvDrafts((draft) => draft.runId === runId);
    onChange();
    await settle(runId);
  }

  async function open() {
    const next = await reload();
    if (next?.activeRun) void follow(next.activeRun.id);
  }

  // A change the list saw that this chat did not make: another device
  // sent a message or started a run. A followed run's own reads (`settle`)
  // see what changed while it ran.
  // One seen while a run is followed or a message is sent waits until
  // that ends: the read it made may have come before the change. A read
  // that fails is made again after a while: the list reports the change
  // only once.
  let seenChange = untracked(changed);
  let changePending = false;
  let changeRetries = 0;
  let changeRetrying = false;
  function readPendingChange() {
    if (
      !changePending ||
      changeRetrying ||
      following !== null ||
      untracked(sending)
    )
      return;
    changePending = false;
    void open().then(() => {
      if (!alive) return;
      if (untracked(loadError) === null) {
        changeRetries = 0;
        return;
      }
      changePending = true;
      changeRetrying = true;
      const delay =
        CHANGE_RETRY_DELAYS_MS[
          Math.min(changeRetries, CHANGE_RETRY_DELAYS_MS.length - 1)
        ];
      changeRetries += 1;
      void sleep(delay).then(() => {
        changeRetrying = false;
        if (alive) readPendingChange();
      });
    });
  }
  effect(() => {
    const change = changed();
    untracked(() => {
      if (change === null || change === seenChange) return;
      seenChange = change;
      changePending = true;
      readPendingChange();
    });
  });

  const running = computed(() => {
    const current = live();
    if (current) return current.state.terminal === null;
    return detail()?.activeRun != null;
  });

  /** Whether a message now joins the tray: a run works, or a retry is
   * starting one. */
  const busy = computed(() => running() || retrying());

  /** The failed turn a retry replays, as the instance offers it, while
   * nothing runs and its message is still in the transcript. */
  const retryable = computed(() => {
    const current = detail();
    const retry = current?.retry;
    if (!current || !retry || running()) return null;
    return userMessageIndex(current.messages, retry.userTurn) === -1
      ? null
      : retry;
  });

  /** The rows the thread shows. */
  const items = computed<ChatItem[]>(() => {
    const current = detail();
    if (!current) return [];
    const shown = live();
    // The run followed live tells how it ended itself.
    const rows = storedItems(
      current.messages,
      current.runs,
      shown?.runId ?? null,
    );
    const answered = new Set(Object.keys(answers()));
    const active = current.activeRun;
    if (active?.answeredAskId) answered.add(active.answeredAskId);
    if (shown) {
      // A run that ended without taking a steered message hands it back
      // to the tray: it shows there, not in the run's reply as well.
      const back =
        active?.id === shown.runId
          ? new Set<string>()
          : new Set(current.pending.messages.map((message) => message.id));
      const state = back.size
        ? {
            ...shown.state,
            blocks: shown.state.blocks.filter(
              (block) => block.kind !== 'steer' || !back.has(block.id),
            ),
          }
        : shown.state;
      rows.push(...liveItems(shown.runId, state, answered));
    }
    // Before the replay reaches them, the open question and environment
    // request come from the chat.
    if ((!shown || shown.state.lastSeq === 0) && active?.pendingAsk)
      rows.push({
        kind: 'ask',
        key: askKey(active.id, active.pendingAsk.askId),
        askId: active.pendingAsk.askId,
        questions: active.pendingAsk.questions,
        answered: answered.has(active.pendingAsk.askId),
      });
    if ((!shown || shown.state.lastSeq === 0) && active?.pendingEnvRequest)
      rows.push({
        kind: 'env',
        key: envKey(active.id, active.pendingEnvRequest.requestId),
        runId: active.id,
        ...active.pendingEnvRequest,
      });
    const retry = retryable();
    if (retry) rows.push({ kind: 'retry', key: `retry/${retry.runId}`, retry });
    for (const appId of current.appIds)
      rows.push({ kind: 'app', key: `app/${appId}`, appId });
    if (reconnecting())
      rows.push({
        kind: 'notice',
        key: 'notice/reconnecting',
        notice: 'reconnecting',
        detail: null,
      });
    return rows;
  });

  /** The tray as it shows: a message the live reply already took in
   * leaves it before the chat is read again. A tray read once that run
   * ended is the instance's own word: a message the run took in but did
   * not save is back in it. */
  const pending = computed<PendingMessages>(() => {
    const current = detail();
    const tray = current?.pending ?? { paused: false, messages: [] };
    const shown = live();
    if (!shown || current?.activeRun?.id !== shown.runId) return tray;
    const blocks = shown.state.blocks;
    const taken = new Set(
      blocks.flatMap((block) => (block.kind === 'steer' ? [block.id] : [])),
    );
    return taken.size
      ? {
          ...tray,
          messages: tray.messages.filter((message) => !taken.has(message.id)),
        }
      : tray;
  });

  /** The model the next message uses, as the picker shows it: the one
   * picked here, else the chat's own unless the instance refused it;
   * `null` is the instance's default. The chat's own model picked without a
   * level (one the instance refused) runs with the level the chat stores. */
  const model = computed<ModelSelection | null>(() => {
    const chosen = picked();
    const current = detail();
    const own =
      current?.providerId && current.modelId
        ? {
            providerId: current.providerId,
            modelId: current.modelId,
            thinkingLevel: current.thinkingLevel ?? undefined,
          }
        : null;
    if (chosen)
      return !chosen.thinkingLevel && sameModel(chosen, own) ? own : chosen;
    // A chat's own model the instance refused gives way to the default,
    // as the next message does (`nextModel`).
    return own && modelKey(own) !== refusedModel() ? own : null;
  });

  /** The user picked a model for this chat's next messages; new chats on
   * this device start with it too. */
  function pick(next: ModelSelection) {
    picked.set(next);
    ctx.models.remember(next);
    // A draft kept after a failed send goes with the new pick, under the
    // same id: an earlier copy that did arrive is still the same message.
    if (unsent.sent) unsent.sent.model = next;
  }

  /** The model of a message about to go: the one picked here, else the
   * chat's own unless the instance refused it, else the default. */
  async function nextModel(): Promise<{
    model: ModelSelection;
    pickedHere: boolean;
  }> {
    const chosen = untracked(picked);
    if (chosen) return { model: chosen, pickedHere: true };
    const chat = untracked(detail);
    const own =
      chat?.providerId && chat.modelId
        ? { providerId: chat.providerId, modelId: chat.modelId }
        : null;
    const current =
      own && modelKey(own) !== untracked(refusedModel)
        ? own
        : await ctx.models.defaultModel();
    if (!current) throw new UiError('no_model', 'The instance has no model.');
    return { model: current, pickedHere: false };
  }

  /** The instance no longer offers `refused`: a model picked here is
   * dropped (the user sees the refusal and the picker go back), the chat's
   * own gives way to the default. The catalog is read again. */
  function modelRefused(refused: ModelSelection) {
    if (sameModel(untracked(picked), refused)) picked.set(null);
    refusedModel.set(modelKey(refused));
    void ctx.models.load().catch(() => undefined);
  }

  /** The model of `refused` no longer offers its level: that level picked
   * here is dropped (one picked since stays), so the next message takes the model's default (or the chat's
   * own level). The catalog is read again. */
  function levelRefused(refused: ModelSelection) {
    picked.set(withoutRefusedLevel(untracked(picked), refused));
    void ctx.models.load().catch(() => undefined);
  }

  async function answer(askId: string, given: AskAnswer[]) {
    const runId = live()?.runId ?? detail()?.activeRun?.id;
    if (!runId) return;
    answering.set(true);
    try {
      await ctx.instance.answerRun(runId, askId, given);
      answers.set({ ...answers(), [askId]: given });
    } finally {
      answering.set(false);
    }
  }

  async function stop() {
    const runId = live()?.runId ?? detail()?.activeRun?.id;
    if (runId) await ctx.instance.cancelRun(runId);
  }

  function setUpload(id: string, change: Partial<Upload>) {
    uploads.set(
      untracked(uploads).map((upload) =>
        upload.id === id ? { ...upload, ...change } : upload,
      ),
    );
  }

  /** Stores a file under `attachmentId`: its stored id, or `null` when
   * it failed or was removed. */
  async function store(
    id: string,
    attachmentId: string,
    file: LocalFile,
  ): Promise<string | null> {
    const stream = file.stream;
    if (!stream || !alive) return null;
    const upload = new AbortController();
    uploadControllers.set(id, upload);
    setUpload(id, { progress: 0, storedId: null });
    try {
      const stored = await ctx.instance.uploadAttachment(
        sessionId,
        attachmentId,
        { name: file.name, type: file.type, size: file.size, stream },
        (sent) =>
          setUpload(id, { progress: Math.min(0.99, sent / (file.size || 1)) }),
        upload.signal,
      );
      setUpload(id, { progress: 1, storedId: stored.id });
      return stored.id;
    } catch (error) {
      if (!isCancelled(error)) setUpload(id, { failed: 'upload' });
      return null;
    } finally {
      uploadControllers.delete(id);
    }
  }

  /** Reads a photo into the image the message carries. */
  async function read(id: string, file: LocalFile) {
    const reading = new AbortController();
    uploadControllers.set(id, reading);
    try {
      const prepared = await file.prepare?.(reading.signal);
      if (reading.signal.aborted) return;
      if (typeof prepared === 'string') {
        setUpload(id, { failed: prepared });
        return;
      }
      const { size, type } = prepared ?? file;
      const stream = prepared ? prepared.stream() : file.stream?.();
      if (!stream) return;
      setUpload(id, { size });
      // Known before its bytes are held as text.
      if (Math.ceil(size / 3) * 4 > MAX_PHOTO_CHARS) {
        setUpload(id, { failed: 'photo' });
        return;
      }
      const bytes = await readAll(stream, reading.signal, (count) =>
        setUpload(id, { progress: Math.min(0.99, count / (size || 1)) }),
      );
      const data = base64Of(bytes);
      const others = untracked(uploads).reduce(
        (total, upload) =>
          upload.id !== id && !upload.failed && upload.inline
            ? total + upload.inline.data.length
            : total,
        0,
      );
      if (data.length > MAX_PHOTO_CHARS) setUpload(id, { failed: 'photo' });
      else if (others + data.length > MAX_PHOTOS_CHARS)
        setUpload(id, { failed: 'full' });
      else
        setUpload(id, {
          progress: 1,
          inline: { data, mimeType: type || file.type },
        });
    } catch (error) {
      if (!isCancelled(error) && !reading.signal.aborted)
        setUpload(id, { failed: 'upload' });
    } finally {
      uploadControllers.delete(id);
    }
  }

  /** Shows a file of the next message, which it holds back until it is
   * ready. */
  function add(file: { name: string; image: boolean }): string {
    const id = randomId();
    uploads.set([
      ...untracked(uploads),
      {
        id,
        name: file.name,
        size: 0,
        image: file.image,
        progress: 0,
        storedId: null,
        inline: null,
        failed: null,
      },
    ]);
    return id;
  }

  /** Takes `file` into the message, or says why not: photos are read into
   * it, files uploaded. */
  function admit(id: string, file: LocalFile) {
    const others = untracked(uploads).filter(
      (upload) => upload.id !== id && !upload.failed && !looking.has(upload.id),
    ).length;
    const failed: Upload['failed'] =
      file.problem ??
      (!file.stream && !file.prepare
        ? 'too_large'
        : others >= MAX_ATTACHMENTS
          ? 'limit'
          : file.photo && !PHOTO_TYPES.has(file.type)
            ? 'photo'
            : null);
    sources.set(id, file);
    setUpload(id, {
      image: file.image,
      // Of a photo still to be scaled, once it is.
      size: file.prepare ? 0 : file.size,
      failed,
    });
    if (failed) return;
    if (file.photo) void read(id, file);
    else void store(id, id, file);
  }

  // Files the user left the chat with before they were ready start again;
  // one there is nothing of to read again (pasted, not looked at yet) goes.
  for (const upload of untracked(uploads)) {
    if (upload.failed || ready(upload)) continue;
    const file = sources.get(upload.id);
    if (file) admit(upload.id, file);
    else removeUpload(upload.id);
  }

  /** Adds picked files. */
  function attach(files: LocalFile[]) {
    // The chat was closed while the picker showed.
    if (!alive) return;
    for (const file of files) admit(add(file), file);
  }

  /** Adds what a picker gives. A phone's picker closes at once and scales
   * the photos before it gives them, so `name` stands for them from the
   * start: a message sent meanwhile waits for them. Removed meanwhile, it
   * takes them along. */
  async function attachPicked(
    name: string,
    image: boolean,
    picking: Promise<LocalFile[]>,
  ) {
    const id = add({ name, image });
    looking.add(id);
    let files: LocalFile[] = [];
    try {
      files = await picking;
    } finally {
      batch(() => {
        const wanted = looking.has(id);
        removeUpload(id);
        if (wanted) attach(files);
      });
    }
  }

  /** Adds pasted or dropped files. They show at once, so that a message sent
   * right away waits for them. */
  async function attachHanded(files: HandedFile[]) {
    const added = files.map((file) => {
      const id = add(file);
      looking.add(id);
      return { id, found: file.look() };
    });
    for (const { id, found } of added) {
      const file = await found;
      // Gone from it: removed meanwhile.
      if (looking.delete(id) && alive) admit(id, file);
    }
  }

  function removeUpload(id: string) {
    uploadControllers.get(id)?.abort();
    looking.delete(id);
    sources.delete(id);
    sentWith.delete(id);
    uploads.set(untracked(uploads).filter((upload) => upload.id !== id));
  }

  /** The stored ids of a message's files. A file an ambiguous send of
   * another message carried is uploaded again: that message may hold it. */
  async function attachmentIdsFor(
    files: Upload[],
    clientMessageId: string,
  ): Promise<string[]> {
    const ids = await Promise.all(
      files.map(async (upload) => {
        const earlier = sentWith.get(upload.id);
        const file = sources.get(upload.id);
        if (!earlier || earlier === clientMessageId || !file)
          return upload.storedId;
        sentWith.delete(upload.id);
        return store(upload.id, randomId(), file);
      }),
    );
    if (ids.some((id) => id === null))
      throw new UiError('invalid', 'An attachment could not be stored.');
    return ids as string[];
  }

  /** The tray after a change made here, and the run it started. */
  function applyPending(result: PendingResult) {
    trayWrites += 1;
    const current = untracked(detail);
    if (current) detail.set({ ...current, pending: result.pending });
    if (result.startedRunId) {
      void follow(result.startedRunId);
      onChange();
    }
  }

  /**
   * Sends a message. `false` keeps the draft (the Composer's contract):
   * the message did not go, or may have and the chat is read first.
   * While a run works it waits in the chat's tray and is delivered in the
   * user's queue or steer mode, as on the Web and Mobile.
   */
  async function send(
    message: string,
    mentioned: readonly ComposerMention[] = [],
  ): Promise<boolean> {
    if (sending()) return false;
    sending.set(true);
    try {
      const included = untracked(uploads).filter(ready);
      const key = JSON.stringify([
        message,
        mentioned.map(({ id, start }) => [id, start]),
        included.map((upload) => upload.id),
      ]);
      // A new draft replies with the model picked here, else the chat's
      // own, as the Web and Mobile do: naming another would move the chat
      // to it. A chat without one, or whose model the instance refused,
      // takes the instance's current default. An unchanged draft goes
      // again with its own, so it is the same message.
      if (unsent.sent?.key !== key)
        unsent.sent = {
          key,
          mentions: ctx.mentionApps.withSlugs(mentioned),
          clientMessageId: randomId(),
          model: null,
        };
      const draft = unsent.sent;
      if (!draft.model) draft.model = (await nextModel()).model;
      const { clientMessageId, model } = draft;
      const files = included.filter((upload) => upload.storedId !== null);
      const next: NewMessage = {
        ...model,
        text: message,
        mentions: draft.mentions,
        attachmentIds: await attachmentIdsFor(files, clientMessageId),
        images: included.flatMap((upload) =>
          upload.inline ? [upload.inline] : [],
        ),
        clientMessageId,
      };
      // While a run works, or a retry is starting one, the message joins
      // the tray (as on the Web); an idle chat takes it at once. Every
      // send of the draft goes the same way.
      const queue = untracked(busy);
      // A model or level the instance no longer offers: the next send takes
      // another. It keeps the id and the files, since an earlier copy of
      // this send may still be on its way in; the instance leaves the
      // model and its level out of what makes two sends the same message, so
      // it takes the message once either way.
      const start = (): Promise<RunCreated | PendingResult | null> =>
        (queue
          ? ctx.instance.enqueueMessage(sessionId, next)
          : ctx.instance.createRun(sessionId, next)
        ).catch((error: unknown) => {
          if (
            error instanceof UiError &&
            (error.code === 'model_unavailable' ||
              error.code === 'level_unavailable') &&
            unsent.sent === draft
          ) {
            if (error.code === 'model_unavailable') modelRefused(model);
            else levelRefused(model);
            draft.model = null;
          }
          throw error;
        });
      let result: RunCreated | PendingResult | null;
      try {
        result = await start();
      } catch (error) {
        if (error instanceof UiError && error.code === 'conflict' && alive)
          // A run started elsewhere meanwhile: the chat follows it, and
          // the next send of the draft joins its tray.
          await open();
        if (!(error instanceof UiError && error.code === 'ambiguous_run'))
          throw error;
        if (!alive) throw error;
        // The files may belong to a message under this id now: until that
        // is settled, a changed draft uploads them again.
        for (const upload of files) sentWith.set(upload.id, clientMessageId);
        // The same message under the same id: the instance answers with
        // the first send's outcome if it arrived, so this never sends it
        // twice, and tells whether it did.
        try {
          result = await start();
        } catch (again) {
          if (again instanceof UiError && again.code === 'ambiguous_run') {
            const now = alive ? await reload() : null;
            if (now?.activeRun) void follow(now.activeRun.id);
          }
          throw again;
        }
      }
      if (unsent.sent === draft) unsent.sent = null;
      problem.set(null);
      // Only what went with the message: a file picked while it was being
      // sent stays for the next one.
      const sent = new Set(included.map((upload) => upload.id));
      for (const id of sent) {
        sources.delete(id);
        sentWith.delete(id);
      }
      uploads.set(untracked(uploads).filter((upload) => !sent.has(upload.id)));
      if (!alive) {
        // Its composer, which empties itself, is gone.
        if (untracked(text).trim() === message.trim()) {
          text.set('');
          mentions.set([]);
        }
        return true;
      }
      if (result && 'pending' in result) {
        applyPending(result);
        void reload();
        return true;
      }
      const now = await reload();
      const runId = result?.runId ?? now?.activeRun?.id;
      if (runId) void follow(runId);
      onChange();
      return true;
    } finally {
      sending.set(false);
      readPendingChange();
    }
  }

  /** One change to the tray at a time: `false` when another was on its
   * way, so this one was not sent. The chat is read after it, and after a
   * failure (the message may have been delivered meanwhile). */
  async function changeTray(
    change: () => Promise<PendingResult>,
  ): Promise<boolean> {
    if (untracked(trayBusy)) return false;
    trayBusy.set(true);
    try {
      const result = await change();
      if (alive) applyPending(result);
      return true;
    } finally {
      trayBusy.set(false);
      if (alive) void reload();
    }
  }

  const editPending = (message: PendingMessage, change: MessageText) =>
    changeTray(() =>
      ctx.instance.updatePendingMessage(sessionId, message.id, change),
    );
  const setPendingMode = (message: PendingMessage, mode: MessageMode) =>
    changeTray(() =>
      ctx.instance.updatePendingMessage(sessionId, message.id, { mode }),
    );
  const cancelPending = (message: PendingMessage) =>
    changeTray(() => ctx.instance.cancelPendingMessage(sessionId, message.id));
  /** Stops the running reply and sends this message now. */
  const sendPendingNow = (message: PendingMessage) =>
    changeTray(() => ctx.instance.sendPendingNow(sessionId, message.id));
  const resumePending = () =>
    changeTray(() => ctx.instance.resumePending(sessionId));

  /** What is typed for one environment request. */
  function setEnvDraft(
    request: { runId: string; requestId: string },
    change: (draft: EnvDraft) => EnvDraft,
  ) {
    const drafts = untracked(envDrafts);
    const { runId, requestId } = request;
    if (runId !== envRun) return;
    envDrafts.set({
      ...drafts,
      [requestId]: change(
        drafts[requestId] ?? { runId, values: {}, private: {} },
      ),
    });
  }

  /**
   * Gives a run the environment values it asked for, each kept from the
   * model unless the user turned that off. `true` once the run took them:
   * what was typed is forgotten. A request that no longer waits is a
   * `conflict` (the chat is read again).
   */
  async function submitEnv(
    item: Extract<ChatItem, { kind: 'env' }>,
  ): Promise<boolean> {
    if (untracked(envSending) !== null) return false;
    const typed = untracked(envDrafts)[item.requestId] ?? {
      runId: item.runId,
      values: {},
      private: {},
    };
    const entries: EnvEntry[] = item.variables.map((variable) => ({
      key: variable.key,
      value: Object.hasOwn(typed.values, variable.key)
        ? typed.values[variable.key]
        : '',
      secret: Object.hasOwn(typed.private, variable.key)
        ? typed.private[variable.key]
        : variable.secret,
    }));
    envSending.set(item.requestId);
    try {
      // The values go with the chat: closed, it no longer sends them.
      await ctx.instance.submitEnvironment(
        item.runId,
        item.requestId,
        entries,
        lifetime.signal,
      );
      forgetEnvDrafts((_draft, requestId) => requestId === item.requestId);
      return true;
    } catch (error) {
      if (alive && error instanceof UiError && error.code === 'conflict')
        void reload();
      throw error;
    } finally {
      envSending.set(null);
    }
  }

  /** Forgets what was typed for the requests `gone` names. Only what the
   * instance said ends a request does: a stream replaying the run from its
   * start shows the request again, and what was typed stays. */
  function forgetEnvDrafts(
    gone: (draft: EnvDraft, requestId: string) => boolean,
  ) {
    const drafts = untracked(envDrafts);
    const kept = Object.entries(drafts).filter(
      ([requestId, draft]) => !gone(draft, requestId),
    );
    if (kept.length < Object.keys(drafts).length)
      envDrafts.set(Object.fromEntries(kept));
  }

  /** Declines an environment request by stopping the run that made it,
   * only while that run still waits on it: a run started since goes on. */
  async function declineEnv(runId: string, requestId: string) {
    const waiting = untracked(items).some(
      (row) =>
        row.kind === 'env' &&
        row.runId === runId &&
        row.requestId === requestId,
    );
    if (waiting) await ctx.instance.cancelRun(runId);
  }

  /** Replays the failed turn the instance offers with the model the next
   * message would use. */
  async function retry(): Promise<void> {
    const current = untracked(detail);
    const offered = untracked(retryable);
    if (
      !current ||
      !offered ||
      untracked(retrying) ||
      untracked(sending) ||
      untracked(running)
    )
      return;
    retrying.set(true);
    try {
      const { model: chosen } = await nextModel();
      let run: RunCreated;
      try {
        run = await ctx.instance.retryRun(sessionId, current.updatedAt, chosen);
      } catch (error) {
        if (error instanceof UiError && error.code === 'model_unavailable')
          modelRefused(chosen);
        if (error instanceof UiError && error.code === 'level_unavailable')
          levelRefused(chosen);
        // The chat changed (another device retried, or a run started), or
        // the answer was lost: read it before anything else.
        if (
          alive &&
          error instanceof UiError &&
          (error.code === 'conflict' || error.code === 'ambiguous_run')
        )
          await open();
        throw error;
      }
      if (!alive) return;
      void follow(run.runId);
      void reload();
      onChange();
    } finally {
      retrying.set(false);
    }
  }

  /** Stops the chat's scheduled automatic retry. */
  async function stopAutoRetry(): Promise<void> {
    if (untracked(stoppingRetry)) return;
    stoppingRetry.set(true);
    try {
      await ctx.instance.stopAutoRetry(sessionId);
    } finally {
      stoppingRetry.set(false);
      if (alive) void reload();
    }
  }

  void open();

  return {
    problem,
    report,
    detail,
    loadError,
    items,
    running,
    busy,
    answers,
    answering,
    uploads,
    sending,
    text,
    mentions,
    askDrafts,
    openSteps,
    toggleStep: (key: string) => {
      const next = new Set(untracked(openSteps));
      if (!next.delete(key)) next.add(key);
      openSteps.set(next);
    },
    reload: open,
    answer,
    stop,
    attachPicked,
    attachHanded,
    removeUpload,
    send,
    model,
    pick,
    pending,
    trayBusy,
    editPending,
    setPendingMode,
    cancelPending,
    sendPendingNow,
    resumePending,
    envDrafts,
    envSending,
    setEnvDraft,
    submitEnv,
    declineEnv,
    retrying,
    stoppingRetry,
    clockOffset,
    retry,
    stopAutoRetry,
  };
}

export type ChatState = ReturnType<typeof createChat>;
