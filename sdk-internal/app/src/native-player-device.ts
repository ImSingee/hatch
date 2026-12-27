/**
 * What `device` of `@hatch/app/native` does in a browser: the `hatch.files`,
 * `hatch.links`, `hatch.clipboard` and `hatch.share` calls of the web player. The picked
 * files stay in the page; the App gets ids.
 *
 * A browser lets a page open a picker, open a window, copy or share only just after
 * the user pressed something, so these calls check that themselves: some
 * browsers would do nothing and say nothing.
 */
import { fromBase64, toBase64 } from './base64.js';
import { isLink, webhookAddress } from './native-addresses.js';

type Answer =
  | ({ ok: true } & Record<string, unknown>)
  | { ok: false; code: string; message: string };

export type PlayerDevice = {
  call(name: string, input: Record<string, unknown>): Promise<Answer>;
};

/** What `hatch.native.supports` says of the page's App: not every browser has
 * a share sheet, and none has it over plain http. */
export const deviceFeatures = (): string[] => [
  'files',
  'links',
  'clipboard',
  ...(typeof navigator.share === 'function' ? ['share'] : []),
];

/** A call of `NATIVE_DEVICE_CALLS`, which a widget is not granted. */
export const isDeviceCall = (name: unknown): boolean =>
  typeof name === 'string' &&
  /^hatch\.(?:files|links|clipboard|share)\./.test(name);

const MAX_CONTENT_BYTES = 8 * 1024 * 1024;
const MAX_PICKED = 50;
const MAX_HELD = 100;
const MAX_TRANSFERS = 4;
const MAX_TYPES = 20;
const MAX_ANSWER_BYTES = 1024 * 1024;
const MAX_TEXT_LENGTH = 262_144;
const MAX_ID_LENGTH = 64;
/** The platform gives up on a silent backend after five minutes. */
const SILENCE_MS = 6 * 60_000;
const PROGRESS_MS = 250;
/** The browser has the file by then. */
const REVOKE_MS = 60_000;
/** A browser that will not show its share sheet says so sooner. */
const SHARE_SHOWS_MS = 1000;

/** The type Chromium shares each ending with, in its own words. */
const SHARED_TYPES = new Map(
  Object.entries({
    'application/pdf': 'pdf',
    'audio/flac': 'flac',
    'audio/mpeg': 'mp3',
    'audio/ogg': 'oga ogg opus',
    'audio/wav': 'wav',
    'audio/webm': 'weba',
    'audio/x-m4a': 'm4a',
    'image/avif': 'avif',
    'image/bmp': 'bmp',
    'image/gif': 'gif',
    'image/jpeg': 'jpeg jpg',
    'image/png': 'png',
    'image/svg+xml': 'svg',
    'image/tiff': 'tif tiff',
    'image/webp': 'webp',
    'image/x-icon': 'ico',
    'text/css': 'css',
    'text/csv': 'csv',
    'text/html': 'htm html',
    'text/plain': 'text txt',
    'video/mp4': 'm4v mp4',
    'video/mpeg': 'mpeg mpg',
    'video/ogg': 'ogv',
    'video/webm': 'webm',
  }).flatMap(([type, endings]) =>
    endings.split(' ').map((ending) => [ending, type] as const),
  ),
);

/** `file` with a type a browser knows it by: Chromium compares the whole of
 * it, and refuses one with parameters or none. */
function shareable(file: File): File {
  const bare = file.type.split(';')[0].trim();
  const ending = /\.([^.]+)$/.exec(file.name)?.[1].toLowerCase() ?? '';
  const type =
    bare && bare !== 'application/octet-stream'
      ? bare
      : (SHARED_TYPES.get(ending) ?? bare);
  return new File([file], file.name, { type });
}

/** `text/csv`, `image/*` or `.csv`. */
const FILE_TYPE =
  /^(?:\.[\w+-][\w.+-]{0,30}|[\w.+-]{1,60}\/(?:\*|[\w.+-]{1,80}))$/;

class Refusal extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const NEEDS_TOUCH =
  'A browser allows this only just after a press. Call it directly in the ' +
  'handler of the press, before anything the handler waits for: pick first, ' +
  'then load data.';

const SHARED_TOO_LATE =
  'A browser shares only just after a press, which was over when the file had ' +
  'come. Load it first and share it at the next press, with ' +
  'shareFile({ name, content }).';

const SHARE_SHAPE =
  '{ text?, url? }, { transfer, id }, { transfer, path, name? } or { transfer, name, type?, content }';

const absent = (value: unknown) => value === undefined || value === null;

