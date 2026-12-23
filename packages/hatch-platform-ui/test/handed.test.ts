/**
 * Pasted and dropped files as a message takes them, over real files: which
 * are photos, which are uploaded, and why one cannot be.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handedFiles } from '../app/host/handed';

const native = vi.hoisted(() => ({
  size: { width: 10, height: 10 },
  drawn: [] as number[][],
}));

/** Where NSH refuses to read: a share of the network, under the host's
 * grant. */
vi.mock('fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return {
    ...real,
    stat: (at: string) =>
      at.includes('on a share')
        ? Promise.reject(
            Object.assign(new Error('refused'), { code: 'ERR_ACCESS_DENIED' }),
          )
        : real.stat(at),
  };
});

vi.mock('nsh', () => ({
  Image: { getSize: async () => native.size },
  OffscreenCanvas: class {
    constructor(
      readonly width: number,
      readonly height: number,
    ) {}
    getContext() {
      return {
        // As NSH's canvas, which draws nothing for a `blob:` URL.
        drawImage: (url: string, ...at: number[]) => {
          if (url.startsWith('data:image/')) native.drawn.push(at);
        },
      };
    }
    convertToBlob = async () => new Blob(['small'], { type: 'image/png' });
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

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hatch-handed-'));
  native.size = { width: 10, height: 10 };
  native.drawn = [];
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
    expect(
      await handedFiles({ files: [], uris: [put('on a share.txt', 'x')] }),
    ).toMatchObject([{ problem: 'remote', stream: null }]);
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
    expect(native.drawn).toEqual([
      [0, 0, 1280, 720],
      [0, 0, 1280, 720],
    ]);
    for (const photo of [pasted, dropped]) {
      expect(photo).toMatchObject({ photo: true, type: 'image/png', size: 5 });
      expect(await text(photo.stream?.())).toBe('small');
    }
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
    expect(files[0]).toMatchObject({ type: 'image/gif', size: 4 });
  });
});
