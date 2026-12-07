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
