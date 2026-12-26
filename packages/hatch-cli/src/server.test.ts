import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { parseServerCommand } from './server';

const rejected = (...args: string[]) => {
  try {
    parseServerCommand(args, 0);
  } catch (error) {
    return error as { code?: string; message?: string };
  }
  return { code: 'accepted' };
};

it('maps server info with the global flags', () => {
  expect(
    parseServerCommand(['server', 'info', '--json', '--profile', 'w'], 0),
  ).toMatchObject({
    command: { kind: 'info' },
    flags: { json: true, profile: 'w' },
  });
});

it('maps server platform-ui to a description or a download', () => {
  expect(
    parseServerCommand(['server', 'platform-ui', '--json'], 0),
  ).toMatchObject({
    command: { kind: 'platform-ui', out: undefined, force: false },
    flags: { json: true },
  });
  expect(
    parseServerCommand(
      ['server', 'platform-ui', '--out', 'ui.nshpkg', '--force', '--json'],
      0,
    ).command,
  ).toEqual({ kind: 'platform-ui', out: 'ui.nshpkg', force: true });
  expect(
    parseServerCommand(['server', 'platform-ui', '--out', '-'], 0).command,
  ).toEqual({ kind: 'platform-ui', out: '-', force: false });
});

it('rejects unusable input before any request', () => {
  for (const args of [
    ['server'],
    ['server', 'status'],
    ['server', 'info', 'extra'],
    ['server', 'agent-runner', 'runner-1'],
    ['server', 'info', '--commit', 'abc'],
    ['server', 'platform-ui', 'extra'],
    ['server', 'platform-ui', '--force'],
    ['server', 'platform-ui', '--out', ''],
    ['server', 'platform-ui', '--out', '-', '--json'],
    ['server', 'platform-ui', '--out', '-', '--force'],
    ['server', 'platform-ui', '--description-only'],
  ])
    expect(rejected(...args)).toMatchObject({ code: 'invalid_arguments' });
  // A bad global flag fails before a Run credential refresh, too.
  expect(rejected('server', 'platform-ui', '--timeout', '0')).toMatchObject({
    code: 'invalid_timeout',
  });
});

it.each([
  ['server', 'platform-ui', '--force'],
  ['app', 'shortcut', 'enable'],
])(
  'rejects bad input inside an Agent Run before it renews the Run credential: %s %s',
  async (...args) => {
    // The Runner's renewal endpoint is unreachable: input checked first fails
    // as itself (exit 2), not as unavailable Run credentials (exit 3).
    const result = await new Promise<{ code: number; stdout: string }>(
      (resolve) => {
        execFile(
          process.execPath,
          [
            '--import',
            'tsx',
            'packages/hatch-cli/src/main.ts',
            '--json',
            ...args,
          ],
          {
            cwd: fileURLToPath(new URL('../../../', import.meta.url)),
            env: {
              ...process.env,
              HATCH_CLI_URL: 'http://127.0.0.1:9',
              HATCH_CLI_TOKEN: 'run-token',
              HATCH_CLI_API_KEY: undefined,
              HATCH_CLI_RUN_ENDPOINT: 'http://127.0.0.1:9/credential',
              HATCH_CLI_RUN_SECRET: 'a'.repeat(64),
            },
            timeout: 15_000,
          },
          (error, stdout) =>
            resolve({
              code: typeof error?.code === 'number' ? error.code : 0,
              stdout,
            }),
        );
      },
    );
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      error: { code: 'invalid_arguments' },
    });
  },
  20_000,
);
