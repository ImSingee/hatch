import { describe, expect, it } from 'vitest';
import { parseShortcutCommand } from './shortcut';

const parse = (...args: string[]) =>
  parseShortcutCommand(['app', 'shortcut', ...args], 0);
const CANDIDATE = 'a'.repeat(32);

describe('hatch app shortcut arguments', () => {
  it('maps every operation', () => {
    for (const kind of ['get', 'enable', 'rotate', 'disable'])
      expect(parse(kind, 'tracker', '--json')).toMatchObject({
        action: { kind, id: 'tracker' },
        json: true,
        timeoutMs: 60_000,
      });
    expect(parse('icon', 'set', 'tracker', '--file', '-').action).toEqual({
      kind: 'icon-set',
      id: 'tracker',
      file: '-',
    });
    expect(
      parse('icon', 'set', 'tracker', '--candidate', CANDIDATE).action,
    ).toEqual({ kind: 'icon-set', id: 'tracker', candidateId: CANDIDATE });
    expect(
      parseShortcutCommand(
        '--profile local --timeout 5 app shortcut icon clear tracker'.split(
          ' ',
        ),
        4,
      ),
    ).toMatchObject({
      action: { kind: 'icon-clear', id: 'tracker' },
      profile: 'local',
      timeoutMs: 5000,
    });
  });

  it('rejects ambiguous or unusable input before any request', () => {
    for (const args of [
      [],
      ['on', 'tracker'],
      ['icon', 'tracker'],
      ['get'],
      ['get', 'tracker', 'ledger'],
      ['enable', 'tracker', '--file', 'icon.png'],
      ['icon', 'clear', 'tracker', '--candidate', CANDIDATE],
      ['icon', 'set', 'tracker'],
      ['icon', 'set', 'tracker', '--file', ''],
      ['icon', 'set', 'tracker', '--candidate', 'nope'],
      ['icon', 'set', 'tracker', '--file', 'a', '--candidate', CANDIDATE],
    ])
      expect(() => parse(...args)).toThrow(
        expect.objectContaining({ code: 'invalid_arguments', exitCode: 2 }),
      );
    expect(() => parse('get', 'tracker', '--timeout', '0')).toThrow(
      expect.objectContaining({ code: 'invalid_timeout' }),
    );
  });
});
