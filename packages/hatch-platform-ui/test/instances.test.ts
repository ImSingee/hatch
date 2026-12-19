/**
 * Instance addresses as the picker reads what the user typed: the same
 * origin `instanceOrigin` writes, so the host saves each instance once,
 * and the reason an address is refused. And how long the sign-in page
 * waits, whatever `expiresAt` the host sends.
 */
import { describe, expect, it } from 'vitest';
import { expiryDelay, typedAddress } from '../app/core/instances';

const originOf = (typed: string) => {
  const read = typedAddress(typed);
  return read.kind === 'origin' ? read.origin : read.kind;
};

describe('typed instance addresses', () => {
  it('reads an address with or without https://', () => {
    for (const [typed, origin] of [
      ['hatch.example.com', 'https://hatch.example.com'],
      ['  Hatch.Example.com/ ', 'https://hatch.example.com'],
      ['hatch.example.com:8443', 'https://hatch.example.com:8443'],
      ['https://hatch.example.com:443', 'https://hatch.example.com'],
      ['http://localhost:3000', 'http://localhost:3000'],
      ['HTTP://127.1:3000', 'http://127.0.0.1:3000'],
    ])
      expect(originOf(typed)).toBe(origin);
  });

  it('says plain http:// is for this device only', () => {
    for (const typed of [
      'http://hatch.example.com',
      'http://192.168.1.20:3000',
      'HTTP://hatch.lan',
    ])
      expect(typedAddress(typed)).toEqual({ kind: 'insecure' });
  });

  it('refuses what is not an instance origin', () => {
    for (const typed of [
      '',
      '   ',
      'localhost:3000/app',
      'http://192.168.1.20:3000/app',
      'https://hatch.example.com/app',
      'https://hatch.example.com?x=1',
      'https://me@hatch.example.com',
      'ftp://hatch.example.com',
      'hatch example.com',
    ])
      expect(typedAddress(typed)).toEqual({ kind: 'invalid' });
  });

  it('marks a loopback address typed without a scheme', () => {
    expect(typedAddress('localhost:3000')).toEqual({
      kind: 'origin',
      origin: 'https://localhost:3000',
      schemeAssumed: true,
      loopback: true,
    });
    expect(typedAddress('http://localhost:3000')).toMatchObject({
      schemeAssumed: false,
      loopback: true,
    });
    expect(typedAddress('hatch.example.com')).toMatchObject({
      schemeAssumed: true,
      loopback: false,
    });
  });
});

describe('how long a sign-in page waits', () => {
  const now = Date.UTC(2026, 11, 19);

  it('waits until expiresAt and 15 seconds more', () => {
    expect(expiryDelay(now + 10 * 60_000, now)).toBe(10 * 60_000 + 15_000);
    expect(expiryDelay(now - 1, now)).toBe(15_000);
  });

  it('waits at most 30 minutes, whatever the host says', () => {
    // Far ahead: setTimeout would overflow and fire at once.
    expect(expiryDelay(Number.MAX_SAFE_INTEGER, now)).toBe(
      30 * 60_000 + 15_000,
    );
  });
});
