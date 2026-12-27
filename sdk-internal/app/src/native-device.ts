/**
 * `device` of `@hatch/app/native`: files the user picks, files the App hands
 * over, links, the clipboard and the share sheet, on every client and on the
 * web. An App declares nothing for it and the user is asked nothing.
 *
 * A picked file stays in the client. The App holds an id of it, reads a small
 * one, or has the client send it to the App's own webhook
 * (`docs/app-native-runtime.md`, "Files, links, the clipboard and sharing").
 */
import { host } from 'nsh';
import { fromBase64, toBase64 } from './base64.js';
import { callHost, encodedAddress, HostCallError } from './native-bridge.js';
import { FEATURE_UNAVAILABLE, nativeSupport } from './native-support.js';

/** The most a file the App reads or makes itself may hold. */
const MAX_CONTENT_BYTES = 8 * 1024 * 1024;
/** Transfers the client runs for one App at once are 4. */
const UPLOADS_AT_ONCE = 3;
/** Files on their way to the user: saved or shared. */
const SAVES_AT_ONCE = 1;

/** Refused to this engine, or not known to this client. */
const UNAVAILABLE = new Set([
  'ERR_ACCESS_DENIED',
  'unimplemented',
  FEATURE_UNAVAILABLE,
]);

export type DeviceFeature = 'files' | 'links' | 'clipboard' | 'share';

/** A file the user picked. It is gone when the App closes. */
export interface PickedFile {
  readonly name: string;
  /** In bytes. */
  readonly size: number;
  /** Its media type, `''` when the client does not know. */
  readonly type: string;
  /** What is in it, up to 8 MiB. */
  bytes(): Promise<Uint8Array>;
  /** What is in it as UTF-8 text, up to 8 MiB. */
  text(): Promise<string>;
  /** An address for `<Image src>`, up to 8 MiB. It ends with `release()`. */
  previewUrl(): Promise<string>;
  /**
   * Sends the file, of any size, to `path` of this App's own webhook:
   * `/photos` for `/__webhook/photos`, which needs `webhook.auth:
   * 'platform'` and checks the request with `verifyUpload`. What the backend
   * is to know, such as the name, goes in the query:
   * `/photos?name=${encodeURIComponent(file.name)}`.
   *
   * An answer outside 2xx rejects with the code `refused`, and `status` and
   * `body` on the error.
   */
  upload(
    path: string,
    options?: {
      /** `POST` when left out. */
      method?: 'POST' | 'PUT';
      onProgress?: (sent: number, total: number) => void;
      signal?: AbortSignal;
    },
  ): Promise<BackendAnswer>;
  /** Lets go of the file before the App closes. */
  release(): void;
}

/** What the App's backend said to an upload. */
export interface BackendAnswer {
  /** Always 2xx. */
  readonly status: number;
  /** The answer's `Content-Type`. */
  readonly type: string;
  text(): string;
  json<T = unknown>(): T;
}

/** A file the App gives the user. */
export type OutgoingFile =
  | {
      /**
       * A path of this App's own webhook that answers with the file, of any
       * size: `/exports/41.pdf`. It needs `webhook.auth: 'platform'`.
       */
      path: string;
      /** The backend's `Content-Disposition` names it when left out. */
      name?: string;
    }
  | {
      name: string;
      /** What the App made itself, up to 8 MiB. */
      content: string | Uint8Array;
      type?: string;
    };

type Answered = { status: number; type: string; body: string };

/** Asks the client; one that cannot answers with one code. */
async function ask<T extends object>(
  name: string,
  args: unknown,
  timeout?: number,
): Promise<T> {
  try {
    return await callHost<T>(name, args, timeout);
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (
      typeof code !== 'string' ||
      !UNAVAILABLE.has(code) ||
      // Said by the client itself, with its reason.
      (error instanceof HostCallError && code === FEATURE_UNAVAILABLE)
    )
      throw error;
    throw new HostCallError(
      `${name} is not available here.`,
      FEATURE_UNAVAILABLE,
    );
  }
}

/** A call that ends with the user or the network, not after 30 s. */
const waitFor = <T extends object>(name: string, args: unknown) =>
  ask<T>(name, args, 0);

