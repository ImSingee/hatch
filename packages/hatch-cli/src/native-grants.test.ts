import { describe, expect, it } from 'vitest';
import { CliError } from './error';
import type { AppNativeGrantsView } from './client';
import { nativeGrantsText, parseNativeGrantsCommand } from './native-grants';

const parse = (...args: string[]) =>
  parseNativeGrantsCommand(['app', 'native', ...args], 0);

describe('hatch app native arguments', () => {
  it('maps each action to its request fields', () => {
    expect(parse('list', 'tracker', '--json')).toMatchObject({
      action: 'list',
      id: 'tracker',
      capability: undefined,
      params: undefined,
      json: true,
    });
    expect(parse('revoke', 'tracker', 'health')).toMatchObject({
      action: 'revoke',
      capability: 'health',
      params: undefined,
    });
  });

  it('distinguishes every declared param, exact params and none', () => {
    expect(parse('grant', 'tracker', 'health').params).toBeUndefined();
    expect(
      parse('grant', 'tracker', 'health', '--param', 'read=steps, sleep')
        .params,
    ).toEqual({ read: ['steps', 'sleep'] });
    expect(parse('grant', 'tracker', 'media', '--no-params').params).toEqual(
      {},
    );
  });

  it('rejects unknown, contradictory and misplaced input locally', () => {
    const cases: [RegExp, string[]][] = [
      [/Use hatch app native/, ['allow', 'tracker']],
      [/exactly one App/, ['list']],
      [/exactly one App/, ['list', 'tracker', 'health']],
      [/one capability/, ['grant', 'tracker']],
      [/not a native capability/, ['grant', 'tracker', 'camera']],
      [/not a native capability/, ['revoke', 'tracker', 'supports']],
      [
        /either --param or --no-params/,
        [
          'grant',
          'tracker',
          'media',
          '--param',
          'capture=camera',
          '--no-params',
        ],
      ],
      [
        /apply only to app native grant/,
        ['revoke', 'tracker', 'media', '--no-params'],
      ],
      [
        /--no-params: health needs at least one/,
        ['grant', 'tracker', 'health', '--no-params'],
      ],
      [/<name>=<value>/, ['grant', 'tracker', 'health', '--param', 'steps']],
      [
        /given twice/,
        [
          'grant',
          'tracker',
          'health',
          '--param',
          'read=steps',
          '--param',
          'read=sleep',
        ],
      ],
      [
        /has no value "blood-type"/,
        ['grant', 'tracker', 'health', '--param', 'read=blood-type'],
      ],
      [
        /has no param "format"/,
        ['grant', 'tracker', 'health', '--param', 'format=raw'],
      ],
      [/takes no params/, ['grant', 'tracker', 'widget', '--param', 'a=b']],
      [/empty value/, ['grant', 'tracker', 'health', '--param', 'read=a,']],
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

  it('prints the params a grant names even when none are in effect', () => {
    const grant = {
      params: { read: ['steps'] },
      effectiveParams: {},
      grantedAt: '2026-12-01T00:00:00.000Z',
      grantedBy: 'agent',
      grantedByName: null,
    };
    const text = nativeGrantsText({
      appId: 'app-1',
      catalogVersion: 1,
      native: true,
      capabilities: [
        {
          capability: 'health',
          state: 'undeclared',
          declared: false,
          declaredParams: {},
          sensitive: true,
          grant,
        },
      ],
    } as AppNativeGrantsView);
    expect(text).toContain('health  undeclared');
    expect(text).toContain('read=steps');
  });
});
