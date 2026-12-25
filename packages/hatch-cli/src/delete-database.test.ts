import { describe, expect, it } from 'vitest';
import {
  isDeleteDatabase,
  parseDeleteDatabaseCommand,
} from './delete-database';

const parse = (...args: string[]) =>
  parseDeleteDatabaseCommand(['app', ...args], 0);
const COMMANDS = [
  { kind: 'sql', path: ['db', 'delete'], flag: '--delete-sql-data' },
  {
    kind: 'data-table',
    path: ['data-table', 'delete-database'],
    flag: '--delete-table-data',
  },
];

describe.each(COMMANDS)('hatch app $path', ({ kind, path, flag }) => {
  it('maps the App and waits long enough for a release in progress', () => {
    expect(isDeleteDatabase(path[0], path[1])).toBe(true);
    expect(parse(...path, 'tracker', flag, '--json')).toMatchObject({
      kind,
      id: 'tracker',
      json: true,
      timeoutMs: 300_000,
    });
  });

  it('deletes only with its own flag', () => {
    const other = COMMANDS.find((command) => command.kind !== kind)!.flag;
    for (const flags of [[], ['--yes'], [other], ['--delete-all-data']])
      expect(() => parse(...path, 'tracker', ...flags)).toThrow(
        expect.objectContaining({ code: 'invalid_arguments', exitCode: 2 }),
      );
    expect(() => parse(...path, 'tracker', '--yes')).toThrow(flag);
    expect(() => parse(...path, flag)).toThrow(/exactly one App/);
  });
});

it('leaves the data commands alone', () => {
  expect(isDeleteDatabase('kv', 'delete')).toBe(false);
  expect(isDeleteDatabase('db', 'query')).toBe(false);
});
