/**
 * The files of the next message: picked, pasted or dropped, then read into it
 * (photos) or stored on the instance (files). A file of a chat that is not
 * made yet stays here until it is.
 */
import { batch, cleanup, untracked } from 'nsh';
import type { Signal } from 'nsh';
import { PHOTO_TYPES } from '../core/attachment-limits';
import { base64Of } from '../core/bytes';
import { UiError } from '../core/errors';
import type { MessageImage } from '../core/instance';
import type { HandedFile, LocalFile } from '../host/api';
import { isCancelled, randomId } from './context';
import type { Ctx } from './ctx';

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
  /** A file kept here until the chat it goes to is made. */
  held: boolean;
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

/** Whether the user has to wait for an upload before the message goes. */
export function waits(upload: Upload): boolean {
  return !upload.failed && !upload.held && !ready(upload);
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

/** What a draft holds of its files; its owner keeps it. */
export type DraftFiles = {
  uploads: Signal<Upload[]>;
  /** What each file was picked as, to upload it again. */
  sources: Map<string, LocalFile>;
  /** Files of a message whose send was ambiguous, by the id it went
   * under: a changed draft uploads them again, since one upload belongs to
   * one message. */
  sentWith: Map<string, string>;
};

/** `sessionId`: the chat the files go to, `null` until it is made. `holds`:
 * they wait for `storeHeld`. */
export function createUploads(
  ctx: Pick<Ctx, 'instance'>,
  { uploads, sources, sentWith }: DraftFiles,
  sessionId: () => string | null,
  holds = false,
) {
  let alive = true;
  const uploadControllers = new Map<string, AbortController>();
  /** Pasted and dropped files not looked at yet: what they are decides
   * whether they take a place in the message. */
  const looking = new Set<string>();
  cleanup(() => {
    alive = false;
    for (const upload of uploadControllers.values()) upload.abort();
  });

  function setUpload(id: string, change: Partial<Upload>) {
    uploads.set(
      untracked(uploads).map((upload) =>
        upload.id === id ? { ...upload, ...change } : upload,
      ),
    );
  }

  /** Stores a file under `attachmentId`: its stored id, or `null` when it was
   * removed. Rejects when it failed. */
  async function store(
    id: string,
    attachmentId: string,
    file: LocalFile,
  ): Promise<string | null> {
    const stream = file.stream;
    const chat = sessionId();
    if (!stream || !alive || chat === null) return null;
    const upload = new AbortController();
    uploadControllers.set(id, upload);
    setUpload(id, { progress: 0, storedId: null, held: false });
    try {
      const stored = await ctx.instance.uploadAttachment(
        chat,
        attachmentId,
        { name: file.name, type: file.type, size: file.size, stream },
        (sent) =>
          setUpload(id, { progress: Math.min(0.99, sent / (file.size || 1)) }),
        upload.signal,
      );
      setUpload(id, { progress: 1, storedId: stored.id });
      return stored.id;
    } catch (error) {
      if (isCancelled(error)) return null;
      throw error;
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
        held: false,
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
    else if (holds) setUpload(id, { held: true });
    else store(id, id, file).catch(() => setUpload(id, { failed: 'upload' }));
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

  /** Stores those of `going` that wait, each under an id of its own: one an
   * earlier chat took stays that chat's. `false` when one was removed
   * meanwhile. Rejects when one failed: it waits again. */
  async function storeHeld(going: ReadonlySet<string>): Promise<boolean> {
    const stored = await Promise.allSettled(
      untracked(uploads).flatMap((upload) => {
        const file = sources.get(upload.id);
        return upload.held && file && going.has(upload.id)
          ? [
              store(upload.id, randomId(), file).catch((error: unknown) => {
                setUpload(upload.id, { held: true });
                throw error;
              }),
            ]
          : [];
      }),
    );
    const failed = stored.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
    return stored.every(
      (result) => result.status === 'fulfilled' && result.value !== null,
    );
  }

  /** The chat the files went to is gone: they are kept for the next. */
  function holdAgain() {
    sentWith.clear();
    uploads.set(
      untracked(uploads).map((upload) =>
        upload.storedId !== null && sources.has(upload.id)
          ? { ...upload, storedId: null, held: true }
          : upload,
      ),
    );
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
        try {
          const id = await store(upload.id, randomId(), file);
          sentWith.delete(upload.id);
          return id;
        } catch (error) {
          // As it was: the next send uploads it.
          setUpload(upload.id, { progress: 1, storedId: upload.storedId });
          throw error;
        }
      }),
    );
    if (ids.some((id) => id === null))
      throw new UiError('invalid', 'An attachment could not be stored.');
    return ids as string[];
  }

  // Files the user left the chat with before they were ready start again;
  // one there is nothing of to read again (pasted, not looked at yet) goes.
  for (const upload of untracked(uploads)) {
    if (upload.failed || ready(upload)) continue;
    const file = sources.get(upload.id);
    if (file) admit(upload.id, file);
    else removeUpload(upload.id);
  }

  return {
    attachPicked,
    attachHanded,
    removeUpload,
    storeHeld,
    holdAgain,
    attachmentIdsFor,
  };
}

export type Uploads = ReturnType<typeof createUploads>;
