import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseServerCommand, runServer } from './server';

const parse = (...args: string[]) =>
  parseServerCommand(['server', 'tailscale', ...args], 0).command;

it('maps the Tailscale commands', () => {
  expect(parse('status')).toEqual({ kind: 'tailscale-status' });
  expect(parse('connect')).toEqual({ kind: 'tailscale-connect', yes: false });
  expect(
    parse('connect', '--hostname', 'desk-1', '--auth-key-file', '-', '--yes'),
  ).toEqual({
    kind: 'tailscale-connect',
    hostname: 'desk-1',
    authKeyFile: '-',
    yes: true,
  });
  expect(parse('disconnect', '--yes')).toEqual({
    kind: 'tailscale-disconnect',
    yes: true,
  });
});

it.each([
  [],
  ['status', 'extra'],
  ['connect', '--hostname', 'Desk'],
  ['connect', '--hostname', 'desk-'],
  ['connect', '--auth-key-file', ''],
  ['disconnect', '--hostname', 'desk'],
])('refuses unusable input before any request: %j', (...args) => {
  expect(() => parse(...args)).toThrow(
    expect.objectContaining({ code: 'invalid_arguments' }),
  );
});

it('refuses a key on the command line without repeating it', () => {
  expect(() => parse('connect', '--auth-key', 'tskey-test')).toThrow(
    /^(?!.*tskey-test).*--auth-key-file/,
  );
});

describe('against a platform', () => {
  let dir: string;
  let server: Server;
  let url: string;
  /** The private address the platform reports. */
  let origin: string | undefined;
  let requests: { method: string; body: string }[];

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'hatch-cli-tailscale-'));
    requests = [];
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        requests.push({
          method: request.url!.split('/').at(-1)!,
          body: Buffer.concat(chunks).toString('latin1'),
        });
        // An empty message, or `status { origin }` in the binary encoding.
        const text = Buffer.from(origin ?? '');
        const status = origin
          ? Buffer.concat([Buffer.from([0x32, text.length]), text])
          : Buffer.alloc(0);
        response.setHeader('content-type', 'application/proto');
        response.end(
          Buffer.concat([Buffer.from([0x0a, status.length]), status]),
        );
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    vi.stubEnv('HATCH_CLI_URL', url);
    vi.stubEnv('HATCH_CLI_API_KEY', 'test-api-key');
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await new Promise((resolve) => {
      server.close(resolve);
    });
    await rm(dir, { recursive: true, force: true });
  });
  const run = (...args: string[]) =>
    runServer(
      ['server', 'tailscale', ...args],
      0,
      new AbortController().signal,
    );
  const methods = () => requests.map((request) => request.method);

  it('sends a key from a file, and refuses one that is not a key', async () => {
    origin = undefined;
    const file = path.join(dir, 'key');
    await writeFile(file, 'tskey-test\n');
    await run('connect', '--auth-key-file', file);
    expect(methods()).toEqual(['GetTailscaleStatus', 'ConnectTailscale']);
    expect(requests[1].body).toMatch(/tskey-test$/);

    await writeFile(file, 'tskey one two');
    await expect(run('connect', '--auth-key-file', file)).rejects.toMatchObject(
      {
        code: 'invalid_input',
        message: expect.not.stringContaining('tskey'),
      },
    );
    expect(requests).toHaveLength(2);
  });

  it.each([
    ['connect', 'ConnectTailscale'],
    ['disconnect', 'DisconnectTailscale'],
  ])(
    'does not %s through the address it would close, unless told to',
    async (operation, method) => {
      origin = url;
      await expect(run(operation)).rejects.toMatchObject({
        code: 'tailscale_in_use',
        exitCode: 6,
      });
      expect(methods()).toEqual(['GetTailscaleStatus']);
      await run(operation, '--yes');
      expect(methods()).toEqual(['GetTailscaleStatus', method]);
    },
  );
});
