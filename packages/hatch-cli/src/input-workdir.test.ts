/** A relative input file is read from `--workdir`, whatever command names it. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  parseNotificationCardCommand,
  parseNotificationCommand,
} from './notifications';
import { parseTaskCommand, runTask } from './task';
import { runTheme } from './theme';

const signal = new AbortController().signal;
let workdir: string;

beforeEach(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'hatch-workdir-'));
  vi.stubEnv('HATCH_CLI_URL', 'https://hatch.example.test');
  vi.stubEnv('HATCH_CLI_API_KEY', 'unused');
  vi.stubGlobal('fetch', () => {
    throw new Error('The file must be read and checked before any request.');
  });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(workdir, { recursive: true });
});

const notification = async (...args: string[]) =>
  parseNotificationCommand(['notification', ...args], 0).call.prepare!(signal);
const SEND = ['send', '--channel', 'c1', '--kind', 'deploy'];

/** Each case names `input.txt`; `seen` can only come from its contents. */
const CASES: [
  command: string,
  contents: string,
  seen: string,
  run: (...file: string[]) => Promise<unknown>,
][] = [
  [
    'theme check --file',
    '[]',
    'Input must be a JSON object.',
    (...file) => runTheme(['theme', 'check', '--file', ...file], 0, signal),
  ],
  [
    'app task run --file',
    '[]',
    'Input must be a JSON object.',
    (...file) =>
      runTask(
        ['app', 'task', 'run', 'notes', 'digest', '--file', ...file],
        0,
        signal,
      ),
  ],
  [
    'notification send --markdown-file',
    '# Deployed v12',
    'Deployed v12',
    (...file) =>
      notification(...SEND, '--summary', 's', '--markdown-file', ...file),
  ],
  [
    'notification send --card-file',
    '<Card><Title>Deployed v12</Title></Card>',
    'Deployed v12',
    (...file) =>
      notification(...SEND, '--summary', 's', '--card-file', ...file),
  ],
  [
    'notification send --reply-file',
    'not json',
    '--reply-file must be valid JSON.',
    (...file) => notification(...SEND, '--title', 't', '--reply-file', ...file),
  ],
  [
    'notification respond --answers-file',
    '{"choice":"ship-it"}',
    'ship-it',
    (...file) =>
      notification('respond', 'n1', '--round', '1', '--answers-file', ...file),
  ],
  [
    'notification apns-credential replace --key-file',
    'not a key',
    '--key-file is not a .p8 key file',
    (...file) =>
      notification(
        'apns-credential',
        'replace',
        'k1',
        '--key-id',
        'TODOKEY001',
        '--key-file',
        ...file,
      ),
  ],
  [
    'notification card check --file',
    '<Card><Title>Deployed v12</Title></Card>',
    'Deployed v12',
    async (...file) =>
      parseNotificationCardCommand(
        ['notification', 'card', 'check', '--file', ...file],
        0,
      ).run(signal),
  ],
];

it.each(CASES)(
  '%s reads a relative path from --workdir',
  async (_command, contents, seen, run) => {
    await writeFile(join(workdir, 'input.txt'), contents);
    const outcome = await run('input.txt', '--workdir', workdir).then(
      (value) => JSON.stringify(value),
      (error: Error) => error.message,
    );
    expect(outcome).toContain(seen);
  },
);

it('refuses an empty --workdir instead of reading from the current directory', () => {
  const args = ['input.txt', '--workdir', ''];
  for (const parse of [
    () =>
      parseTaskCommand(
        ['app', 'task', 'run', 'notes', 'digest', '--file', ...args],
        0,
      ),
    () =>
      parseNotificationCommand(
        ['notification', ...SEND, '--title', 't', '--reply-file', ...args],
        0,
      ),
    () =>
      parseNotificationCardCommand(
        ['notification', 'card', 'check', '--file', ...args],
        0,
      ),
  ])
    expect(parse).toThrow(/must not be empty/);
});
