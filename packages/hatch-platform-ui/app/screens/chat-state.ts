/**
 * One open chat: its stored transcript, the run it follows live, the
 * question it asks, the attachments of the next message and sending.
 */
import { batch, cleanup, computed, effect, signal, untracked } from 'nsh';
import { UiError, UnauthenticatedError } from '../core/errors';
import type { AskDraft } from '@hatch/ui';
import type { MessageImage, RunCreated } from '../core/instance';
import type { ModelSelection } from '../core/types';
import { initialStreamState, reduceStreamEvent } from '../core/stream';
import type { StreamState } from '../core/stream';
import { newestAnswers } from '../core/promises';
import { askKey, liveItems, replySaved, storedItems } from '../core/transcript';
import type { ChatItem } from '../core/transcript';
import type { AskAnswer, SessionDetail } from '../core/types';
import type { LocalFile } from '../host/api';
import { base64Of } from '../host/picker';
import type { Ctx } from './context';
import { isCancelled, randomId } from './context';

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
   * take (its type, or past the photos' size budget); `upload`: the
   * upload or the read failed.
   */
  failed: 'too_large' | 'limit' | 'photo' | 'upload' | null;
};

/** What a message carries, as the instance's run API limits it: six
 * photos and files together. */
const MAX_ATTACHMENTS = 6;
const MAX_PHOTO_CHARS = 8_000_000;
/** The photos of one message together, inside the 25 MB request. */
const MAX_PHOTOS_CHARS = 24_000_000;
const PHOTO_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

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

const modelKey = (model: ModelSelection) =>
  JSON.stringify([model.providerId, model.modelId]);

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * `changed` names the chat's latest change as the list last read it (its
 * time and activity): a change made elsewhere, while no run of this chat
 * is followed, reads the chat again.
 */
