/**
 * Check 5 as the instance's build makes it: `grant-vectors.json` holds the
 * vectors the Swift and Kotlin cores run too, and that
 * `packages/hatch-nshpkg` checks against NSH 0.11.0 itself.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CAPABILITY_KEYS,
  grantExcess,
  headerCapabilities,
  packageCapabilities,
  sameGrant,
} from '../scripts/grant';
import { platformUiCapabilities } from '../scripts/prepare';

interface Vectors {
  keys: Record<string, string[]>;
  grants: Record<string, unknown>;
  capabilities: {
    declared: unknown;
    grant?: string;
    excess: string | null;
  }[];
  headers: {
    header: string;
    excess?: string | null;
    duplicate?: string;
    unreadable?: boolean;
    undeclared?: boolean;
  }[];
}

const vectors = JSON.parse(
  fs.readFileSync(new URL('../grant-vectors.json', import.meta.url), 'utf8'),
) as Vectors;
const GRANT = vectors.grants.platformUi;

/** A package of `header`, as `PlatformUiCheck` reads one. */
function nshpkg(header: string): Uint8Array {
  const json = new TextEncoder().encode(header);
  const prefix = new Uint8Array(12);
  prefix.set([0x4e, 0x53, 0x48, 0x50, 2, 0, 0, 0]);
  new DataView(prefix.buffer).setUint32(8, json.length, true);
  return new Uint8Array([...prefix, ...json, ...new Uint8Array(64)]);
}

describe('check 5', () => {
  it('reads the keys NSH reads', () => {
    expect(CAPABILITY_KEYS).toEqual(vectors.keys);
  });

  it('names the first thing a declaration allows beyond the grant', () => {
    for (const { declared, grant, excess } of vectors.capabilities)
      expect([
        declared,
        grant,
        grantExcess(declared, vectors.grants[grant ?? 'platformUi']),
      ]).toEqual([declared, grant, excess]);
  });

  it('refuses a header that is not plain JSON or has a key twice', () => {
    for (const vector of vectors.headers) {
      const read = packageCapabilities(nshpkg(vector.header));
      const outcome = read.ok
        ? { excess: grantExcess(read.capabilities, GRANT) }
        : read.refusal === 'duplicateKey'
          ? { duplicate: read.path }
          : read.refusal === 'undeclaredCapabilities'
            ? { undeclared: true }
            : { unreadable: true };
      const { header, ...expected } = vector;
      expect([header, outcome]).toEqual([header, expected]);
    }
    expect(headerCapabilities('{"capabilities":{}}')).toEqual({
      ok: true,
      capabilities: {},
    });
    // No instance signs a package in format 1.
    const first = nshpkg('{"capabilities":{}}');
    expect(packageCapabilities(first).ok).toBe(true);
    first[4] = 1;
    for (const bytes of [new TextEncoder().encode('not a package'), first])
      expect(packageCapabilities(bytes)).toEqual({
        ok: false,
        refusal: 'unreadableHeader',
      });
  });

  it('reads two spellings of one grant as the same', () => {
    expect(
      sameGrant(
        { webview: { runtimeOrigin: true, input: false } },
        { webview: { hosts: [], runtimeOrigin: true } },
      ),
    ).toBe(true);
    expect(sameGrant({ openUrl: true }, { openUrl: { schemes: [] } })).toBe(
      true,
    );
    expect(sameGrant({ webview: {} }, {})).toBe(false);
    // The vectors' grant is a sample of the platform UI's own.
    expect(sameGrant(platformUiCapabilities(), platformUiCapabilities())).toBe(
      true,
    );
    expect(grantExcess(GRANT, platformUiCapabilities())).toBeNull();
  });
});
