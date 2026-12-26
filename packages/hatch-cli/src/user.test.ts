import { expect, it } from 'vitest';
import { parseUserCommand } from './user';

const command = (...args: string[]) =>
  parseUserCommand(['user', ...args], 0).command;

it('maps the user commands', () => {
  expect(command('list', '--limit', '5', '--cursor', '5')).toEqual({
    kind: 'list',
    page: { limit: 5, cursor: '5' },
  });
  expect(command('delete', 'u2', '--yes')).toEqual({
    kind: 'delete',
    id: 'u2',
  });
  expect(command('signup', 'get')).toEqual({ kind: 'signup-get' });
  expect(command('signup', 'set', '--open')).toEqual({
    kind: 'signup-set',
    allowSignup: true,
  });
  expect(command('signup', 'set', '--closed')).toEqual({
    kind: 'signup-set',
    allowSignup: false,
  });
});

it.each([
  [],
  ['list', 'extra'],
  ['list', '--limit', '0'],
  ['delete', '--yes'],
  ['delete', 'u2'],
  ['delete', 'u2', 'u3', '--yes'],
  ['signup'],
  ['signup', 'set'],
  ['signup', 'set', '--open', '--closed'],
  ['signup', 'set', 'open'],
  ['signup', 'get', '--open'],
])('refuses unusable input before any request: %j', (...args) => {
  expect(() => command(...args)).toThrow(
    expect.objectContaining({ code: 'invalid_arguments' }),
  );
});
