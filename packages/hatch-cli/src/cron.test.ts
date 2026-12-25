import { describe, expect, it } from 'vitest';
import { parseCronCommand } from './cron';

const parse = (...args: string[]) =>
  parseCronCommand(['app', 'cron', ...args], 0);

describe('hatch app cron arguments', () => {
  it('maps a run and waits longer than the backend may take', () => {
    expect(parse('run', 'tracker', 'nightly', '--json')).toMatchObject({
      action: 'run',
      id: 'tracker',
      job: 'nightly',
      json: true,
      timeoutMs: 360_000,
    });
  });

  it('maps the history filters', () => {
    expect(
      parse(
        ...'runs tracker --job nightly --limit 5 --cursor 01run'.split(' '),
      ),
    ).toMatchObject({
      action: 'runs',
      id: 'tracker',
      job: 'nightly',
      limit: 5,
      cursor: '01run',
      timeoutMs: 30_000,
    });
  });

  it('rejects unusable arguments locally', () => {
    const cases: [RegExp, string[]][] = [
      [/app cron run or/, ['start', 'a']],
      [/cron job name/, ['run', 'a']],
      [/cron job name/, ['run', 'a', 'nightly', 'extra']],
      [/--limit applies only to app cron runs/, ['run', 'a', 'b', '--limit=1']],
      [/--job/, ['runs', 'a', 'nightly']],
      [/--job/, ['runs', 'a', '--job', '']],
      [/--limit/, ['runs', 'a', '--limit', '0']],
      [/--limit/, ['runs', 'a', '--limit', '201']],
      [/--cursor/, ['runs', 'a', '--cursor', '']],
    ];
    for (const [message, args] of cases)
      expect(() => parse(...args)).toThrow(
        expect.objectContaining({
          code: 'invalid_arguments',
          message: expect.stringMatching(message),
        }),
      );
  });
});
