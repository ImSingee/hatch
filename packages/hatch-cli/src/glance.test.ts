import { describe, expect, it } from 'vitest';
import { CliError } from './error';
import { parseGlanceCommand } from './glance';

const parse = (...args: string[]) =>
  parseGlanceCommand(['app', 'glance', ...args], 0);
const ACTIVITY = '01jdeliveryact0000000000cd';

describe('hatch app glance arguments', () => {
  it('maps each action to its request fields', () => {
    expect(parse('widgets', 'tracker', '--json')).toMatchObject({
      action: 'widgets',
      id: 'tracker',
      json: true,
    });
    expect(
      parse('widgets', 'tracker', '--limit', '10', '--cursor', 'water'),
    ).toMatchObject({ limit: 10, cursor: 'water' });
    // Active activities unless --state says otherwise; all sends no state.
    expect(parse('activities', 'tracker')).toMatchObject({
      action: 'activities',
      state: 'active',
      limit: undefined,
      cursor: undefined,
    });
    expect(
      parse(
        'activities',
        'tracker',
        '--state',
        'all',
        '--limit',
        '20',
        '--cursor',
        ACTIVITY,
      ),
    ).toMatchObject({ state: undefined, limit: 20, cursor: ACTIVITY });
    expect(parse('activities', 'tracker', '--state', 'ended').state).toBe(
      'ended',
    );
    expect(parse('menu-bar', 'tracker', '--json')).toMatchObject({
      action: 'menu-bar',
      id: 'tracker',
      json: true,
    });
    expect(parse('end', 'tracker', ACTIVITY)).toMatchObject({
      action: 'end',
      id: 'tracker',
      activityId: ACTIVITY,
    });
  });

  it('rejects unknown, malformed and misplaced input locally', () => {
    const cases: [RegExp, string[]][] = [
      [/Use hatch app glance/, ['push', 'tracker']],
      [/exactly one App/, ['widgets']],
      [/exactly one App/, ['activities', 'tracker', 'extra']],
      [/one Live Activity id/, ['end', 'tracker']],
      [/not a Live Activity id/, ['end', 'tracker', 'order-1042']],
      [/--state must be/, ['activities', 'tracker', '--state', 'open']],
      [/--limit must be/, ['activities', 'tracker', '--limit', '0']],
      [/--limit must be/, ['activities', 'tracker', '--limit', '101']],
      [/--cursor must be/, ['activities', 'tracker', '--cursor', 'next']],
      [/--cursor must be/, ['widgets', 'tracker', '--cursor', ACTIVITY]],
      [/--limit must be/, ['widgets', 'tracker', '--limit', '101']],
      [
        /--state applies only to app glance activities/,
        ['widgets', 'tracker', '--state', 'all'],
      ],
      [
        /--state applies only to app glance activities/,
        ['end', 'tracker', ACTIVITY, '--state', 'all'],
      ],
      [
        /--limit and --cursor apply only/,
        ['end', 'tracker', ACTIVITY, '--limit', '5'],
      ],
      [/exactly one App/, ['menu-bar']],
      [/--limit and --cursor apply only/, ['menu-bar', 'tracker', '--limit=5']],
    ];
    for (const [message, args] of cases) {
      let error: unknown;
      try {
        parse(...args);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(CliError);
      expect({
        args: args.join(' '),
        code: (error as CliError).code,
        message: (error as CliError).message,
      }).toMatchObject({
        args: args.join(' '),
        code: 'invalid_arguments',
        message: expect.stringMatching(message),
      });
    }
  });
});
