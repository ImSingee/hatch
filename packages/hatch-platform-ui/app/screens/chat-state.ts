/**
 * One open chat: its stored transcript, the run it follows live, the
 * question and the environment request it shows, the attachments and the
 * model of the next message, sending (into the chat's tray while a run
 * works), the tray's messages and replaying a failed turn.
 */
import { batch, cleanup, computed, effect, signal, untracked } from 'nsh';
import type { Signal } from 'nsh';
import {
  REFUSED_RETRY_MS,
  UiError,
  UnauthenticatedError,
} from '../core/errors';
import type { AskDraft, ComposerMention } from '@hatch/ui';
import type { EnvEntry, PendingResult, RunCreated } from '../core/instance';
import { otherMode } from '../core/account';
import type { MessageMode } from '../core/account';
import type { MessageText, PendingFiles } from '../core/mentions';
import type {
  ModelSelection,
  PendingMessage,
  PendingMessages,
} from '../core/types';
import { keepSameRows } from '../core/same-rows';
import { initialStreamState, reduceStreamEvent } from '../core/stream';
import type { StreamState } from '../core/stream';
import { newestAnswers } from '../core/promises';
import {
  liveItems,
  replySaved,
  runTiming,
  storedItems,
  userMessageIndex,
} from '../core/transcript';
import type { ChatItem } from '../core/transcript';
import type { WorkChoices } from '../core/work';
import { withoutRefusedLevel } from '../core/types';
import type { AskAnswer, SessionDetail } from '../core/types';
import type { LocalFile } from '../host/api';
import type { Ctx } from './context';
import { chatErrorText, isCancelled } from './context';
import { createSender } from './message-send';
import type { SentDraft } from './message-send';
import { sameModel } from './models-state';
import { createUploads } from './uploads-state';
import type { Upload } from './uploads-state';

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
    /** The message last sent, until it is known to have arrived. */
    sent: null as SentDraft | null,
  };
}

export type ChatDraft = ReturnType<typeof createDraft>;

/** A failure the chat shows above its composer. */
export type ChatProblem = { title: string; detail: string | null };

/** The latest failure. Kept as a function so it is translated as it
 * shows. */
export function createProblem() {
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
  return { problem, report };
}

/**
 * `changed` names the chat's latest change as the list last read it (its
 * time and activity): a change made elsewhere, while no run of this chat
 * is followed, reads the chat again.
 */

function toggleIn(keys: Signal<ReadonlySet<string>>, key: string): void {
  const next = new Set(untracked(keys));
  if (!next.delete(key)) next.add(key);
  keys.set(next);
}

type LiveRun = {
  runId: string;
  state: StreamState;
  since: number;
  endedAt: number | null;
};

