/**
 * Instance addresses as the picker reads what the user typed: the same
 * origin `instanceOrigin` writes, so the host saves each instance once.
 */
import { describe, expect, it } from 'vitest';
import { instanceLabel, typedOrigin } from '../app/core/instances';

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
      expect(typedOrigin(typed)).toBe(origin);
  });

  it('refuses what is not an instance origin', () => {
    for (const typed of [
      '',
      '   ',
      'http://hatch.example.com',
      'localhost:3000/app',
      'https://hatch.example.com/app',
      'https://hatch.example.com?x=1',
      'https://me@hatch.example.com',
      'ftp://hatch.example.com',
      'hatch example.com',
    ])
      expect(typedOrigin(typed)).toBeNull();
  });

  it('names an instance without https://', () => {
    expect(instanceLabel('https://hatch.example.com')).toBe(
      'hatch.example.com',
    );
    expect(instanceLabel('http://localhost:3000')).toBe(
      'http://localhost:3000',
    );
  });
});
