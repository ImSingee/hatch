import { describe, expect, it } from 'vitest';
import { archiveText, parseArchiveCommand } from './archive';

const parse = (...args: string[]) => parseArchiveCommand(['app', ...args], 0);

describe('hatch app archive, unarchive and delete arguments', () => {
  it('maps the App and waits long enough for a release in progress', () => {
    for (const operation of ['archive', 'unarchive'])
      expect(parse(operation, 'tracker', '--json')).toMatchObject({
        operation,
        id: 'tracker',
        json: true,
        timeoutMs: 300_000,
      });
    // Global options before the command keep their meaning.
    expect(
      parseArchiveCommand(
        '--profile local --timeout 5 app delete 01app --delete-all-data'.split(
          ' ',
        ),
        4,
      ),
    ).toMatchObject({
      operation: 'delete',
      id: '01app',
      profile: 'local',
      timeoutMs: 5000,
    });
  });

  it('deletes only with the flag that says so', () => {
    for (const args of [
      ['delete', 'tracker'],
      ['delete', 'tracker', '--yes'],
      ['delete', 'tracker', '--json'],
    ])
      expect(() => parse(...args)).toThrow(
        expect.objectContaining({
          code: 'invalid_arguments',
          exitCode: 2,
          message: expect.stringMatching(/--delete-all-data.*app archive/s),
        }),
      );
  });

  it('rejects missing, extra and unknown arguments locally', () => {
    const cases: [RegExp, string[]][] = [
      [/exactly one App/, ['archive']],
      [/exactly one App/, ['delete', 'a', 'b', '--delete-all-data']],
      [/exactly one App/, ['delete', '', '--delete-all-data']],
      [/--delete-all-data/, ['archive', 'a', '--delete-all-data']],
      [/--yes/, ['unarchive', 'a', '--yes']],
    ];
    for (const [message, args] of cases)
      expect(() => parse(...args)).toThrow(
        expect.objectContaining({
          code: 'invalid_arguments',
          message: expect.stringMatching(message),
        }),
      );
    expect(() => parse('archive', 'a', '--timeout', '0')).toThrow(
      expect.objectContaining({ code: 'invalid_timeout' }),
    );
  });

  it('says in text when nothing changed', () => {
    const app = { id: '01app', slug: 'tracker' };
    expect(
      archiveText('archive', { ...app, status: 'archived', changed: false }),
    ).toContain('already archived');
    expect(
      archiveText('unarchive', { ...app, status: 'draft', changed: false }),
    ).toMatch(/was not archived.*draft/);
  });
});
