/**
 * Files the user hands the app without a picker: pasted into a field or
 * dropped on a view. Bytes come as `File`s (a screenshot, an image out of
 * a page), files of a file manager as `file:` URLs, which NSH lets the app
 * read once its handler got them. On Windows NSH reads no bytes out of a
 * drop: an image dragged from a browser does not arrive there, a copied one
 * does.
 */
import { Buffer } from 'buffer';
import { readFile, stat } from 'fs/promises';
import { Image, OffscreenCanvas } from 'nsh';
import { fileURLToPath } from 'url';
import {
  MAX_ATTACHMENT_BYTES,
  PHOTO_MAX_DIMENSION,
  PHOTO_TYPES,
  PICK_LIMIT,
} from '../core/attachment-limits';
import {
  takeOrientation,
  turnsSideways,
  turnUpright,
} from '../core/photo-turn';
import type { HandedFile, LocalFile } from './api';

/** What a paste or a drop holds. */
export type Handed = {
  files: readonly File[];
  uris: readonly string[];
  /** The type of each of `uris` by its name, where the event says. */
  mimeTypes?: readonly string[];
  /** Files too large for NSH to read. */
  tooLarge?: readonly { name: string; type: string; size: number }[];
};

/** Types by extension, for a paste: it names none for its `uris`. */
const TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  zip: 'application/zip',
};

function typeOf(name: string): string {
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  return TYPES[extension] ?? 'application/octet-stream';
}

/** NSH stops the app once its JS holds 256 MB, and gives a file's bytes only
 * whole: what reads one waits for the one before it. A `Blob`'s bytes are
 * outside that limit. */
let work: Promise<unknown> = Promise.resolve();
function inTurn<T>(step: () => Promise<T>): Promise<T> {
  const done = work.then(step);
  work = done.catch(() => undefined);
  return done;
}

async function blobOf(path: string, type: string): Promise<Blob> {
  return new Blob([(await readFile(path)) as BlobPart], { type });
}

/** The photo as a URL the canvas draws, and how it is to be turned. */
async function drawable(photo: Blob) {
  const bytes = Buffer.from(await photo.arrayBuffer());
  // macOS turns a camera's photo upright as it reads it, Windows does
  // not: it is read as stored everywhere, and turned here.
  const orientation = takeOrientation(bytes);
  // What NSH's canvas cannot draw it leaves out without an error, and the
  // photo would be blank: it takes no `blob:` URL, and no long string put
  // together with `+` or a template (QuickJS keeps one as a rope, which
  // `drawImage` does not see as a string). `join` makes a plain one, needed
  // until https://github.com/longbridge/nsh/issues/7696 is fixed.
  const url = ['data:', photo.type, ';base64,', bytes.toString('base64')].join(
    '',
  );
  return { url, orientation };
}

const encoded = (canvas: OffscreenCanvas) =>
  canvas.convertToBlob({ type: 'image/png', scale: 1 });

async function same(a: Blob, b: Blob): Promise<boolean> {
  if (a.size !== b.size) return false;
  const left = new Uint8Array(await a.arrayBuffer());
  const right = new Uint8Array(await b.arrayBuffer());
  return left.every((byte, index) => byte === right[index]);
}

/** Nothing can be seen in `drawn`. The canvas reports no error for a photo
 * whose data is damaged: it leaves the picture empty, or, on macOS, black
 * all over. */
async function nothingIn(drawn: Blob, size: [number, number]) {
  for (const fill of [null, '#000000']) {
    const canvas = new OffscreenCanvas(...size);
    const context = canvas.getContext('2d');
    if (fill) {
      context.fillStyle = fill;
      context.fillRect(0, 0, ...size);
    }
    if (await same(drawn, await encoded(canvas))) return true;
  }
  return false;
}

/** The photo as the picker gives one: no longer than 1280 pixels a side.
 * One the platform cannot scale stays as it is; `photo` for a damaged one,
 * whose size can be read but in which nothing can be seen. */
