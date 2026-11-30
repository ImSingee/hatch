import { describe, expect, it } from 'vitest';
import { parseNativePackageCommand, trustFiles } from './native-package';

const parse = (...args: string[]) =>
  parseNativePackageCommand(['app', ...args], 0).command;

describe('hatch app package and runtime-trust arguments', () => {
  it('maps package to the App, the output and --force', () => {
    expect(parse('package', 'notes', '--out', 'notes.nshpkg')).toEqual({
      kind: 'package',
      app: 'notes',
      out: 'notes.nshpkg',
      force: false,
    });
    expect(
      parse('package', 'notes', '--out', 'notes.nshpkg', '--force', '--json'),
    ).toEqual({
      kind: 'package',
      app: 'notes',
      out: 'notes.nshpkg',
      force: true,
    });
    expect(parse('package', 'notes', '--out', '-')).toEqual({
      kind: 'package',
      app: 'notes',
      out: '-',
      force: false,
    });
  });

  it('maps runtime-trust with and without --out-dir', () => {
    expect(parse('runtime-trust')).toEqual({
      kind: 'runtime-trust',
      outDir: undefined,
    });
    expect(parse('runtime-trust', '--out-dir', 'trust', '--json')).toEqual({
      kind: 'runtime-trust',
      outDir: 'trust',
    });
  });

  it.each([
    [['package', 'notes']],
    [['package', '--out', 'a.nshpkg']],
    [['package', 'notes', 'other', '--out', 'a.nshpkg']],
    [['package', 'notes', '--out', '']],
    [['package', 'notes', '--out', '-', '--json']],
    [['package', 'notes', '--out', '-', '--force']],
    [['package', 'notes', '--out', 'a.nshpkg', '--out-dir', 'x']],
    [['runtime-trust', 'notes']],
    [['runtime-trust', '--out-dir', '']],
    [['runtime-trust', '--out', 'x']],
    [['package', 'notes', '--out', 'a.nshpkg', '--workdir', '']],
  ])('rejects %j before any request', (args) => {
    expect(() => parse(...args)).toThrow(
      expect.objectContaining({ code: 'invalid_arguments' }),
    );
  });

  it.each([['0'], ['3601'], ['soon']])(
    'rejects --timeout %s before refreshing a Run credential',
    (timeout) => {
      expect(() =>
        parse('package', 'notes', '--out', 'a.nshpkg', '--timeout', timeout),
      ).toThrow(expect.objectContaining({ code: 'invalid_timeout' }));
      expect(() => parse('runtime-trust', '--timeout', timeout)).toThrow(
        expect.objectContaining({ code: 'invalid_timeout' }),
      );
    },
  );

  it('names the trust files nsh verify reads', () => {
    expect(
      trustFiles({
        initialized: true,
        appIdPattern: 'dev.hatch.app.*',
        roots: [{ keyId: 'aaaaaaaaaaaaaaaa', publicKey: 'cm9vdA==' }],
        releaseKeys: [
          {
            keyId: 'bbbbbbbbbbbbbbbb',
            publicKey: 'cmVsZWFzZQ==',
            certificate: '{"body":"e30=","signer":"a","signature":"b"}',
            apps: ['dev.hatch.app.*'],
            notBefore: '2026-11-27T00:00:00.000Z',
            notAfter: '2036-11-25T00:00:00.000Z',
            active: true,
            revoked: false,
          },
        ],
        revocations: {
          sequence: 1,
          issuedAt: '2026-11-27T00:00:00.000Z',
          keyIds: [],
          packageSha256s: [],
          signed: '{"body":"e30=","signer":"a","signature":"c"}',
        },
      }),
    ).toEqual({
      'root-aaaaaaaaaaaaaaaa.pub': 'cm9vdA==\n',
      'release-bbbbbbbbbbbbbbbb.cert':
        '{"body":"e30=","signer":"a","signature":"b"}\n',
      'revocations.json': '{"body":"e30=","signer":"a","signature":"c"}\n',
    });
  });
});

describe('hatch app release-key arguments', () => {
  it('maps rotate, with --revoke-previous only when confirmed', () => {
    expect(parse('release-key', 'rotate')).toEqual({
      kind: 'release-key-rotate',
      revokePrevious: false,
      expectActive: undefined,
    });
    expect(
      parse(
        'release-key',
        'rotate',
        '--revoke-previous',
        '--yes',
        '--expect-active',
        '0123456789abcdef',
        '--json',
      ),
    ).toEqual({
      kind: 'release-key-rotate',
      revokePrevious: true,
      expectActive: '0123456789abcdef',
    });
  });

  it('maps revoke to the key id once confirmed', () => {
    expect(
      parse('release-key', 'revoke', '0123456789abcdef', '--yes', '--json'),
    ).toEqual({ kind: 'release-key-revoke', keyId: '0123456789abcdef' });
  });

  it.each([
    [['release-key']],
    [['release-key', 'list']],
    [['release-key', 'rotate', '--revoke-previous']],
    [['release-key', 'rotate', '--yes']],
    [['release-key', 'rotate', '0123456789abcdef']],
    [['release-key', 'rotate', '--key', '0123456789abcdef']],
    [['release-key', 'rotate', '--expect-active', 'ABCDEF0123456789']],
    [['release-key', 'rotate', '--expect-active', '']],
    [['release-key', 'revoke', '0123456789abcdef']],
    [['release-key', 'revoke', '--yes']],
    [['release-key', 'revoke', '0123456789ABCDEF', '--yes']],
    [['release-key', 'revoke', '0123456789abcde', '--yes']],
    [['release-key', 'revoke', 'a', 'b', '--yes']],
  ])('rejects %j before any request', (args) => {
    expect(() => parse(...args)).toThrow(
      expect.objectContaining({ code: 'invalid_arguments' }),
    );
  });

  it('rejects a bad --timeout before refreshing a Run credential', () => {
    expect(() => parse('release-key', 'rotate', '--timeout', '0')).toThrow(
      expect.objectContaining({ code: 'invalid_timeout' }),
    );
    expect(() =>
      parse(
        'release-key',
        'revoke',
        '0123456789abcdef',
        '--yes',
        '--timeout',
        'x',
      ),
    ).toThrow(expect.objectContaining({ code: 'invalid_timeout' }));
  });
});
