/**
 * What the built server sends for its static files and page shell. It needs
 * `pnpm build:platform` first, so CI runs it after its build step:
 *
 *   HATCH_BUILT_SERVER_TEST=1 pnpm exec vitest run --project unit src/server/built-server.integration.test.ts
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { request, type IncomingHttpHeaders } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const PUBLIC_DIR = 'dist/platform/public';
const DECODERS = { br: brotliDecompressSync, gzip: gunzipSync };

let server: ChildProcess | undefined;
let port = 0;
let log = '';

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port: free } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, 'close');
  return free;
}

/** `node:http` neither adds `Accept-Encoding` nor decodes the answer. */
async function get(
  path: string,
  headers: Record<string, string> = {},
  method = 'GET',
): Promise<{ status?: number; headers: IncomingHttpHeaders; body: Buffer }> {
  const call = request({ host: '127.0.0.1', port, path, method, headers });
  call.end();
  const [response] = await once(call, 'response');
  const chunks: Buffer[] = [];
  for await (const chunk of response) chunks.push(chunk);
  return {
    status: response.statusCode,
    headers: response.headers,
    body: Buffer.concat(chunks),
  };
}

describe.runIf(Boolean(process.env.HATCH_BUILT_SERVER_TEST))(
  'the built server',
  () => {
    let assets: string[];

    beforeAll(async () => {
      assets = await readdir(join(PUBLIC_DIR, 'assets'));
      port = await freePort();
      // As the build itself starts it to render the shell: without a
      // database, runtime data or background work.
      server = spawn(process.execPath, ['dist/platform/server/index.mjs'], {
        env: {
          PATH: process.env.PATH,
          TSS_PRERENDERING: 'true',
          HOST: '127.0.0.1',
          PORT: String(port),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      for (const stream of [server.stdout, server.stderr])
        stream?.on('data', (chunk: Buffer) => (log += chunk.toString()));
      await vi.waitFor(
        async () => {
          const { status } = await get('/robots.txt');
          if (status !== 200) throw new Error(`${status} from: ${log}`);
        },
        { timeout: 60_000, interval: 200 },
      );
    }, 70_000);

    afterAll(async () => {
      if (!server || server.exitCode !== null) return;
      server.kill();
      await once(server, 'exit');
    });

    it.each([
      ['.js', 'text/javascript; charset=utf-8'],
      ['.css', 'text/css; charset=utf-8'],
      ['.ttf', 'font/ttf'],
    ])('negotiates the encoding of a %s file', async (extension, type) => {
      const name = assets.find((file) => file.endsWith(`${extension}.br`))!;
      const path = `/assets/${name.slice(0, -'.br'.length)}`;
      const plain = await readFile(join(PUBLIC_DIR, path));
      const etags = new Set<string | undefined>();

      for (const [accept, coding] of [
        ['gzip, deflate, br, zstd', 'br'],
        ['gzip, deflate', 'gzip'],
        ['br;q=0.5, gzip;q=0.8', 'gzip'],
        ['br;q=0, *', 'gzip'],
        ['identity, br;q=0.5', undefined],
        ['br;q=0, gzip;q=0', undefined],
        [undefined, undefined],
      ] as const) {
        const headers = accept ? { 'accept-encoding': accept } : undefined;
        const full = await get(path, headers);
        expect({
          accept,
          status: full.status,
          coding: full.headers['content-encoding'],
          type: full.headers['content-type'],
          length: full.headers['content-length'],
          cache: full.headers['cache-control'],
          vary: full.headers.vary,
        }).toEqual({
          accept,
          status: 200,
          coding,
          type,
          length: String(full.body.length),
          cache: 'public, max-age=31536000, immutable',
          vary: 'Accept-Encoding',
        });
        const body = coding ? DECODERS[coding](full.body) : full.body;
        expect(body.equals(plain)).toBe(true);
        etags.add(full.headers.etag);

        const head = await get(path, headers, 'HEAD');
        expect(head.body).toHaveLength(0);
        expect(head.headers).toMatchObject({
          etag: full.headers.etag,
          'content-length': String(full.body.length),
        });
        const known = await get(path, {
          ...headers,
          'if-none-match': `"other", W/${full.headers.etag}`,
        });
        expect(known.status).toBe(304);
        expect(known.headers).toMatchObject({
          etag: full.headers.etag,
          vary: 'Accept-Encoding',
        });
      }
      expect(etags.size).toBe(3);
    });

    it('leaves files that are already compressed as they are', async () => {
      const font = assets.find((file) => file.endsWith('.woff2'))!;
      for (const path of [`/assets/${font}`, '/logo192.png']) {
        const answer = await get(path, { 'accept-encoding': 'gzip, br' });
        expect(answer.status).toBe(200);
        expect(answer.headers['content-encoding']).toBeUndefined();
        expect(answer.headers.vary).toBeUndefined();
        expect(answer.body).toEqual(await readFile(join(PUBLIC_DIR, path)));
      }
    });

    it('compresses the page shell and no API answer', async () => {
      const plain = await get('/login', {
        'accept-encoding': 'identity, br;q=0.5',
      });
      expect(plain.headers['content-encoding']).toBeUndefined();
      expect(plain.headers.vary).toMatch(/accept-encoding/i);
      for (const [accept, coding] of [
        ['gzip, br', 'br'],
        ['br;q=0.5, gzip', 'gzip'],
      ] as const) {
        const shell = await get('/login', { 'accept-encoding': accept });
        expect(shell.headers).toMatchObject({
          'content-type': 'text/html; charset=utf-8',
          'content-encoding': coding,
          'referrer-policy': plain.headers['referrer-policy'],
        });
        expect(shell.headers.vary).toMatch(/accept-encoding/i);
        expect(DECODERS[coding](shell.body).toString()).toContain('</html>');
      }
      const api = await get('/api/app-runtime/nsh/0.0.0/none.js', {
        'accept-encoding': 'gzip, br',
      });
      expect(api.status).toBe(404);
      expect(api.headers['content-encoding']).toBeUndefined();
    });
  },
);