/** Runs `most` at a time, the others in the order they came. */
function limited(most: number) {
  let free = most;
  const waiting: (() => void)[] = [];
  return async <T>(
    signal: AbortSignal | undefined,
    work: () => Promise<T>,
  ): Promise<T> => {
    signal?.throwIfAborted();
    if (free > 0) free--;
    else
      await new Promise<void>((resolve, reject) => {
        const leave = () => {
          waiting.splice(waiting.indexOf(start), 1);
          reject(signal!.reason);
        };
        // Takes the place of one that ended.
        const start = () => {
          signal?.removeEventListener('abort', leave);
          resolve();
        };
        waiting.push(start);
        signal?.addEventListener('abort', leave, { once: true });
      });
    try {
      signal?.throwIfAborted();
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  };
}

const uploads = limited(UPLOADS_AT_ONCE);
const saves = limited(SAVES_AT_ONCE);

let transfers = 0;
const progress = new Map<string, (sent: number, total: number) => void>();
// Here and not in a call: NSH ends a listener with the component that made it.
host.on('hatch.files.progress', (payload) => {
  const { transfer, sent, total } = payload as {
    transfer: string;
    sent: number;
    total: number;
  };
  progress.get(transfer)?.(sent, total);
});

/** A transfer the App can cancel, by an id the App gives it. */
async function transferred<T extends object>(
  name: string,
  args: object,
  signal: AbortSignal | undefined,
  onProgress?: (sent: number, total: number) => void,
): Promise<T> {
  const transfer = `t${++transfers}`;
  const cancel = () =>
    void callHost('hatch.files.cancel', { transfer }).catch(() => undefined);
  if (onProgress) progress.set(transfer, onProgress);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    return await waitFor<T>(name, { transfer, ...args });
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
    progress.delete(transfer);
  }
}

function refused({ status, body }: Answered): HostCallError {
  return new HostCallError(
    `The App's backend answered with HTTP ${status}.`,
    'refused',
    { status, body },
  );
}

type FileEntry = { id: string; name: string; size: number; type: string };

/** The id of a picked file, which App code has no use for. A copy of the file,
 * such as `{ ...file, status }`, keeps it. */
const FILE_ID = Symbol('picked file');
type Picked = PickedFile & { [FILE_ID]?: string };

function pickedFile({ id, name, size, type }: FileEntry): PickedFile {
  let preview: Promise<string> | undefined;
  const bytes = async () =>
    fromBase64(
      (await waitFor<{ content: string }>('hatch.files.read', { id })).content,
    );
  const picked: Picked = {
    [FILE_ID]: id,
    name,
    size,
    type,
    bytes,
    text: async () => new TextDecoder().decode(await bytes()),
    previewUrl() {
      preview ??= bytes().then(
        (content) => URL.createObjectURL(new Blob([content], { type })),
        (error: unknown) => {
          preview = undefined;
          throw error;
        },
      );
      return preview;
    },
    upload: (path, { method = 'POST', onProgress, signal } = {}) =>
      uploads(signal, async () => {
        const answer = await transferred<Answered>(
          'hatch.files.upload',
          { id, path: encodedAddress(path), method },
          signal,
          onProgress,
        );
        if (answer.status < 200 || answer.status > 299) throw refused(answer);
        return {
          status: answer.status,
          type: answer.type,
          text: () => answer.body,
          json: <T>() => JSON.parse(answer.body) as T,
        };
      }),
    release() {
      void callHost('hatch.files.release', { ids: [id] }).catch(
        () => undefined,
      );
      void preview?.then(
        (url) => URL.revokeObjectURL(url),
        () => undefined,
      );
      preview = undefined;
    },
  };
  return picked;
}

async function pick(args: object): Promise<PickedFile[]> {
  const { files } = await waitFor<{ files: FileEntry[] }>(
    'hatch.files.pick',
    args,
  );
  return files.map(pickedFile);
}

/** `url` in the letters every client reads the same. */
function linkAddress(url: string): string {
  try {
    return new URL(url).href.replaceAll(' ', '%20');
  } catch {
    throw new HostCallError(`${url} is no address.`, 'invalid_argument');
  }
}

