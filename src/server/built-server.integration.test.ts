/**
 * What the built server sends for its static files and pages. It needs
 * `pnpm build:platform` and `pnpm build:platform-ui` first, so CI runs it after its build step:
 *
 *   HATCH_BUILT_SERVER_TEST=1 pnpm exec vitest run --project unit src/server/built-server.integration.test.ts
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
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

    it('renders React’s shell beside a built NSH web UI, and serves that one to a browser that chose it', async () => {
      // The server runs as in the build (`TSS_PRERENDERING`), where the
      // default is React's: the shell must not be the NSH page.
      const react = await get('/dashboard');
      expect(react.headers).toMatchObject({
        'cache-control': 'private, no-cache',
        vary: expect.stringMatching(/cookie/i),
      });
      expect(react.headers['content-security-policy']).toBeUndefined();
      expect(react.headers['set-cookie']).toBeUndefined();
      expect(react.body.toString()).not.toContain('data-web-ui');
      // The shell names the page's own files besides those of every page.
      const preloads = async (path: string) =>
        (await get(path)).body.toString().split('rel="modulepreload"').length;
      expect(await preloads('/dashboard')).toBeGreaterThan(
        await preloads('/no-such-page'),
      );

      const chosen = await get('/dashboard?web-ui=nsh');
      expect(chosen.status).toBe(302);
      expect(chosen.headers.location).toBe('/dashboard');
      const cookie = chosen.headers['set-cookie']![0].split(';')[0];

      const nsh = await get('/dashboard', {
        cookie,
        'accept-encoding': 'br',
      });
      expect(nsh.headers).toMatchObject({
        'content-type': 'text/html; charset=utf-8',
        'content-encoding': 'br',
        'cache-control': 'private, no-cache',
        vary: expect.stringMatching(/cookie/i),
        'content-security-policy':
          expect.stringContaining("default-src 'none'"),
      });
      const page = brotliDecompressSync(nsh.body).toString();
      // Its policy refuses what lies in the page itself, but by its hash.
      expect(page).not.toMatch(/\sstyle=|\son\w+=/);
      const own = [...page.matchAll(/<(script|style)>([^]*?)<\/\1>/g)];
      expect(own.map(([, tag]) => tag).sort()).toEqual([
        'script',
        'style',
        'style',
      ]);
      const policy = String(nsh.headers['content-security-policy']).split('; ');
      for (const [, tag, text] of own)
        expect(
          policy.find((directive) => directive.startsWith(`${tag}-src `)),
        ).toContain(
          `'sha256-${createHash('sha256').update(text).digest('base64')}'`,
        );
      // A request that never ends must not keep the way back to React from
      // showing: the page is drawn before any is answered.
      expect(page).not.toContain('rel="stylesheet"');
      for (const [tag] of page.matchAll(/<script [^>]*>/g))
        expect(tag).toMatch(/ defer| type="(?:module|application\/json)"/);
      const files = new Set(
        [...page.matchAll(/"(\/api\/platform-ui\/[^"]+)"/g)].map(
          ([, file]) => file,
        ),
      );
      expect(files.size).toBeGreaterThan(8);
      for (const file of files) {
        const { status, headers } = await get(file, {
          'accept-encoding': 'br',
        });
        expect({ file, status, cache: headers['cache-control'] }).toEqual({
          file,
          status: 200,
          cache: 'public, max-age=31536000, immutable',
        });
      }
      // A page of an older build asks for files that are gone.
      const gone = await get('/api/platform-ui/app.0123456789.js', { cookie });
      expect(gone.status).toBe(404);
      expect(gone.body.toString()).toBe('Not found');
      // How a page asks whether they are (`isOutdated`).
      const head = async (file: string) =>
        (await get(file, undefined, 'HEAD')).status;
      expect(await head([...files][0])).toBe(200);
      expect(await head('/api/platform-ui/app.0123456789.js')).toBe(404);

      // The CLI's sign-in page is React's in both; it leads back to the NSH UI.
      const authorize = await get('/cli/authorize', { cookie });
      expect(authorize.headers['content-security-policy']).toBeUndefined();
      const marked = /<html data-web-ui="nsh" data-nsh-files="([^"]+)"/.exec(
        authorize.body.toString(),
      );
      const ahead = marked![1].split(' ');
      expect(ahead.length).toBeGreaterThan(4);
      for (const file of ahead) expect(files).toContain(file);
    });
  },
);
