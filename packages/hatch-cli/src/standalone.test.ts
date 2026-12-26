import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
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
const grants = vi.hoisted(() =>
  vi.fn<
    () => Promise<{ capabilities: { capability: string; declared: boolean }[] }>
  >(),
);
/** Whether the command has the real client, over the stubbed `fetch`. */
const real = vi.hoisted(() => ({ client: false }));
vi.mock('./client', async (original) => {
  const client = await original<typeof import('./client')>();
  return {
    ...client,
    platformClient: (...args: Parameters<typeof client.platformClient>) =>
      real.client
        ? client.platformClient(...args)
        : { apps: { get, native: { list: grants } } },
  };
});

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
  grants.mockResolvedValue({ capabilities: [] });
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
  real.client = false;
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
    [['todo', '--out', 'a'], '--android-app-id'],
    [['todo', '--ios-bundle-id', 'todo', '--out', 'a'], '--ios-bundle-id'],
    [
      ['todo', ...ID, '--android-app-id', 'com.example.to-do', '--out', 'a'],
      '--android-app-id',
    ],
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
    // One command for each kind of app the folder is for.
    expect(printed.build).toEqual({
      ios: expect.stringContaining('clients/ios/scripts/build.sh prepare'),
    });
  });

  it('says for an iPhone app whether the App uses health data', async () => {
    const health = { capability: 'health', declared: true, grant: null };
    grants.mockResolvedValue({ capabilities: [health] });
    await run('todo', ...ID, '--out', 'out');
    expect((await written()).ios).toEqual({
      bundleId: 'com.example.todo',
      health: true,
    });
    // Granted once, and no longer declared.
    grants.mockResolvedValue({
      capabilities: [{ ...health, declared: false }],
    });
    await run('todo', ...ID, '--out', 'out', '--force');
    expect((await written()).ios).toEqual({ bundleId: 'com.example.todo' });
  });

  it('writes one folder for an iPhone app and an Android app', async () => {
    await run(
      'todo',
      '--ios-bundle-id',
      'com.example.to-do',
      '--android-app-id',
      'com.example.todo',
      '--out',
      'out',
    );
    expect(await written()).toMatchObject({
      ios: { bundleId: 'com.example.to-do' },
      android: { applicationId: 'com.example.todo' },
    });
    // `--force` replaces the whole file: an id left out is gone.
    await run(
      'todo',
      '--android-app-id',
      'com.example.todo',
      '--out',
      'out',
      '--force',
    );
    expect(await written()).not.toHaveProperty('ios');
    const [both, one] = stdout.mock.calls.map(([text]) =>
      JSON.parse(String(text)),
    );
    expect(Object.keys(both.build)).toEqual(['ios', 'android']);
    expect(one.build).toEqual({
      android: expect.stringContaining(
        'clients/android/scripts/build.sh prepare',
      ),
    });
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

  it('tells an instance that takes too long from Ctrl-C', async () => {
    real.client = true;
    request.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          const stopped = init!.signal!;
          const stop = () => reject(stopped.reason as Error);
          if (stopped.aborted) stop();
          else stopped.addEventListener('abort', stop);
        }),
    );
    const outcome = (signal: AbortSignal, seconds: string) =>
      runStandalone(
        ['app', 'standalone', 'todo', ...ID, '--out', 'out'].concat(
          ['--workdir', dir],
          ['--timeout', seconds],
        ),
        0,
        signal,
      );
    await expect(
      outcome(new AbortController().signal, '1'),
    ).rejects.toMatchObject({ code: 'outcome_unknown', exitCode: 7 });
    await expect(outcome(AbortSignal.abort(), '30')).rejects.toMatchObject({
      code: 'cancelled',
      exitCode: 130,
    });
  });

  it('names --out when nothing can be written there', async () => {
    await writeFile(path.join(dir, 'file'), '');
    await mkdir(path.join(dir, 'closed'), { mode: 0o555 });
    // Windows ignores a folder's mode, so there one can write in `closed`.
    const closed =
      process.platform === 'win32' ? [] : ['closed', 'closed/below'];
    for (const out of ['file', 'file/below', ...closed])
      for (const force of [[], ['--force']])
        await expect(
          run('todo', ...ID, '--out', out, ...force),
          `${out} ${force.join()}`,
        ).rejects.toMatchObject({
          code: 'invalid_arguments',
          message: expect.stringContaining('--out'),
        });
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
