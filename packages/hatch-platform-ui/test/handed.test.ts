/**
 * Pasted and dropped files as a message takes them, over real files: which
 * are photos, which are uploaded, and why one cannot be.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handedFiles as handed } from '../app/host/handed';
import type { LocalFile } from '../app/host/api';

const native = vi.hoisted(() => ({
  size: { width: 10, height: 10 },
  drawn: [] as number[][],
  turned: [] as number[][],
  canvas: [] as number[],
  sent: '',
  /** What a photo whose data is damaged leaves on the canvas. */
  damaged: null as null | 'blank' | 'black',
  /** Photos and files being read or scaled now, and the most at once. */
  busy: 0,
  most: 0,
}));

/** As NSH reads files: what it does not find, or the host does not grant,
 * it refuses alike. */
vi.mock('fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return {
    ...real,
    stat: (at: string) =>
      real.stat(at).catch(() => {
        throw Object.assign(new Error('refused'), {
          code: 'ERR_ACCESS_DENIED',
        });
      }),
    readFile: async (at: string) => {
      native.busy += 1;
      native.most = Math.max(native.most, native.busy);
      return real.readFile(at).finally(() => (native.busy -= 1));
    },
  };
});

vi.mock('nsh', () => ({
  Image: { getSize: async () => native.size },
  OffscreenCanvas: class {
    constructor(
      readonly width: number,
      readonly height: number,
    ) {}
    drawn = 'blank';
    getContext() {
      return {
        fillStyle: '',
        fillRect: () => {
          this.drawn = 'black';
        },
        transform: (...by: number[]) => void native.turned.push(by),
        // As NSH's canvas, which draws nothing for a `blob:` URL.
        drawImage: (url: string, ...at: number[]) => {
          if (!url.startsWith('data:image/')) return;
          native.drawn.push(at);
          native.sent = url;
          native.canvas = [this.width, this.height];
          this.drawn = native.damaged ?? 'small';
        },
      };
    }
    convertToBlob = async () => {
      native.busy += 1;
      native.most = Math.max(native.most, native.busy);
      await new Promise((resolve) => setTimeout(resolve, 1));
      native.busy -= 1;
      return new Blob([this.drawn], { type: 'image/png' });
    };
  },
}));

const MB = 1024 * 1024;
let folder = '';
const url = (name: string) => pathToFileURL(path.join(folder, name)).href;
function put(name: string, content: string): string {
  fs.writeFileSync(path.join(folder, name), content);
  return url(name);
}
const text = async (stream?: ReadableStream<Uint8Array>) =>
  new Response(stream as BodyInit).text();
const handedFiles = (files: Parameters<typeof handed>[0]) =>
  Promise.all(handed(files).map((file) => file.look()));
/** A photo as the message carries it. */
async function prepared(
  file: LocalFile,
  signal = new AbortController().signal,
) {
  const photo = await file.prepare?.(signal);
  return photo instanceof Blob
    ? { type: photo.type, text: await photo.text() }
    : photo;
}

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hatch-handed-'));
  native.size = { width: 10, height: 10 };
  native.drawn = [];
  native.turned = [];
  native.damaged = null;
  native.most = 0;
});
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