export function createChat(
  ctx: Ctx,
  sessionId: string,
  onChange: () => void,
  changed: () => string | null = () => null,
) {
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
  /** What is typed in the composer, and the answers drafted to each
   * question: kept with the chat, not its view, which the layout rebuilds
   * when the pane crosses the wide/narrow width. */
  const text = signal('');
  const askDrafts = signal<Record<string, AskDraft>>({});
  let alive = true;
  let following: string | null = null;
  let controller: AbortController | null = null;
  /** The draft last sent and its id: every send of an unchanged draft
   * carries the same id, so the instance takes it once; a changed draft is
   * a new message with a new id. `model` is null once the instance stopped
   * offering it: the next send looks up the current default, under the
   * same id. */
  let draft: {
    key: string;
    clientMessageId: string;
    model: ModelSelection | null;
  } | null = null;
  /** Files of a message whose send was ambiguous, by the id it went
   * under: a changed draft uploads them again, since one upload belongs to
   * one message. */
  const sentWith = new Map<string, string>();
  /** The model the instance last refused for this chat: while the chat
   * still names it, replies take the default instead. */
  let refusedModel: string | null = null;
  /** What each file was picked as, to upload it again. */
  const sources = new Map<string, LocalFile>();
  const uploadControllers = new Map<string, AbortController>();
  const lifetime = new AbortController();

  cleanup(() => {
    alive = false;
    lifetime.abort();
    controller?.abort();
    for (const upload of uploadControllers.values()) upload.abort();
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
  function tokenReplaced(refused: string, signal: AbortSignal) {
    return new Promise<boolean>((resolve) => {
      const check = () => {
        const over = !alive || signal.aborted;
        if (!over && untracked(ctx.token) === refused) return;
        tokenWaiters.delete(check);
        signal.removeEventListener('abort', check);
        resolve(!over);
      };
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
    try {
      const next = await readChat();
      if (!alive || next === null) return null;
      batch(() => {
        detail.set(next);
        loadError.set(null);
        settleLive(next);
      });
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
    let streamErrors = 0;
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

  /** The rows the thread shows. */
  const items = computed<ChatItem[]>(() => {
    const current = detail();
    if (!current) return [];
    const shown = live();
    // The run followed live tells how it ended itself.
    const rows = storedItems(
      current.messages,
      current.runs.filter((run) => run.id !== shown?.runId),
    );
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

  /** Stores a file under `attachmentId`: its stored id, or `null` when
   * it failed or was removed. */
  async function store(
    id: string,
    attachmentId: string,
    file: LocalFile,
  ): Promise<string | null> {
    const stream = file.stream;
    if (!stream) return null;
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
    const stream = file.stream;
    if (!stream) return;
    const reading = new AbortController();
    uploadControllers.set(id, reading);
    try {
      const bytes = await readAll(stream(), reading.signal, (count) =>
        setUpload(id, { progress: Math.min(0.99, count / (file.size || 1)) }),
      );
      const data = base64Of(bytes);
      const others = untracked(uploads).reduce(
        (total, upload) =>
          upload.id !== id && !upload.failed && upload.inline
            ? total + upload.inline.data.length
            : total,
        0,
      );
      if (
        data.length > MAX_PHOTO_CHARS ||
        others + data.length > MAX_PHOTOS_CHARS
      )
        setUpload(id, { failed: 'photo' });
      else
        setUpload(id, {
          progress: 1,
          inline: { data, mimeType: file.type },
        });
    } catch (error) {
      if (!isCancelled(error) && !reading.signal.aborted)
        setUpload(id, { failed: 'upload' });
    } finally {
      uploadControllers.delete(id);
    }
  }

  /** Adds picked files: photos are read into the message, files uploaded. */
  function attach(files: LocalFile[]) {
    for (const file of files) {
      const id = randomId();
      const kept = untracked(uploads).filter((upload) => !upload.failed).length;
      const failed: Upload['failed'] = !file.stream
        ? 'too_large'
        : kept >= MAX_ATTACHMENTS
          ? 'limit'
          : file.photo && !PHOTO_TYPES.has(file.type)
            ? 'photo'
            : null;
      sources.set(id, file);
      uploads.set([
        ...untracked(uploads),
        {
          id,
          name: file.name,
          size: file.size,
          image: file.image,
          progress: 0,
          storedId: null,
          inline: null,
          failed,
        },
      ]);
      if (failed) continue;
      if (file.photo) void read(id, file);
      else void store(id, id, file);
    }
  }

  function removeUpload(id: string) {
    uploadControllers.get(id)?.abort();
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

  /**
   * Sends a message. `false` keeps the draft (the Composer's contract):
   * the run did not start, or may have and the chat is read first.
   */
  async function send(text: string): Promise<boolean> {
    if (sending() || running()) return false;
    sending.set(true);
    try {
      const included = untracked(uploads).filter(ready);
      const key = JSON.stringify([text, included.map((upload) => upload.id)]);
      // A new draft replies with the chat's own model, as the Web and
      // Mobile do: naming another would move the chat to it. A chat
      // without one, or whose model the instance refused, takes the
      // instance's current default. An unchanged draft goes again with
      // its own, so it is the same message.
      if (draft?.key !== key)
        draft = { key, clientMessageId: randomId(), model: null };
      if (!draft.model) {
        const chat = untracked(detail);
        const own =
          chat?.providerId && chat.modelId
            ? { providerId: chat.providerId, modelId: chat.modelId }
            : null;
        const current =
          own && modelKey(own) !== refusedModel ? own : await ctx.model();
        if (!current)
          throw new UiError('no_model', 'The instance has no model.');
        draft.model = current;
      }
      const { clientMessageId, model } = draft;
      const files = included.filter((upload) => upload.storedId !== null);
      const message = {
        ...model,
        text,
        attachmentIds: await attachmentIdsFor(files, clientMessageId),
        images: included.flatMap((upload) =>
          upload.inline ? [upload.inline] : [],
        ),
        clientMessageId,
      };
      // A model the instance no longer offers: the next send takes the
      // current default (also when it was the chat's own). It keeps the id and the files, since an earlier
      // copy of this send may still be on its way in; the instance leaves
      // the model out of what makes two sends the same message, so it
      // takes the message once either way.
      const start = () =>
        ctx.instance.createRun(sessionId, message).catch((error: unknown) => {
          if (
            error instanceof UiError &&
            error.code === 'model_unavailable' &&
            draft?.clientMessageId === clientMessageId
          ) {
            refusedModel = modelKey(model);
            draft.model = null;
          }
          throw error;
        });
      let run: RunCreated | null;
      try {
        run = await start();
      } catch (error) {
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
          run = await start();
        } catch (again) {
          if (again instanceof UiError && again.code === 'ambiguous_run') {
            const next = alive ? await reload() : null;
            if (next?.activeRun) void follow(next.activeRun.id);
          }
          throw again;
        }
      }
      draft = null;
      // Only what went with the message: a file picked while it was being
      // sent stays for the next one.
      const sent = new Set(included.map((upload) => upload.id));
      for (const id of sent) {
        sources.delete(id);
        sentWith.delete(id);
      }
      uploads.set(untracked(uploads).filter((upload) => !sent.has(upload.id)));
      if (!alive) return true;
      const next = await reload();
      const runId = run?.runId ?? next?.activeRun?.id;
      if (runId) void follow(runId);
      onChange();
      return true;
    } finally {
      sending.set(false);
      readPendingChange();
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
    text,
    askDrafts,
    reload: open,
    answer,
    stop,
    attach,
    removeUpload,
    send,
  };
}

export type ChatState = ReturnType<typeof createChat>;