export function createChat(
  ctx: Ctx,
  sessionId: string,
  onChange: () => void,
  changed: () => string | null = () => null,
  unsent: ChatDraft = createDraft(),
) {
  const { text, mentions, uploads, picked, askDrafts } = unsent;
  const files = createUploads(ctx, unsent, () => sessionId);
  const sender = createSender(ctx, unsent, files, {
    alive: () => alive,
    model: async () => (await nextModel()).model,
    modelRefused,
    levelRefused,
  });
  const detail = signal<SessionDetail | null>(null);
  const loadError = signal<unknown>(null);
  /** The run followed live and what its stream showed; when this chat began
   * to follow it and saw it end, on the instance's clock. */
  const live = signal<LiveRun | null>(null);
  const reconnecting = signal(false);
  /** Answers this device sent, by question. */
  const answers = signal<Record<string, AskAnswer[]>>({});
  const answering = signal(false);
  const sending = signal(false);
  /** The steps the user opened, by key. */
  const openSteps = signal<ReadonlySet<string>>(new Set());
  /** The replies' work the user opened and closed (`WorkItem.choice`). */
  const workChoices = signal<WorkChoices>({});
  /** The long messages of the user's own that are open, by `choice`. */
  const openMessages = signal<ReadonlySet<string>>(new Set());
  /** A change to the tray is out: one at a time. */
  const trayBusy = signal(false);
  /** The environment values typed, by request: see `EnvDraft`. */
  const envDrafts = signal<Record<string, EnvDraft>>({});
  /** The environment request whose values are being sent. */
  const envSending = signal<string | null>(null);
  /**
   * The chat's latest failure, shown above the composer (as Mobile shows
   * it) rather than as a toast, which would sit on the composer and its
   * Send button.
   */
  const { problem, report } = createProblem();
  const retrying = signal(false);
  const stoppingRetry = signal(false);
  /** The instance's clock minus this device's, from the chat's last read:
   * the automatic retry's time is the instance's. */
  const clockOffset = signal(0);
  const instanceNow = () => Date.now() + untracked(clockOffset);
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
      ...current,
      endedAt: current.endedAt ?? instanceNow(),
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
    const since = instanceNow();
    let endedAt: number | null = null;
    const show = () => {
      if (following !== runId) return;
      if (state.terminal) endedAt ??= instanceNow();
      live.set({ runId, state, since, endedAt });
    };
    show();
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
            show();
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
          endedAt = null;
          live.set({
            runId,
            state: { ...state, terminal: null, error: null },
            since,
            endedAt,
          });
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

  let shownRows: ChatItem[] = [];
  /** The rows the thread shows. */
  const items = computed<ChatItem[]>(() => {
    const current = detail();
    if (!current) return [];
    const active = current.activeRun;
    // A run that works shows so before its stream is open.
    const shown =
      live() ??
      (active && {
        runId: active.id,
        state: initialStreamState(),
        since: Date.parse(active.startedAt),
        endedAt: null,
      });
    const choices = workChoices();
    const rows = storedItems(
      current.messages,
      current.runs,
      shown?.runId ?? null,
      choices,
    );
    if (shown) {
      const answered = new Set(Object.keys(answers()));
      if (active?.answeredAskId) answered.add(active.answeredAskId);
      let { state } = shown;
      if (active?.id === shown.runId) {
        // Before the replay reaches them, the open question and environment
        // request come from the chat.
        if (state.lastSeq === 0)
          state = {
            ...state,
            pendingAsk: active.pendingAsk,
            pendingEnv: active.pendingEnvRequest,
          };
      } else if (current.pending.messages.length) {
        // A run that ended without taking a steered message hands it back
        // to the tray: it shows there, not in the run's reply as well.
        const back = new Set(
          current.pending.messages.map((message) => message.id),
        );
        state = {
          ...state,
          blocks: state.blocks.filter(
            (block) => block.kind !== 'steer' || !back.has(block.id),
          ),
        };
      }
      const known = runTiming(
        current.runs.find((run) => run.id === shown.runId),
      );
      rows.push(
        ...liveItems(
          shown.runId,
          state,
          answered,
          {
            startedAt:
              known?.startedAt ??
              (active?.id === shown.runId
                ? Date.parse(active.startedAt)
                : shown.since),
            endedAt: state.terminal ? (known?.endedAt ?? shown.endedAt) : null,
          },
          choices,
        ),
      );
    }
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
    shownRows = keepSameRows(shownRows, rows);
    return shownRows;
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
   * user's queue or steer mode, as on the Web and Mobile; `other`: in the
   * one of the two the user did not choose.
   */
  async function send(
    message: string,
    mentioned: readonly ComposerMention[] = [],
    other = false,
  ): Promise<boolean> {
    if (sending()) return false;
    sending.set(true);
    try {
      // While a run works, or a retry is starting one, the message joins
      // the tray (as on the Web); an idle chat takes it at once. Every
      // send of the draft goes the same way.
      let queue: boolean | null = null;
      let mode: MessageMode | undefined;
      let result: RunCreated | PendingResult | null;
      try {
        result = await sender.deliver<RunCreated | PendingResult | null>(
          message,
          mentioned,
          async (next) => {
            queue ??= untracked(busy);
            if (!queue) return ctx.instance.createRun(sessionId, next);
            // Read now: it may have been changed elsewhere.
            if (other) mode ??= otherMode(await ctx.instance.messageMode());
            return ctx.instance.enqueueMessage(sessionId, next, mode);
          },
        );
      } catch (error) {
        if (alive && error instanceof UiError) {
          // A run started elsewhere meanwhile: the chat follows it, and
          // the next send of the draft joins its tray.
          if (error.code === 'conflict') await open();
          if (error.code === 'ambiguous_run') {
            const now = await reload();
            if (now?.activeRun) void follow(now.activeRun.id);
          }
        }
        throw error;
      }
      problem.set(null);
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

  const editPending = (
    message: PendingMessage,
    change: MessageText & PendingFiles,
  ) =>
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
    toggleStep: (key: string) => toggleIn(openSteps, key),
    stepPicture: (id: string, stop: AbortSignal) =>
      ctx.instance.stepPicture(id, stop),
    openMessages,
    toggleMessage: (key: string) => toggleIn(openMessages, key),
    /** Opens a reply's work, or folds it away. */
    openWork: (choice: string, open: boolean) =>
      workChoices.set({ ...untracked(workChoices), [choice]: open }),
    reload: open,
    answer,
    stop,
    attachPicked: files.attachPicked,
    attachHanded: files.attachHanded,
    removeUpload: files.removeUpload,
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
