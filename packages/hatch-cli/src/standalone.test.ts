import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';
import { parseAppConfig } from '../../hatch-platform-api/standalone-app';
import { parseStandaloneCommand, runStandalone } from './standalone';

const get = vi.hoisted(() =>
  vi.fn<() => Promise<{ id: string; slug: string; name: string }>>(),
);
vi.mock('./client', async (original) => ({
  ...(await original<typeof import('./client')>()),
  platformClient: () => ({ apps: { get } }),
}));

/** The header of a PNG of this size, which is all the command reads. */
function png(width: number, height = width) {
  const bytes = Buffer.from(new ArrayBuffer(24));
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(bytes);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

const ID = ['--ios-bundle-id', 'com.example.todo'];
let dir: string;
let request: ReturnType<typeof vi.fn<typeof fetch>>;
let stdout: MockInstance<typeof process.stdout.write>;

const run = (...args: string[]) =>
  runStandalone(
    ['app', 'standalone', ...args, '--workdir', dir, '--json'],
    0,
    new AbortController().signal,
  );
const written = async () =>
  parseAppConfig(await readFile(path.join(dir, 'out/hatch-app.json'), 'utf8'));

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'hatch-standalone-'));
  get.mockResolvedValue({ id: 'app1', slug: 'todo', name: 'Todo' });
  request = vi.fn<typeof fetch>(async () => new Response(png(256)));
  vi.stubGlobal('fetch', request);
  vi.stubEnv('HATCH_CLI_URL', 'https://hatch.example.com');
  vi.stubEnv('HATCH_CLI_API_KEY', 'key');
  vi.stubEnv('HATCH_CLI_TOKEN', undefined);
  vi.stubEnv('HATCH_CLI_RUN_ENDPOINT', undefined);
  stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe('hatch app standalone arguments', () => {
  it.each([
    [['todo', '--out', 'a'], '--ios-bundle-id'],
    [['todo', ...ID], '--out'],
    [[...ID, '--out', 'a'], 'App ID or slug'],
    [['todo', 'other', ...ID, '--out', 'a'], 'App ID or slug'],
    [['todo', '--ios-bundle-id', 'todo', '--out', 'a'], '--ios-bundle-id'],
    [
      ['todo', '--ios-bundle-id', 'app.hatch.todo', '--out', 'a'],
      '--ios-bundle-id',
    ],
    [['todo', ...ID, '--out', 'a', '--name', ' x'], '--name'],
    [['todo', ...ID, '--out', 'a', '--icon', ''], '--icon'],
    [['todo', ...ID, '--out', 'a', '--origin', 'http://10.0.0.1'], '--origin'],
    [['todo', ...ID, '--out', 'a', '--origin', 'https://a.b/c'], '--origin'],
  ])('rejects %j and names the flag', (args, flag) => {
    expect(() =>
      parseStandaloneCommand(['app', 'standalone', ...args], 0),
    ).toThrow(
      expect.objectContaining({
        code: 'invalid_arguments',
        message: expect.stringContaining(flag),
      }),
    );
  });
});

describe('hatch app standalone', () => {
  it('writes a folder the build takes, with the App’s own icon', async () => {
    await run('todo', ...ID, '--out', 'out');
    expect(await written()).toEqual({
      version: 1,
      app: {
        origin: 'https://hatch.example.com',
        id: 'app1',
        slug: 'todo',
        name: 'Todo',
      },
      name: 'Todo',
      icon: 'icon.png',
      ios: { bundleId: 'com.example.todo' },
    });
    expect(await readFile(path.join(dir, 'out/icon.png'))).toEqual(png(256));
    expect(String(request.mock.calls[0][0])).toBe(
      'https://hatch.example.com/api/app/app1/icon?size=256',
    );
    const printed = JSON.parse(String(stdout.mock.calls[0][0]));
    // The icon is smaller than iOS shows it.
    expect(printed.iconSize).toBe(256);
    expect(printed.warnings).toHaveLength(1);
  });

  it('takes the name, the icon and the address it is given', async () => {
    await writeFile(path.join(dir, 'big.png'), png(1024));
    await run(
      'todo',
      ...ID,
      '--out',
      'out',
      '--name',
      'My list',
      '--icon',
      'big.png',
      '--origin',
      'https://Phone.example.com/',
    );
    expect(await written()).toMatchObject({
      app: { origin: 'https://phone.example.com', name: 'Todo' },
      name: 'My list',
    });
    expect(request).not.toHaveBeenCalled();
    expect(JSON.parse(String(stdout.mock.calls[0][0])).warnings).toEqual([]);
  });

  it('keeps existing files unless --force replaces them', async () => {
    await run('todo', ...ID, '--out', 'out');
    get.mockResolvedValue({ id: 'app2', slug: 'notes', name: 'Notes' });
    await expect(run('notes', ...ID, '--out', 'out')).rejects.toMatchObject({
      code: 'output_exists',
    });
    expect((await written()).app.id).toBe('app1');
    await run('notes', ...ID, '--out', 'out', '--force');
    expect((await written()).app.id).toBe('app2');
  });

  it('writes nothing without a usable icon', async () => {
    request.mockResolvedValue(new Response('Not found', { status: 404 }));
    await expect(run('todo', ...ID, '--out', 'out')).rejects.toThrow('--icon');
    await writeFile(path.join(dir, 'wide.png'), png(1024, 512));
    await expect(
      run('todo', ...ID, '--out', 'out', '--icon', 'wide.png'),
    ).rejects.toThrow('--icon');
    request.mockResolvedValue(new Response('no', { status: 502 }));
    await expect(run('todo', ...ID, '--out', 'out')).rejects.toMatchObject({
      code: 'download_failed',
    });
    expect(await readdir(dir)).toEqual(['wide.png']);
  });

  it('asks for the address in a Run that uses an internal one', async () => {
    vi.stubEnv('HATCH_CLI_URL', 'http://platform:3000');
    vi.stubEnv('HATCH_CLI_RUN_ENDPOINT', 'http://127.0.0.1:1/credential');
    await expect(run('todo', ...ID, '--out', 'out')).rejects.toThrow(
      '--origin',
    );
    await run(
      'todo',
      ...ID,
      '--out',
      'out',
      '--origin',
      'https://hatch.example.com',
    );
    expect((await written()).app.origin).toBe('https://hatch.example.com');
  });
});
