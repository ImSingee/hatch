/**
 * One open chat: its stored transcript, the run it follows live, the
 * question it asks, the attachments of the next message and sending.
 */
import { batch, cleanup, computed, signal, untracked } from 'nsh';
import { UiError } from '../core/errors';
import { initialStreamState, reduceStreamEvent } from '../core/stream';
import type { StreamState } from '../core/stream';
import { askKey, liveItems, replySaved, storedItems } from '../core/transcript';
import type { ChatItem } from '../core/transcript';
import type { AskAnswer, SessionDetail } from '../core/types';
import type { LocalFile } from '../host/api';
import type { Ctx } from './context';
import { isCancelled, randomId } from './context';

/** A file of the next message. */
export type Upload = {
  id: string;
  name: string;
  size: number;
  image: boolean;
  /** 0–1 while it uploads; 1 once stored. */
  progress: number;
  /** The instance's id once stored. */
  storedId: string | null;
  failed: 'too_large' | 'upload' | null;
};

/** Re-reads of a chat after its run ended, until the reply is saved. */
const SETTLE_DELAYS_MS = [0, 1000, 2000, 4000, 8000];
/** Waits between reconnects of a broken event stream. */
const RECONNECT_DELAYS_MS = [500, 1000, 2000, 5000, 10_000];

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createChat(ctx: Ctx, sessionId: string, onChange: () => void) {
  const detail = signal<SessionDetail | null>(null);
  const loadError = signal<unknown>(null);
  /** The run followed live and what its stream showed. */
  const live = signal<{ runId: string; state: StreamState } | null>(null);
  const reconnecting = signal(false);
  /** Answers this device sent, by question. */
  const answers = signal<Record<string, AskAnswer[]>>({});
  const answering = signal(false);
  const uploads = signal<Upload[]>([]);
  const sending = signal(false);
  let alive = true;
  let following: string | null = null;
  let controller: AbortController | null = null;
  /** The same for every send of one draft: the instance sends it once. */
  let clientMessageId = randomId();
  const uploadControllers = new Map<string, AbortController>();

  cleanup(() => {
    alive = false;
    controller?.abort();
    for (const upload of uploadControllers.values()) upload.abort();
  });

  async function reload(): Promise<SessionDetail | null> {
    try {
      const next = await ctx.instance.session(sessionId);
      if (!alive) return null;
      batch(() => {
        detail.set(next);
        loadError.set(null);
      });
      return next;
    } catch (error) {
      if (alive && !isCancelled(error)) loadError.set(error);
      return null;
    }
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
        if (following === runId) {
          following = null;
          live.set(null);
        }
        return;
      }
    }
  }

  /** Follows a run's events, replaying them from the start, and
   * reconnecting where the stream breaks off. */
  async function follow(runId: string): Promise<void> {
    if (following === runId) return;
    following = runId;
    controller?.abort();
    const own = new AbortController();
    controller = own;
    let state = initialStreamState();
    live.set({ runId, state });
    let attempt = 0;
    while (alive && !own.signal.aborted) {
      try {
        const result = await ctx.instance.streamRun(runId, {
          after: state.lastSeq,
          signal: own.signal,
          onEvent: (packet) => {
            state = reduceStreamEvent(state, packet);
            attempt = 0;
            if (following === runId) live.set({ runId, state });
          },
        });
        reconnecting.set(false);
        if (result.reason === 'terminal') break;
      } catch (error) {
        if (isCancelled(error) || own.signal.aborted) return;
        if (error instanceof UiError && error.code === 'unauthenticated')
          return;
        // The instance no longer has the run (or lets this user see it):
        // stop following and read the chat again.
        if (
          error instanceof UiError &&
          (error.code === 'not_found' || error.code === 'forbidden')
        )
          break;
        if (error instanceof UiError && error.code === 'invalid_response') {
          // A gap or an unreadable event: replay the run from its start.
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
    onChange();
    await settle(runId);
  }

  async function open() {
    const next = await reload();
    if (next?.activeRun) void follow(next.activeRun.id);
  }

  const running = computed(() => {
    const current = live();
    if (current) return current.state.terminal === null;
    return detail()?.activeRun != null;
  });

  /** The rows the thread shows. */
  const items = computed<ChatItem[]>(() => {
    const current = detail();
    if (!current) return [];
    const rows = storedItems(current.messages);
    const shown = live();
    const answered = new Set(Object.keys(answers()));
    const active = current.activeRun;
    if (active?.answeredAskId) answered.add(active.answeredAskId);
    if (shown) rows.push(...liveItems(shown.runId, shown.state, answered));
    // Before the replay reaches it, the open question comes from the chat.
    if ((!shown || shown.state.lastSeq === 0) && active?.pendingAsk)
      rows.push({
        kind: 'ask',
        key: askKey(active.id, active.pendingAsk.askId),
        askId: active.pendingAsk.askId,
        questions: active.pendingAsk.questions,
        answered: answered.has(active.pendingAsk.askId),
      });
    if (reconnecting())
      rows.push({
        kind: 'notice',
        key: 'notice/reconnecting',
        notice: 'reconnecting',
        detail: null,
      });
    return rows;
  });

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

  /** Adds picked files and uploads them. */
  function attach(files: LocalFile[]) {
    for (const file of files) {
      const id = randomId();
      uploads.set([
        ...untracked(uploads),
        {
          id,
          name: file.name,
          size: file.size,
          image: file.image,
          progress: 0,
          storedId: null,
          failed: file.stream ? null : 'too_large',
        },
      ]);
      const stream = file.stream;
      if (!stream) continue;
      const upload = new AbortController();
      uploadControllers.set(id, upload);
      ctx.instance
        .uploadAttachment(
          sessionId,
          id,
          { name: file.name, type: file.type, size: file.size, stream },
          (sent) =>
            setUpload(id, {
              progress: Math.min(0.99, sent / (file.size || 1)),
            }),
          upload.signal,
        )
        .then(
          (stored) => setUpload(id, { progress: 1, storedId: stored.id }),
          (error) => {
            if (!isCancelled(error)) setUpload(id, { failed: 'upload' });
          },
        )
        .finally(() => uploadControllers.delete(id));
    }
  }

  function removeUpload(id: string) {
    uploadControllers.get(id)?.abort();
    uploads.set(untracked(uploads).filter((upload) => upload.id !== id));
  }

  /**
   * Sends a message. `false` keeps the draft (the Composer's contract):
   * the run did not start, or may have and the chat is read first.
   */
  async function send(text: string): Promise<boolean> {
    if (sending() || running()) return false;
    const model = await ctx.model();
    if (!model) throw new UiError('no_model', 'The instance has no model.');
    sending.set(true);
    try {
      const files = untracked(uploads);
      const run = await ctx.instance.createRun(sessionId, {
        ...model,
        text,
        attachmentIds: files.flatMap((file) =>
          file.storedId ? [file.storedId] : [],
        ),
        clientMessageId,
      });
      clientMessageId = randomId();
      // Only what went with the message: a file picked while it was being
      // sent stays for the next one.
      const sent = new Set(files.map((file) => file.id));
      uploads.set(untracked(uploads).filter((upload) => !sent.has(upload.id)));
      if (!alive) return true;
      const next = await reload();
      const runId = run?.runId ?? next?.activeRun?.id;
      if (runId) void follow(runId);
      onChange();
      return true;
    } catch (error) {
      if (error instanceof UiError && error.code === 'ambiguous_run') {
        // Never send it again blindly: follow the run if it started.
        const next = await reload();
        if (next?.activeRun) void follow(next.activeRun.id);
      }
      throw error;
    } finally {
      sending.set(false);
    }
  }

  void open();

  return {
    detail,
    loadError,
    items,
    running,
    answers,
    answering,
    uploads,
    sending,
    reload: open,
    answer,
    stop,
    attach,
    removeUpload,
    send,
  };
}

export type ChatState = ReturnType<typeof createChat>;