function outgoing(file: OutgoingFile): object {
  if ('path' in file)
    return { path: encodedAddress(file.path), name: file.name };
  if (typeof file.content !== 'string' && !(file.content instanceof Uint8Array))
    throw new HostCallError(
      'A file needs a path or its content, as text or a Uint8Array.',
      'invalid_argument',
    );
  const content =
    typeof file.content === 'string'
      ? new TextEncoder().encode(file.content)
      : file.content;
  // Before it is copied as text: an App that runs out of memory ends.
  if (content.length > MAX_CONTENT_BYTES)
    throw new HostCallError(
      'An App hands over at most 8 MiB of its own. Larger files come from its backend: saveFile({ path }).',
      'too_large',
    );
  return { name: file.name, type: file.type, content: toBase64(content) };
}

/**
 * Files, links, the clipboard and the share sheet, for every App, with no
 * declaration and no permission. Call them as the user presses something:
 * picking, saving, opening, copying and sharing need the App on screen, and a
 * browser also needs the press itself, so pick first and load data afterwards.
 *
 * A call fails with a `HostCallError`. Its `code` is
 * `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM` where the client cannot (see
 * `supports()`), `not_in_front`, `needs_touch` (web: no press just now),
 * `busy` (a picker or a share sheet is open), `too_many`, `too_large`, `file_gone`,
 * `no_handler` (nothing opens this link), `refused` (the backend said no),
 * `not_allowed` (an address outside the App's webhook, another kind of link),
 * `invalid_argument`, `unavailable` (no connection) or `failed`.
 */
export const device = {
  /** Whether this client has it. False in a widget and with no window. */
  supports: async (feature: DeviceFeature): Promise<boolean> =>
    (await nativeSupport()).device.includes(feature),

  /** Has the user pick files; `[]` when they pick none. */
  pickFiles: ({
    types,
    multiple = false,
  }: {
    /**
     * What to offer, such as `text/csv`, `image/*` or `.csv`. The user may
     * get around it, so check what came.
     */
    types?: string[];
    multiple?: boolean;
  } = {}): Promise<PickedFile[]> => pick({ source: 'files', types, multiple }),

  /** Has the user pick photos; `[]` when they pick none. */
  pickPhotos: ({
    videos = false,
    multiple = false,
  }: {
    /** Offers videos too. */
    videos?: boolean;
    multiple?: boolean;
  } = {}): Promise<PickedFile[]> =>
    pick({ source: 'photos', videos, multiple }),

  /**
   * Saves a file on the device. Phones ask the user where; computers and
   * browsers use the Downloads folder. In a browser `saved` says that the
   * browser took it.
   */
  saveFile: (
    file: OutgoingFile,
    { signal }: { signal?: AbortSignal } = {},
  ): Promise<'saved' | 'cancelled'> =>
    saves(signal, async () => {
      const answer = await transferred<
        { result: 'saved' | 'cancelled' } | Answered
      >('hatch.files.save', outgoing(file), signal);
      if ('result' in answer) return answer.result;
      throw refused(answer);
    }),

  /**
   * Opens an `http(s):`, `mailto:` or `tel:` address outside the App, in the
   * system's browser or the app for it. For another Hatch App: `openApp`.
   */
  async openLink(url: string): Promise<void> {
    await ask('hatch.links.open', { url: linkAddress(url) });
  },

  /** Puts text on the clipboard. An App cannot read what is there. */
  async copyText(text: string): Promise<void> {
    await ask('hatch.clipboard.write', { text });
  },

  /**
   * Offers a text, an `http(s):` address or both in the system's share sheet.
   * It returns once the sheet shows: nobody tells what the user then does,
   * so say nothing like "shared".
   */
  async share({ text, url }: { text?: string; url?: string }): Promise<void> {
    await waitFor('hatch.share.open', {
      text,
      url: url === undefined ? undefined : linkAddress(url),
    });
  },

  /**
   * Offers a file in the system's share sheet: one the user picked, one of
   * the App's backend, or what the App made. It returns as `share` does.
   */
  shareFile: (
    file: PickedFile | OutgoingFile,
    { signal }: { signal?: AbortSignal } = {},
  ): Promise<void> =>
    saves(signal, async () => {
      const id = (file as Picked)[FILE_ID];
      const answer = await transferred<Partial<Answered>>(
        'hatch.share.open',
        id === undefined ? outgoing(file as OutgoingFile) : { id },
        signal,
      );
      if (answer.status !== undefined) throw refused(answer as Answered);
    }),
};
