/**
 * The `hatch.host.*` contract: what the UI accepts from a host, and that
 * the grant the UI ships with covers every host call it and `@hatch/ui`
 * make.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  GRANTED_HOST_CALLS,
  HOST_CALLS,
  HostContractError,
  instanceOrigin,
  readHello,
  readSession,
} from '../app/host/contract';
import { platformUiCapabilities } from '../scripts/prepare';

const ROOT = path.resolve(import.meta.dirname, '..');
const LIBRARY = path.resolve(ROOT, '../../sdk-internal/ui/src');

const hello = (contract: unknown, capabilities: unknown = []) => ({
  contract,
  host: { name: 'Hatch', version: '1.0.0', platform: 'macos' },
  capabilities,
});

function sources(directory: string): string[] {
  return fs
    .readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        /\.tsx?$/.test(entry.name) &&
        !entry.name.endsWith('.test.tsx') &&
        !entry.name.endsWith('.gen.ts'),
    )
    .map((entry) => path.join(entry.parentPath, entry.name));
}

/** Every host call name a source passes to `host.call`, `host.post` or a
 * helper named `call` or `post`, written as a literal or as a `HOST_CALLS`
 * entry. */
function calledNames(files: string[]): Set<string> {
  const names = new Set<string>();
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(
      /\b(?:call|post)\(\s*(?:'(hatch\.[^']+)'|HOST_CALLS\.(\w+))/g,
    ))
      names.add(
        match[1] ?? HOST_CALLS[match[2] as keyof typeof HOST_CALLS] ?? '?',
      );
  }
  return names;
}

describe('host contract', () => {
  it('starts only with a host that serves this major', () => {
    expect(readHello(hello({ min: 1, max: 1 }))).toMatchObject({
      contract: { min: 1, max: 1 },
    });
    expect(readHello(hello({ min: 1, max: 3 })).contract.max).toBe(3);
    for (const range of [
      { min: 2, max: 2 },
      { min: 0, max: 0 },
    ]) {
      expect(() => readHello(hello(range))).toThrow(
        expect.objectContaining({
          name: 'HostContractError',
          code: range.min === 0 ? 'invalid_answer' : 'incompatible',
        }),
      );
    }
    for (const value of [
      null,
      hello({ min: 2, max: 1 }),
      hello({ min: 1.5, max: 2 }),
      hello({ min: 1, max: 1 }, 'url.open'),
      { ...hello({ min: 1, max: 1 }), host: { name: '', version: '1' } },
    ])
      expect(() => readHello(value)).toThrow(HostContractError);
  });

  it('keeps only the capabilities this version knows', () => {
    expect(
      readHello(
        hello({ min: 1, max: 1 }, ['camera.capture', 'push.register', 7]),
      ).capabilities,
    ).toEqual(['camera.capture']);
  });

  it('accepts an HTTPS instance origin without a path, and a signed-out host', () => {
    expect(instanceOrigin('https://Hatch.Example.test')).toBe(
      'https://hatch.example.test',
    );
    expect(instanceOrigin('http://localhost:3000/')).toBe(
      'http://localhost:3000',
    );
    expect(instanceOrigin('http://[::1]:3000')).toBe('http://[::1]:3000');
    // Written as fetch writes a response's URL.
    expect(instanceOrigin('https://hatch.example.test:443')).toBe(
      'https://hatch.example.test',
    );
    expect(instanceOrigin('http://localhost:80')).toBe('http://localhost');
    expect(instanceOrigin('http://localhost:03000')).toBe(
      'http://localhost:3000',
    );
    for (const bad of [
      // The session token would cross the network in the clear.
      'http://hatch.example.test',
      'http://192.168.1.20:3000',
      'http://localhost.example.test',
      'ftp://example.test',
      'https://example.test/app',
      'https://example.test?x=1',
      'https://user@example.test',
      'https://example.test:70000',
      'javascript:alert(1)',
      '',
    ])
      expect(instanceOrigin(bad)).toBeNull();
    expect(readSession(null)).toBeNull();
    expect(
      readSession({
        origin: 'https://example.test',
        token: 'abc.def',
        user: { id: 'u1', name: 'Avery' },
      }),
    ).toEqual({
      origin: 'https://example.test',
      token: 'abc.def',
      user: { id: 'u1', name: 'Avery', email: null },
    });
    for (const bad of [
      {
        origin: 'https://example.test/x',
        token: 't',
        user: { id: 'u1', name: '' },
      },
      {
        origin: 'https://example.test',
        token: '',
        user: { id: 'u1', name: '' },
      },
      {
        origin: 'https://example.test',
        token: 'a b',
        user: { id: 'u1', name: '' },
      },
      { origin: 'https://example.test', token: 't', user: { name: '' } },
    ])
      expect(() => readSession(bad)).toThrow(HostContractError);
  });

  it('grants every host call the UI and @hatch/ui make', () => {
    const granted = platformUiCapabilities().host as string[];
    expect([...granted].sort()).toEqual([...GRANTED_HOST_CALLS].sort());
    const used = calledNames([
      ...sources(path.join(ROOT, 'app')),
      ...sources(LIBRARY),
    ]);
    // The scan finds the calls (a regression in it would pass vacuously).
    expect(used).toContain(HOST_CALLS.hello);
    expect(used).toContain('hatch.theme.get');
    expect(used).toContain('hatch.nav.setRoute');
    for (const name of used) expect(granted).toContain(name);
  });
});
