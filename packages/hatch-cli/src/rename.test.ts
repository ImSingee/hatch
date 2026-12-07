import { describe, expect, it } from 'vitest';
import { CliError } from './error';
import { parseRenameCommand, renameText } from './rename';

const parse = (...args: string[]) =>
  parseRenameCommand(['app', 'rename', ...args], 0);

describe('hatch app rename arguments', () => {
  it('maps the App and --slug to the request', () => {
    expect(parse('tracker', '--slug', 'habit-log', '--json')).toMatchObject({
      id: 'tracker',
      slug: 'habit-log',
      json: true,
      timeoutMs: 30_000,
    });
    // Global options before the command keep their meaning.
    expect(
      parseRenameCommand(
        [
          '--profile',
          'local',
          '--timeout',
          '5',
          'app',
          'rename',
          '01app',
          '--slug=9-lives',
        ],
        4,
      ),
    ).toMatchObject({
      id: '01app',
      slug: '9-lives',
      profile: 'local',
      timeoutMs: 5000,
      json: false,
    });
  });

  it('rejects missing, extra and malformed input locally, naming the flag', () => {
    const cases: [RegExp, string[]][] = [
      [/exactly one App/, ['--slug', 'next']],
      [/exactly one App/, ['tracker', 'ledger', '--slug', 'next']],
      [/--slug is required/, ['tracker']],
      [/--slug needs a value/, ['tracker', '--slug']],
      [/--slug must be lowercase/, ['tracker', '--slug', 'Habits']],
      [/--slug must be lowercase/, ['tracker', '--slug=-habits']],
      [/--slug must be lowercase/, ['tracker', '--slug', 'habit_log']],
      [/--slug must be lowercase/, ['tracker', '--slug', ' habits']],
      [/--slug must be lowercase/, ['tracker', '--slug', '']],
      [/at most 64/, ['tracker', '--slug', 'a'.repeat(65)]],
      [/--name is not a flag/, ['tracker', '--slug', 'next', '--name', 'x']],
    ];
    for (const [message, args] of cases) {
      let thrown: unknown;
      try {
        parse(...args);
      } catch (error) {
        thrown = error;
      }
      expect({ args, thrown }).toMatchObject({
        args,
        thrown: expect.any(CliError),
      });
      expect({ args, ...(thrown as CliError) }).toMatchObject({
        args,
        code: 'invalid_arguments',
        exitCode: 2,
      });
      expect({ args, message: (thrown as CliError).message }).toMatchObject({
        args,
        message: expect.stringMatching(message),
      });
    }
    expect(() => parse('tracker', '--slug', 'next', '--timeout', '0')).toThrow(
      expect.objectContaining({ code: 'invalid_timeout' }),
    );
  });
});

describe('hatch app rename text output', () => {
  it('names the App, both slugs and the new address, or that nothing changed', () => {
    expect(
      renameText({
        id: '01app',
        slug: 'habit-log',
        previousSlug: 'tracker',
        changed: true,
      }),
    ).toMatch(/01app from tracker to habit-log.*\/app\/habit-log/);
    expect(
      renameText({
        id: '01app',
        slug: 'tracker',
        previousSlug: 'tracker',
        changed: false,
      }),
    ).toBe('01app already has slug tracker; nothing changed.');
  });
});