async function scaled(photo: Blob): Promise<Blob | 'photo'> {
  try {
    const { url, orientation } = await drawable(photo);
    const { width, height } = await Image.getSize(url);
    const scale = PHOTO_MAX_DIMENSION / Math.max(width, height);
    if (!(scale < 1)) return photo;
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const size: [number, number] = turnsSideways(orientation) ? [h, w] : [w, h];
    const canvas = new OffscreenCanvas(...size);
    const context = canvas.getContext('2d');
    context.transform(...turnUpright(orientation, w, h));
    context.drawImage(url, 0, 0, w, h);
    const drawn = await encoded(canvas);
    return (await nothingIn(drawn, size)) ? 'photo' : drawn;
  } catch {
    return photo;
  }
}

/** An image the model can see, for the message, as in the Web UI. */
function photoFile(
  name: string,
  type: string,
  size: number,
  read: () => Promise<Blob>,
): LocalFile {
  const file = { name, type, size, image: true, photo: true, stream: null };
  if (size > MAX_ATTACHMENT_BYTES) return file;
  return {
    ...file,
    prepare: (signal) =>
      inTurn(async () => {
        // Removed while it waited.
        if (signal.aborted) return 'unreadable';
        const photo = await read().catch(() => null);
        return photo ? scaled(photo) : 'unreadable';
      }),
  };
}

const CHUNK = 256 * 1024;

/** The file's bytes, read when the upload asks for them, in pieces so that
 * its progress shows. */
function fileStream(path: string): ReadableStream<Uint8Array> {
  let file: Blob | null = null;
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      file ??= await inTurn(() => blobOf(path, ''));
      if (offset < file.size) {
        const piece = file.slice(offset, offset + CHUNK);
        controller.enqueue(new Uint8Array(await piece.arrayBuffer()));
        offset += CHUNK;
      }
      if (offset >= file.size) controller.close();
    },
  });
}

function ofFile(file: File): HandedFile {
  const type = file.type || typeOf(file.name);
  const { name, size } = file;
  const image = type.startsWith('image/');
  return {
    name,
    image,
    look: async () =>
      PHOTO_TYPES.has(type)
        ? photoFile(name, type, size, async () => file.slice(0, size, type))
        : {
            name,
            type,
            size,
            image,
            photo: false,
            stream: size > MAX_ATTACHMENT_BYTES ? null : () => file.stream(),
          },
  };
}

/** What a `file:` URL names, and whether that is on a network share:
 * Windows writes those with their computer (`file://server/share/a`). */
function named(uri: string): { name: string; share: boolean } {
  try {
    const { host, pathname } = new URL(uri);
    const name = pathname.split('/').filter(Boolean).at(-1);
    return {
      name: name ? decodeURIComponent(name) : uri,
      share: host !== '' && host !== 'localhost',
    };
  } catch {
    return { name: uri, share: false };
  }
}

function ofUri(uri: string, given?: string): HandedFile {
  const { name, share } = named(uri);
  const type = given || typeOf(name);
  const image = type.startsWith('image/');
  const file = { name, type, size: 0, image, photo: false, stream: null };
  return {
    name,
    image,
    look: async () => {
      try {
        const path = fileURLToPath(uri);
        const info = await stat(path);
        if (info.isDirectory())
          return { ...file, image: false, problem: 'folder' };
        if (!info.isFile()) return { ...file, problem: 'unreadable' };
        const { size } = info;
        if (PHOTO_TYPES.has(type))
          return photoFile(name, type, size, () => blobOf(path, type));
        return {
          ...file,
          size,
          stream: size > MAX_ATTACHMENT_BYTES ? null : () => fileStream(path),
        };
      } catch {
        // The host lets NSH read what the user hands over on any local
        // drive, and nothing on a share. NSH refuses with the same code
        // what it cannot find.
        return { ...file, problem: share ? 'remote' : 'unreadable' };
      }
    },
  };
}

/** The files of a paste or a drop, for a message; as many as one pick
 * gives. */
export function handedFiles(handed: Handed): HandedFile[] {
  return [
    ...handed.files.map(ofFile),
    ...handed.uris.map((uri, index) => ofUri(uri, handed.mimeTypes?.[index])),
    ...(handed.tooLarge ?? []).map(({ name, type, size }) => {
      const image = type.startsWith('image/');
      const file = { name, type, size, image, photo: false, stream: null };
      return { name, image, look: async () => file };
    }),
  ].slice(0, PICK_LIMIT);
}