function invalid(name: string, shape: string): Refusal {
  return new Refusal('invalid_argument', `${name} needs ${shape}.`);
}

/** The name in a `Content-Disposition`. */
export function dispositionName(header: string | null): string | null {
  if (!header) return null;
  const extended = /;\s*filename\*\s*=\s*utf-8''([^;]+)/i.exec(header)?.[1];
  if (extended)
    try {
      return decodeURIComponent(extended.trim());
    } catch {
      // The plain one below.
    }
  const plain = /;\s*filename\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^;]+))/i.exec(
    header,
  );
  return plain?.[1]?.replace(/\\(.)/g, '$1') ?? plain?.[2]?.trim() ?? null;
}

function lastSegment(url: string): string {
  const segment = new URL(url).pathname.split('/').at(-1) ?? '';
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Hands a file to the browser's own downloads. */
function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  click((link) => {
    link.href = url;
    link.download = name || 'file';
  });
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_MS);
}

function click(set: (link: HTMLAnchorElement) => void): void {
  const link = document.createElement('a');
  set(link);
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
}

/** Where `navigator.clipboard` is missing: a page over plain http. */
function copyBySelection(text: string): boolean {
  const before = document.activeElement;
  const area = document.createElement('textarea');
  area.value = text;
  area.readOnly = true;
  // The page's policy takes no inline styles, but takes these.
  Object.assign(area.style, { position: 'fixed', top: '0', opacity: '0' });
  document.body.append(area);
  area.select();
  try {
    return document.execCommand('copy');
  } finally {
    area.remove();
    if (before instanceof HTMLElement) before.focus({ preventScroll: true });
  }
}

type Transfer = { cancelled: boolean; stop: () => void };

/** A transfer to what carries it out. */
type Under = {
  /** What stops it, by a cancel or by silence. */
  stops(stop: () => void): void;
  /** Something moved. */
  moved(): void;
  cancelled(): boolean;
};

