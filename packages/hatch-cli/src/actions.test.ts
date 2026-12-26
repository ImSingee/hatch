import { describe, expect, it } from 'vitest';
import { actionsText, parseActionsCommand } from './actions';
import { CliError } from './error';

const parse = (...args: string[]) =>
  parseActionsCommand(['app', 'actions', ...args], 0);

describe('hatch app actions', () => {
  it('reads one App or a page of them', () => {
    expect(parse('garden', '--json')).toMatchObject({
      id: 'garden',
      json: true,
      limit: undefined,
    });
    expect(parse('--limit', '20', '--cursor', 'garden')).toMatchObject({
      id: undefined,
      json: false,
      limit: 20,
      cursor: 'garden',
    });
  });

  it.each([
    [/at most one App/, ['garden', 'plants']],
    [/at most one App/, ['']],
    [/apply only to app actions without an App/, ['garden', '--limit', '5']],
    [/--limit must be/, ['--limit', '101']],
    [/--cursor must be/, ['--cursor', '../x']],
    [/--timeout/, ['--timeout', '0']],
    [/--run is not a flag/, ['--run']],
  ])('rejects locally: %s', (message, args) => {
    let error: unknown;
    try {
      parse(...args);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).message).toMatch(message);
  });

  it('prints names a follow-up needs, and says why an App has none', () => {
    const app = {
      appId: '01j',
      slug: 'garden',
      name: 'Garden',
      iconPath: null,
      actions: [
        {
          name: 'log-water',
          title: 'Log water',
          icon: null,
          inputs: [
            {
              name: 'drink',
              type: 'choice',
              title: 'Drink',
              ask: null,
              options: ['Tea'],
              default: null,
            },
          ],
        },
      ],
    };
    const text = actionsText(undefined, { apps: [app], nextCursor: '01j' });
    for (const part of ['01j', 'garden', 'log-water', 'drink', '--cursor 01j'])
      expect(text).toContain(part);
    expect(actionsText('garden', { apps: [], nextCursor: null })).toContain(
      'hatch app native list garden',
    );
  });
});