describe('handedFiles', () => {
  it('reads files under any name when their upload asks for them', async () => {
    const names = ['two words.txt', '100% done #1?.csv', '种子 清单.pdf'];
    const files = await handedFiles({
      files: [],
      uris: names.map((name) => put(name, `in ${name}`)),
    });
    expect(files.map(({ name, type, photo }) => [name, type, photo])).toEqual([
      [names[0], 'text/plain', false],
      [names[1], 'text/csv', false],
      [names[2], 'application/pdf', false],
    ]);
    expect(files.map(({ size }) => size)).toEqual(
      names.map((name) => Buffer.byteLength(`in ${name}`)),
    );
    for (const [index, file] of files.entries()) {
      expect(await text(file.stream?.())).toBe(`in ${names[index]}`);
      // A message sent again reads it again.
      expect(await text(file.stream?.())).toBe(`in ${names[index]}`);
    }
  });

  it('gives back the bytes of a file longer than one piece', async () => {
    const content = Buffer.alloc(600 * 1024, 'seed ').toString();
    const [file] = await handedFiles({ files: [], uris: [put('a', content)] });
    expect(await text(file.stream?.())).toBe(content);
    const [empty] = await handedFiles({ files: [], uris: [put('b', '')] });
    expect(await text(empty.stream?.())).toBe('');
  });

  it('says what cannot be attached: a folder, a missing file, one over 25 MB', async () => {
    fs.mkdirSync(path.join(folder, 'Beds.app'));
    put('large.zip', '');
    fs.truncateSync(path.join(folder, 'large.zip'), 25 * MB + 1);
    const [directory, missing, large] = await handedFiles({
      files: [],
      uris: [`${url('Beds.app')}/`, url('gone.txt'), url('large.zip')],
    });
    expect(directory).toMatchObject({
      name: 'Beds.app',
      problem: 'folder',
      stream: null,
    });
    expect(missing).toMatchObject({
      name: 'gone.txt',
      problem: 'unreadable',
      stream: null,
    });
    expect(large).toMatchObject({ size: 25 * MB + 1, stream: null });
    expect(large.problem).toBeUndefined();
    // As Windows names one on a share.
    expect(
      await handedFiles({ files: [], uris: ['file://nas/beds/my%20plan.txt'] }),
    ).toMatchObject([{ name: 'my plan.txt', problem: 'remote', stream: null }]);
    // One NSH did not read.
    const unread = { name: 'wall.tiff', type: 'image/tiff', size: 9e9 };
    expect(
      await handedFiles({ files: [], uris: [], tooLarge: [unread] }),
    ).toMatchObject([{ ...unread, stream: null }]);
  });

  it('takes images the model sees as photos, scaled as a picked one is', async () => {
    native.size = { width: 5120, height: 2880 };
    const [pasted, dropped, heic] = await handedFiles({
      files: [new File(['large'], 'image.png', { type: 'image/png' })],
      uris: [put('leaf.JPG', 'large'), put('leaf.heic', 'large')],
      mimeTypes: ['image/jpeg', 'image/heic'],
    });
    for (const photo of [pasted, dropped]) {
      expect(photo).toMatchObject({ photo: true, stream: null });
      expect(await prepared(photo)).toEqual({
        type: 'image/png',
        text: 'small',
      });
    }
    expect(native.drawn).toEqual([
      [0, 0, 1280, 720],
      [0, 0, 1280, 720],
    ]);
    // Uploaded: the model does not take it.
    expect(heic).toMatchObject({ photo: false, image: true });
    expect(await text(heic.stream?.())).toBe('large');
  });

  it('keeps a small photo as it is, and takes as many files as a pick', async () => {
    const files = await handedFiles({
      files: [new File(['tiny'], 'image.gif', { type: 'image/gif' })],
      uris: Array.from({ length: 40 }, (_, index) => put(`${index}.txt`, 'x')),
    });
    expect(files.length).toBe(10);
    expect(await prepared(files[0])).toEqual({
      type: 'image/gif',
      text: 'tiny',
    });
  });

  it('reads and scales one photo at a time, and none that was removed', async () => {
    native.size = { width: 4000, height: 2000 };
    const files = await handedFiles({
      files: [new File(['large'], 'image.png', { type: 'image/png' })],
      uris: Array.from({ length: 4 }, (_, index) => put(`${index}.png`, 'x')),
    });
    // Nothing is read before the message takes them.
    expect(native.most).toBe(0);
    const removed = AbortSignal.abort();
    await Promise.all(
      files.map((file, index) =>
        prepared(file, index === 2 ? removed : undefined),
      ),
    );
    expect(native.most).toBe(1);
    expect(native.drawn.length).toBe(4);
  });

  it('refuses a photo nothing is drawn of, and one gone since', async () => {
    native.size = { width: 4000, height: 2000 };
    const [damaged, gone] = await handedFiles({
      files: [],
      uris: [put('damaged.png', 'x'), put('gone.png', 'x')],
    });
    fs.rmSync(path.join(folder, 'gone.png'));
    for (const left of ['blank', 'black'] as const) {
      native.damaged = left;
      expect(await prepared(damaged)).toBe('photo');
    }
    expect(await prepared(gone)).toBe('unreadable');
  });

  it('turns a camera photo upright itself, once', async () => {
    // A JPEG's start with an EXIF orientation, in either byte order.
    const jpeg = (orientation: number, little: boolean) => {
      const tiff = Buffer.alloc(26);
      const short = (value: number, at: number) =>
        little ? tiff.writeUInt16LE(value, at) : tiff.writeUInt16BE(value, at);
      tiff.write(little ? 'II' : 'MM');
      short(42, 2);
      if (little) tiff.writeUInt32LE(8, 4);
      else tiff.writeUInt32BE(8, 4);
      short(1, 8);
      short(0x0112, 10);
      short(3, 12);
      short(orientation, 18);
      return Buffer.concat([
        Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xe1, 0, 34]),
        Buffer.from('Exif\0\0'),
        tiff,
        Buffer.from([0xff, 0xda]),
      ]);
    };
    native.size = { width: 4000, height: 2000 };
    for (const little of [true, false]) {
      const photo = new File([jpeg(6, little)], 'a.jpg', {
        type: 'image/jpeg',
      });
      await prepared((await handedFiles({ files: [photo], uris: [] }))[0]);
      expect(native.canvas).toEqual([640, 1280]);
      expect(native.turned.at(-1)).toEqual([0, 1, -1, 0, 640, 0]);
      expect(native.drawn.at(-1)).toEqual([0, 0, 1280, 640]);
      // The platform is not to turn it as well.
      expect(Buffer.from(native.sent.split(',')[1], 'base64')).toEqual(
        jpeg(1, little),
      );
    }
    // Without one, and cut short.
    for (const bytes of [jpeg(1, true), jpeg(6, true).subarray(0, 24)]) {
      const photo = new File([new Uint8Array(bytes)], 'a.jpg', {
        type: 'image/jpeg',
      });
      await prepared((await handedFiles({ files: [photo], uris: [] }))[0]);
      expect(native.canvas).toEqual([1280, 640]);
      expect(native.turned.at(-1)).toEqual([1, 0, 0, 1, 0, 0]);
    }
  });
});
