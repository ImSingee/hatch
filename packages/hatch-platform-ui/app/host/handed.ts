/**
 * Files the user hands the app without a picker: pasted into a field or
 * dropped on a view. Bytes come as `File`s (a screenshot, an image out of
 * a page), files of a file manager as `file:` URLs, which NSH lets the app
 * read once its handler got them.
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
import type { LocalFile } from './api';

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

/** The photo as the picker gives one: no longer than 1280 pixels a side.
 * One the platform cannot scale stays as it is. */
async function scaled(photo: Blob): Promise<Blob> {
  try {
    // What NSH's canvas cannot draw it leaves out without an error, and the
    // photo would be blank: it takes no `blob:` URL, and no long string put
    // together with `+` or a template (QuickJS keeps one as a rope, which
    // `drawImage` does not see as a string). `join` makes a plain one.
    const bytes = Buffer.from(await photo.arrayBuffer());
    // macOS turns a camera's photo upright as it reads it, Windows does
    // not: it is read as stored everywhere, and turned here.
    const orientation = takeOrientation(bytes);
    const url = [
      'data:',
      photo.type,
      ';base64,',
      bytes.toString('base64'),
    ].join('');
    const { width, height } = await Image.getSize(url);
    const scale = PHOTO_MAX_DIMENSION / Math.max(width, height);
    if (!(scale < 1)) return photo;
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const canvas = turnsSideways(orientation)
      ? new OffscreenCanvas(h, w)
      : new OffscreenCanvas(w, h);
    const context = canvas.getContext('2d');
    context.transform(...turnUpright(orientation, w, h));
    context.drawImage(url, 0, 0, w, h);
    return await canvas.convertToBlob({ type: 'image/png', scale: 1 });
  } catch {
    return photo;
  }
}

/** A file of these bytes. An image the model can see goes as a photo, as
 * in the Web UI; anything else is uploaded. */
async function ofBytes(
  name: string,
  type: string,
  bytes: Blob,
): Promise<LocalFile> {
  const photo = PHOTO_TYPES.has(type);
  const blob = photo ? await scaled(bytes) : bytes;
  return {
    name,
    type: photo ? blob.type || type : type,
    size: blob.size,
    image: type.startsWith('image/'),
    photo,
    stream: blob.size > MAX_ATTACHMENT_BYTES ? null : () => blob.stream(),
  };
}

/** NSH holds at most 64 MB of file data at once: one file is read after
 * another. */
let reads: Promise<unknown> = Promise.resolve();
function readInTurn(path: string): Promise<Uint8Array> {
  const read = reads.then(() => readFile(path));
  reads = read.catch(() => undefined);
  return read;
}

const CHUNK = 256 * 1024;

/** The file's bytes, read when the upload asks for them, in pieces so that
 * its progress shows. */
function fileStream(path: string): ReadableStream<Uint8Array> {
  let bytes: Uint8Array | null = null;
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      bytes ??= await readInTurn(path);
      if (offset < bytes.length) {
        controller.enqueue(bytes.subarray(offset, offset + CHUNK));
        offset += CHUNK;
      }
      if (offset >= bytes.length) controller.close();
    },
  });
}

async function ofUri(uri: string, given?: string): Promise<LocalFile> {
  const file: LocalFile = {
    name: uri,
    type: 'application/octet-stream',
    size: 0,
    image: false,
    photo: false,
    stream: null,
  };
  try {
    const path = fileURLToPath(uri);
    file.name = path.split(/[/\\]/).filter(Boolean).at(-1) ?? path;
    const info = await stat(path);
    if (info.isDirectory()) return { ...file, problem: 'folder' };
    if (!info.isFile()) return { ...file, problem: 'unreadable' };
    file.type = given || typeOf(file.name);
    file.image = file.type.startsWith('image/');
    file.size = info.size;
    if (info.size > MAX_ATTACHMENT_BYTES) return file;
    if (PHOTO_TYPES.has(file.type)) {
      const bytes = await readInTurn(path);
      return await ofBytes(
        file.name,
        file.type,
        new Blob([bytes as BlobPart], { type: file.type }),
      );
    }
    return { ...file, stream: () => fileStream(path) };
  } catch (error) {
    // The host lets NSH read what the user hands over on any local drive,
    // so what it refuses is on a network share (Windows).
    const refused = (error as { code?: string }).code === 'ERR_ACCESS_DENIED';
    return { ...file, problem: refused ? 'remote' : 'unreadable' };
  }
}

/** The files of a paste or a drop, for a message; as many as one pick
 * gives. */
export async function handedFiles(handed: Handed): Promise<LocalFile[]> {
  const sources: (() => LocalFile | Promise<LocalFile>)[] = [
    ...handed.files.map(
      (file) => () => ofBytes(file.name, file.type || typeOf(file.name), file),
    ),
    ...handed.uris.map(
      (uri, index) => () => ofUri(uri, handed.mimeTypes?.[index]),
    ),
    ...(handed.tooLarge ?? []).map(({ name, type, size }) => () => ({
      name,
      type,
      size,
      image: type.startsWith('image/'),
      photo: false,
      stream: null,
    })),
  ];
  return Promise.all(sources.slice(0, PICK_LIMIT).map((read) => read()));
}
