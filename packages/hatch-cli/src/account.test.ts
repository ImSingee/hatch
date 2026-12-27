/** `hatch account` and `hatch homepage` validate input before any request. */
import { describe, expect, it } from 'vitest';
import { parseAccountCommand, passwordInput } from './account';
import { parseHomepageCommand } from './homepage';

const account = (...args: string[]) =>
  parseAccountCommand(['account', ...args], 0).command;
const homepage = (...args: string[]) =>
  parseHomepageCommand(['homepage', ...args], 0).command;

describe('hatch account', () => {
  it('maps name, avatar and session commands', () => {
    expect(account('name', 'get')).toEqual({ kind: 'name-get' });
    expect(account('name', 'set', 'Ada Lovelace')).toEqual({
      kind: 'name-set',
      name: 'Ada Lovelace',
    });
    expect(account('avatar', 'get')).toEqual({ kind: 'avatar-get' });
    expect(account('avatar', 'clear')).toEqual({ kind: 'avatar-clear' });
    expect(account('avatar', 'set', '--file', '-')).toEqual({
      kind: 'avatar-set',
      file: '-',
    });
    expect(account('session', 'list')).toEqual({
      kind: 'session-list',
      page: { limit: 0, cursor: undefined },
    });
    expect(account('session', 'list', '--limit', '5', '--cursor', '5')).toEqual(
      { kind: 'session-list', page: { limit: 5, cursor: '5' } },
    );
    expect(account('session', 'revoke', 's1', '--yes')).toEqual({
      kind: 'session-revoke',
      id: 's1',
    });
  });

  it('maps password, API key and passkey commands', () => {
    expect(account('password', 'set', '--file', '-', '--yes')).toEqual({
      kind: 'password-set',
      file: '-',
    });
    expect(
      account('api-key', 'create', 'CI', '--expires-in-days', '30'),
    ).toEqual({
      kind: 'api-key-create',
      name: 'CI',
      expiresInSeconds: 2_592_000,
    });
    expect(account('api-key', 'create', 'CI', '--never-expires')).toEqual({
      kind: 'api-key-create',
      name: 'CI',
      expiresInSeconds: undefined,
    });
    expect(account('api-key', 'revoke', 'k1', '--yes')).toEqual({
      kind: 'api-key-revoke',
      id: 'k1',
    });
    for (const [noun, kind] of [
      ['api-key', 'api-key-list'],
      ['passkey', 'passkey-list'],
    ])
      expect(account(noun, 'list', '--limit', '5', '--cursor', '5')).toEqual({
        kind,
        page: { limit: 5, cursor: '5' },
      });
    expect(account('passkey', 'rename', 'p1', 'My phone')).toEqual({
      kind: 'passkey-rename',
      id: 'p1',
      name: 'My phone',
    });
    expect(account('passkey', 'delete', 'p1', '--yes')).toEqual({
      kind: 'passkey-delete',
      id: 'p1',
    });
  });

  it.each([
    [{}, /currentPassword/],
    [{ currentPassword: 'old', newPassword: 7 }, /newPassword/],
    [{ currentPassword: 'old', newPassword: 'short-7' }, /8 to 128/],
    [
      { currentPassword: 'old', newPassword: 'long-enough', user: 'u2' },
      /only currentPassword and newPassword/,
    ],
  ])('refuses the password file %j without repeating it', (input, message) => {
    let refused = '';
    try {
      passwordInput(input);
    } catch (error) {
      refused = String(error);
    }
    expect(refused).toMatch(message);
    for (const value of Object.values(input))
      expect(refused).not.toContain(`${value}`);
  });

  it.each([
    [['name', 'set'], /one name/],
    [['name', 'set', '  '], /not blank/],
    [['name', 'set', 'Ada', 'Lovelace'], /quote/],
    [['name', 'get', 'u2'], /no positional/],
    [['avatar'], /account avatar get/],
    [['session', 'delete', 's1'], /account session list/],
    [['avatar', 'set'], /--file/],
    [['avatar', 'set', '--file', ''], /--file/],
    [['avatar', 'get', 'u2'], /no positional/],
    [['avatar', 'clear', '--file', 'a.png'], /--file is not a flag/],
    [['session', 'list', '--limit', '0'], /--limit/],
    [['session', 'list', '--cursor', 'abc'], /--cursor/],
    // Signing someone's browser out needs a word of its own.
    [['session', 'revoke', 's1'], /--yes/],
    [['session', 'revoke', '--yes'], /login session id/],
    [['session', 'revoke', 's1', 's2', '--yes'], /login session id/],
    [['session', 'revoke', 's 1', '--yes'], /without spaces/],
    // A password on the command line would stay in the shell's history.
    [['password', 'set', 'new-password', '--yes'], /no positional/],
    [['password', 'set', '--yes'], /--file/],
    [['password', 'set', '--file', 'p.json'], /--yes/],
    [['api-key', 'create', '--never-expires'], /one name/],
    [['api-key', 'create', 'CI'], /exactly one of/],
    [
      ['api-key', 'create', 'CI', '--never-expires', '--expires-in-days', '7'],
      /exactly one of/,
    ],
    [['api-key', 'create', 'CI', '--expires-in-days', '0'], /1 to 3650/],
    [['api-key', 'create', 'CI', '--expires-in-days', '3651'], /1 to 3650/],
    [['api-key', 'create', 'x'.repeat(101), '--never-expires'], /at most 100/],
    [['api-key', 'revoke', 'k1'], /--yes/],
    [['passkey', 'rename', 'p1'], /id and one name/],
    [['passkey', 'rename', 'p1', ' '], /not blank/],
    [['passkey', 'delete', 'p1'], /--yes/],
  ])('rejects %j', (args, message) => {
    expect(() => account(...args)).toThrow(message);
  });
});

describe('hatch homepage', () => {
  it('maps each kind of target', () => {
    expect(homepage('get')).toEqual({ kind: 'get' });
    expect(homepage('set', '--page', 'agent')).toEqual({
      kind: 'set',
      target: { page: 'agent' },
    });
    expect(homepage('set', '--dashboard', 'd1')).toEqual({
      kind: 'set',
      target: { dashboardId: 'd1' },
    });
    expect(homepage('set', '--app', 'notes', '--entry', '/in')).toEqual({
      kind: 'set',
      target: { appId: 'notes', entryHash: '/in' },
    });
  });

  it.each([
    [[], /homepage get or hatch homepage set/],
    [['get', '--page', 'agent'], /--page is not a flag/],
    [['set'], /exactly one of/],
    [['set', 'agent'], /no positional/],
    [['set', '--page', 'agent', '--app', 'notes'], /exactly one of/],
    [['set', '--page', 'files'], /--page must be one of/],
    [['set', '--dashboard', 'd1', '--entry', '/in'], /supply --app/],
    [['set', '--app', 'notes', '--entry', ''], /--entry must not be empty/],
    [['set', '--app', 'notes', '--entry', 'x'.repeat(513)], /at most 512/],
    [['set', '--app', 'my notes'], /without spaces/],
  ])('rejects %j', (args, message) => {
    expect(() => homepage(...args)).toThrow(message);
  });
});
