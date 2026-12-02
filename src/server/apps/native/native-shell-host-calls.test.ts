/**
 * The shells grant every App exactly the host calls the platform declares in
 * its packages, and know the platform's native capability catalog: their
 * lists must be these, in this order, or an App's package and the shell's
 * grant disagree.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  NATIVE_CAPABILITY_CATALOG_VERSION,
  NATIVE_CAPABILITY_IDS,
} from '../../../../packages/hatch-manifest/src/native-capabilities';
import { NATIVE_HOST_CALLS } from './nsh-config';

const native = new URL('../../../../mobile/native/', import.meta.url);
const desktop = new URL('../../../../desktop/src-tauri/src/', import.meta.url);

/**
 * Every item of the list from `start` to the first `end` after it, which
 * must all be plain string literals: anything else would go unnoticed.
 */
function namesIn(
  file: string,
  start: string,
  end: string,
  base = native,
): string[] {
  const source = readFileSync(new URL(file, base), 'utf8');
  const from = source.indexOf(start);
  expect(from, `${file} lists the host calls`).toBeGreaterThan(-1);
  const list = source.slice(
    from + start.length,
    source.indexOf(end, from + start.length),
  );
  const literal = /"([^"\\]*)"/g;
  expect(
    list.replace(literal, '').replace(/[\s,]/g, ''),
    `${file} lists only string literals`,
  ).toBe('');
  return [...list.matchAll(literal)].map((match) => match[1]);
}

describe('phone runtime host calls', () => {
  it('iOS grants exactly the platform list', () => {
    expect(
      namesIn(
        'ios/HatchAppCore/Sources/HatchAppCore/HostCalls.swift',
        'static let names: [String] = [',
        ']',
      ),
    ).toEqual([...NATIVE_HOST_CALLS]);
  });

  it('Android grants exactly the platform list', () => {
    expect(
      namesIn(
        'android/core/src/main/kotlin/dev/hatch/app/core/HostBridge.kt',
        'listOf(',
        ')',
      ),
    ).toEqual([...NATIVE_HOST_CALLS]);
  });
});

describe('macOS host calls', () => {
  it('macOS grants exactly the platform list', () => {
    expect(
      namesIn(
        'native/grant.rs',
        'pub const HOST_CALLS: [&str; 9] = [',
        '];',
        desktop,
      ),
    ).toEqual([...NATIVE_HOST_CALLS]);
  });
});

describe('shell native capability catalogs', () => {
  const version = (file: string, pattern: RegExp, base = native) =>
    Number(pattern.exec(readFileSync(new URL(file, base), 'utf8'))?.[1]);

  it('iOS has the platform catalog', () => {
    const file =
      'ios/HatchAppCore/Sources/HatchAppCore/NativeCapabilities.swift';
    expect(namesIn(file, 'static let ids: [String] = [', ']')).toEqual(
      NATIVE_CAPABILITY_IDS,
    );
    expect(version(file, /static let catalogVersion = (\d+)/)).toBe(
      NATIVE_CAPABILITY_CATALOG_VERSION,
    );
  });

  it('Android has the platform catalog', () => {
    const file =
      'android/core/src/main/kotlin/dev/hatch/app/core/NativeCapabilities.kt';
    expect(namesIn(file, 'val ids: List<String> = listOf(', ')')).toEqual(
      NATIVE_CAPABILITY_IDS,
    );
    expect(version(file, /const val catalogVersion = (\d+)/)).toBe(
      NATIVE_CAPABILITY_CATALOG_VERSION,
    );
  });

  it('macOS has the platform catalog', () => {
    const file = 'native/capabilities.rs';
    expect(
      namesIn(file, 'pub const IDS: [&str; 11] = [', '];', desktop),
    ).toEqual(NATIVE_CAPABILITY_IDS);
    expect(
      version(file, /pub const CATALOG_VERSION: u32 = (\d+)/, desktop),
    ).toBe(NATIVE_CAPABILITY_CATALOG_VERSION);
  });
});