export function createPlayerDevice(options: {
  appId: string;
  /** Whether the App's page is what the user sees now. */
  onScreen(): boolean;
  /** Sends the App an event. */
  send(event: string, payload: unknown): void;
}): PlayerDevice {
  const files = new Map<string, File>();
  const transfers = new Map<string, Transfer>();
  let ids = 0;
  let endPick: (() => void) | undefined;

  function shown(): void {
    if (!options.onScreen())
      throw new Refusal('not_in_front', 'The App is not on screen.');
  }

  function pressed(): void {
    if (navigator.userActivation?.isActive === false)
      throw new Refusal('needs_touch', NEEDS_TOUCH);
  }

  function held(id: unknown): File {
    const file = typeof id === 'string' ? files.get(id) : undefined;
    if (!file)
      throw new Refusal('file_gone', 'The App does not hold this file.');
    return file;
  }

  const gone = (file: File) =>
    new Refusal('file_gone', `${file.name} can no longer be read.`);

  function address(name: string, path: unknown): string {
    if (typeof path !== 'string') throw invalid(name, '{ path }');
    const url = webhookAddress(location.origin, options.appId, path);
    if (!url)
      throw new Refusal(
        'not_allowed',
        `A file goes to and comes from a path of the App's own webhook only, such as /photos. Refused: ${path.slice(0, 200)}`,
      );
    return url;
  }

  async function pick(input: Record<string, unknown>): Promise<Answer> {
    const { source, types, videos, multiple } = input;
    if (
      (source !== 'files' && source !== 'photos') ||
      !(absent(multiple) || typeof multiple === 'boolean') ||
      !(absent(videos) || typeof videos === 'boolean') ||
      !(
        absent(types) ||
        (Array.isArray(types) &&
          types.length <= MAX_TYPES &&
          types.every(
            (type) => typeof type === 'string' && FILE_TYPE.test(type),
          ))
      )
    )
      throw invalid(
        'hatch.files.pick',
        `{ source, types?, videos?, multiple? }, at most ${MAX_TYPES} types such as text/csv, image/* or .csv`,
      );
    shown();
    pressed();
    // The user pressed in the page, so no picker is open any more: an older
    // browser does not say that one closed without a choice.
    endPick?.();
    const field = document.createElement('input');
    field.type = 'file';
    field.multiple = multiple === true;
    field.accept =
      source === 'photos'
        ? videos === true
          ? 'image/*,video/*'
          : 'image/*'
        : ((types as string[] | null | undefined) ?? []).join(',');
    field.hidden = true;
    document.body.append(field);
    const picked = await new Promise<File[]>((resolve) => {
      endPick = () => resolve([]);
      field.addEventListener('cancel', () => resolve([]));
      field.addEventListener('change', () => resolve([...(field.files ?? [])]));
      field.click();
    });
    field.remove();
    if (picked.length > MAX_PICKED || files.size + picked.length > MAX_HELD)
      throw new Refusal(
        'too_many',
        `At most ${MAX_PICKED} files at once and ${MAX_HELD} held: release() those that are done.`,
      );
    return {
      ok: true,
      files: picked.map((file) => {
        const id = `f${++ids}`;
        files.set(id, file);
        return { id, name: file.name, size: file.size, type: file.type };
      }),
    };
  }

  async function read(input: Record<string, unknown>): Promise<Answer> {
    const file = held(input.id);
    if (file.size > MAX_CONTENT_BYTES)
      throw new Refusal(
        'too_large',
        'An App reads at most 8 MiB of a file. Larger ones go to its backend with upload().',
      );
    try {
      const content = toBase64(new Uint8Array(await file.arrayBuffer()));
      return { ok: true, content };
    } catch {
      throw gone(file);
    }
  }

  /** Runs one transfer the App may cancel, and ends one that is silent. */
  async function transferred(
    input: Record<string, unknown>,
    work: (transfer: Under) => Promise<Answer>,
  ): Promise<Answer> {
    const { transfer: id } = input;
    if (
      typeof id !== 'string' ||
      !id ||
      id.length > MAX_ID_LENGTH ||
      transfers.has(id)
    )
      throw new Refusal(
        'invalid_argument',
        'A transfer needs an id of its own.',
      );
    if (transfers.size >= MAX_TRANSFERS)
      throw new Refusal(
        'too_many',
        `At most ${MAX_TRANSFERS} files at a time.`,
      );
    const transfer: Transfer = { cancelled: false, stop: () => undefined };
    transfers.set(id, transfer);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const moved = () => {
      clearTimeout(timer);
      timer = setTimeout(() => transfer.stop(), SILENCE_MS);
    };
    moved();
    try {
      return await work({
        stops: (stop) => (transfer.stop = stop),
        moved,
        cancelled: () => transfer.cancelled,
      });
    } catch (error) {
      if (transfer.cancelled)
        throw new Refusal('cancelled', 'The App cancelled this.');
      if (error instanceof Refusal) throw error;
      throw new Refusal('unavailable', 'No answer from the instance.');
    } finally {
      clearTimeout(timer);
      transfers.delete(id);
    }
  }

  /** What the backend said, for the App to judge. */
  function answered(status: number, type: string, body: ArrayBuffer): Answer {
    if (status >= 300 && status < 400) throw redirected();
    if (body.byteLength > MAX_ANSWER_BYTES) throw tooLong();
    return { ok: true, status, type, body: new TextDecoder().decode(body) };
  }
  const redirected = () =>
    new Refusal('not_allowed', 'The backend answered with a redirect.');
  const tooLong = () =>
    new Refusal('failed', 'The backend answered with more than 1 MiB.');

  function upload(input: Record<string, unknown>): Promise<Answer> {
    const { method } = input;
    if (method !== 'POST' && method !== 'PUT')
      throw invalid('hatch.files.upload', '{ transfer, id, path, method }');
    const url = address('hatch.files.upload', input.path);
    const file = held(input.id);
    return transferred(
      input,
      ({ stops, moved }) =>
        new Promise((resolve, reject) => {
          // `fetch` tells no progress of what it sends.
          const request = new XMLHttpRequest();
          stops(() => request.abort());
          request.open(method, url);
          request.responseType = 'arraybuffer';
          request.setRequestHeader('x-hatch-body', 'streamed');
          request.setRequestHeader(
            'content-type',
            file.type || 'application/octet-stream',
          );
          let told = 0;
          const tell = (sent: number) => {
            told = Date.now();
            options.send('hatch.files.progress', {
              transfer: input.transfer,
              sent,
              total: file.size,
            });
          };
          request.upload.addEventListener('progress', ({ loaded }) => {
            moved();
            if (Date.now() - told >= PROGRESS_MS && loaded < file.size)
              tell(loaded);
          });
          request.upload.addEventListener('load', () => tell(file.size));
          request.addEventListener('progress', ({ loaded }) => {
            moved();
            if (loaded <= MAX_ANSWER_BYTES) return;
            reject(tooLong());
            request.abort();
          });
          request.addEventListener('abort', () => reject(new Error('stopped')));
          request.addEventListener('error', () => {
            // Moved or changed since it was picked, or no connection.
            file
              .slice(0, 1)
              .arrayBuffer()
              .then(
                () => reject(new Error('no answer')),
                () => reject(gone(file)),
              );
          });
          request.addEventListener('load', () => {
            try {
              // The platform drops the `Location` of every answer, so a
              // redirect of the App's ends as its 3xx (`answered`). A browser
              // follows one of something before the platform.
              if (request.responseURL !== url) throw redirected();
              resolve(
                answered(
                  request.status,
                  request.getResponseHeader('content-type') ?? '',
                  request.response as ArrayBuffer,
                ),
              );
            } catch (error) {
              reject(error);
            }
          });
          request.send(file);
        }),
    );
  }

  /** What the App made and hands over, of call `name`. */
  function made(name: string, { content, type }: Record<string, unknown>) {
    // Base64 has four signs for three bytes.
    const text = content as string;
    if ((text.length / 4) * 3 > MAX_CONTENT_BYTES + 2)
      throw new Refusal('too_large', 'An App hands over at most 8 MiB.');
    try {
      return new Blob([fromBase64(text)], { type: (type as string) || '' });
    } catch {
      throw invalid(name, 'content as base64');
    }
  }

  /** The backend's file at `url` with its name, or another answer of it. */
  async function fetched(
    url: string,
    name: unknown,
    { stops, moved }: Under,
  ): Promise<{ blob: Blob; name: string } | Answer> {
    const abort = new AbortController();
    stops(() => abort.abort());
    const response = await fetch(url, {
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'manual',
      signal: abort.signal,
    });
    if (response.type === 'opaqueredirect') throw redirected();
    let left = response.ok ? Infinity : MAX_ANSWER_BYTES;
    const watched = new Response(
      response.body?.pipeThrough(
        new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
          transform(chunk, controller) {
            moved();
            left -= chunk.byteLength;
            if (left < 0) throw tooLong();
            controller.enqueue(chunk);
          },
        }),
      ),
    );
    const type = response.headers.get('content-type') ?? '';
    if (!response.ok) {
      const body = await watched.arrayBuffer().catch((error: unknown) => {
        // A body that fails says so in the browser's words, not in ours.
        throw left < 0 ? tooLong() : error;
      });
      return answered(response.status, type, body);
    }
    const whole = await watched.blob();
    return {
      blob: whole.slice(0, whole.size, type),
      name:
        (name as string | null | undefined) ??
        dispositionName(response.headers.get('content-disposition')) ??
        lastSegment(url),
    };
  }

  /** Whether `input` names a file of the backend or one the App made. */
  function isOutgoing(input: Record<string, unknown>): boolean {
    const { path, name, type, content } = input;
    const own = absent(path);
    return (
      own !== absent(content) &&
      Boolean(typeof name === 'string' ? name : !own && absent(name)) &&
      (absent(type) || typeof type === 'string') &&
      (own ? typeof content === 'string' : typeof path === 'string')
    );
  }

  function save(input: Record<string, unknown>): Promise<Answer> {
    const { path, name } = input;
    if (!isOutgoing(input))
      throw invalid(
        'hatch.files.save',
        '{ transfer, path, name? } or { transfer, name, type?, content }',
      );
    if (absent(path)) {
      const blob = made('hatch.files.save', input);
      shown();
      return transferred(input, async () => {
        download(blob, name as string);
        return { ok: true, result: 'saved' };
      });
    }
    const url = address('hatch.files.save', path);
    shown();
    // The webhook takes the page's session only from a request that names
    // where it comes from, and there a browser leaves that out of a GET.
    if (!isSecureContext)
      throw new Refusal(
        'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM',
        'A browser saves a file of the backend only on an https:// address of the instance.',
      );
    return transferred(input, async (under) => {
      const file = await fetched(url, name, under);
      if ('ok' in file) return file;
      if (under.cancelled()) throw new Error('cancelled');
      download(file.blob, file.name);
      return { ok: true, result: 'saved' };
    });
  }

  async function share(input: Record<string, unknown>): Promise<Answer> {
    const { id, path, name, content, text, url } = input;
    if (typeof navigator.share !== 'function')
      throw new Refusal(
        'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM',
        'This browser has no share sheet here.',
      );
    const files = [id, path, content].filter((one) => !absent(one)).length;
    if (files === 0) {
      if (
        !(typeof text === 'string' ? text : absent(text) && !absent(url)) ||
        !(absent(url) || typeof url === 'string')
      )
        throw invalid('hatch.share.open', SHARE_SHAPE);
      if (typeof text === 'string' && text.length > MAX_TEXT_LENGTH)
        throw new Refusal(
          'too_large',
          `At most ${MAX_TEXT_LENGTH} characters are shared.`,
        );
      if (typeof url === 'string' && !(isLink(url) && /^http/i.test(url)))
        throw new Refusal('not_allowed', 'An App shares http(s) links only.');
      return sheet({
        ...(typeof text === 'string' && { text }),
        ...(typeof url === 'string' && { url }),
      });
    }
    if (
      files > 1 ||
      !absent(text) ||
      !absent(url) ||
      !(typeof id === 'string' || isOutgoing(input))
    )
      throw invalid('hatch.share.open', SHARE_SHAPE);
    const from = absent(path) ? null : address('hatch.share.open', path);
    let file = absent(id) ? null : held(id);
    if (!absent(content)) {
      const blob = made('hatch.share.open', input);
      file = new File([blob], name as string, { type: blob.type });
    }
    shown();
    pressed();
    return transferred(input, async (under) => {
      if (from !== null) {
        const answer = await fetched(from, name, under);
        if ('ok' in answer) return answer;
        if (under.cancelled()) throw new Error('cancelled');
        const { blob } = answer;
        file = new File([blob], answer.name || 'file', { type: blob.type });
        if (navigator.userActivation?.isActive === false)
          throw new Refusal('needs_touch', SHARED_TOO_LATE);
      }
      return sheet({ files: [shareable(file!)] });
    });
  }

  /** Shows the browser's share sheet, and does not wait for the user. */
  async function sheet(data: ShareData): Promise<Answer> {
    shown();
    pressed();
    const unshared = () =>
      new Refusal(
        'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM',
        `This browser does not share ${data.files![0].name}. saveFile() gives it to the user.`,
      );
    if (data.files && !navigator.canShare?.(data)) throw unshared();
    const touched = navigator.userActivation?.isActive === true;
    let failure: unknown;
    await Promise.race([
      navigator.share(data).catch((error: unknown) => {
        failure = error;
      }),
      new Promise((resolve) => setTimeout(resolve, SHARE_SHOWS_MS)),
    ]);
    switch ((failure as { name?: unknown } | undefined)?.name) {
      case undefined:
      // The user closed it.
      case 'AbortError':
        return { ok: true };
      // Too long after the press, or a kind of file Chromium does not share:
      // it says so only here, in the same words.
      case 'NotAllowedError':
        if (!touched) throw new Refusal('needs_touch', NEEDS_TOUCH);
        if (data.files) throw unshared();
        break;
      case 'InvalidStateError':
        throw new Refusal('busy', 'A share sheet is open already.');
    }
    throw new Refusal('failed', 'The browser did not show a share sheet.');
  }

  function open(url: unknown): Answer {
    if (typeof url !== 'string') throw invalid('hatch.links.open', '{ url }');
    if (!isLink(url))
      throw new Refusal(
        'not_allowed',
        'An App opens http(s), mailto and tel links only.',
      );
    shown();
    pressed();
    if (/^https?:/i.test(url))
      window.open(url, '_blank', 'noopener,noreferrer');
    else click((link) => (link.href = url));
    return { ok: true };
  }

  async function copy(text: unknown): Promise<Answer> {
    if (typeof text !== 'string')
      throw invalid('hatch.clipboard.write', '{ text }');
    if (text.length > MAX_TEXT_LENGTH)
      throw new Refusal(
        'too_large',
        `At most ${MAX_TEXT_LENGTH} characters go on the clipboard.`,
      );
    shown();
    pressed();
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      if (!copyBySelection(text))
        throw new Refusal('failed', 'The browser did not copy the text.');
    }
    return { ok: true };
  }

  return {
    async call(name, input): Promise<Answer> {
      try {
        switch (name) {
          case 'hatch.files.pick':
            return await pick(input);
          case 'hatch.files.read':
            return await read(input);
          case 'hatch.files.upload':
            return await upload(input);
          case 'hatch.files.save':
            return await save(input);
          case 'hatch.files.cancel': {
            const transfer = transfers.get(String(input.transfer));
            if (transfer) {
              transfer.cancelled = true;
              transfer.stop();
            }
            return { ok: true };
          }
          case 'hatch.files.release':
            if (!Array.isArray(input.ids))
              throw invalid('hatch.files.release', '{ ids }');
            for (const id of input.ids) files.delete(String(id));
            return { ok: true };
          case 'hatch.links.open':
            return open(input.url);
          case 'hatch.clipboard.write':
            return await copy(input.text);
          case 'hatch.share.open':
            return await share(input);
          default:
            throw new Refusal(
              'unimplemented',
              `${name} is not a host function.`,
            );
        }
      } catch (error) {
        return error instanceof Refusal
          ? { ok: false, code: error.code, message: error.message }
          : { ok: false, code: 'failed', message: String(error) };
      }
    },
  };
}
