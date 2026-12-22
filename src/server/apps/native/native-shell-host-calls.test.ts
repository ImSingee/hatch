/**
 * The shells grant every App exactly the host calls the platform declares in
 * its packages, and know the platform's native capability catalog: their
 * lists must be these, in this order, or an App's package and the shell's
 * grant disagree.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  NATIVE_CAPABILITIES,
  NATIVE_CAPABILITY_CATALOG_VERSION,
  NATIVE_CAPABILITY_IDS,
} from '../../../../packages/hatch-manifest/src/native-capabilities';
import { NATIVE_WIDGET_HOST_CALLS } from '../../../app-native-config';
import { NATIVE_HOST_CALLS } from './nsh-config';

const native = new URL('../../../../mobile/native/', import.meta.url);
const desktop = new URL('../../../../desktop/src-tauri/src/', import.meta.url);
const nshDesktop = new URL(
  '../../../../clients/desktop/crates/core/src/apps/',
  import.meta.url,
);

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

/**
 * Every `"key" <sep> "value"` pair from `start` to the first `end` after it
 * (Swift `"a": "b"`, Kotlin `"a" to "b"`, Rust `("a", "b")`), which must be
 * all the list holds.
 */
function pairsIn(
  file: string,
  start: string,
  end: string,
  base = native,
): [string, string][] {
  const source = readFileSync(new URL(file, base), 'utf8');
  const from = source.indexOf(start);
  expect(from, `${file} has ${start}`).toBeGreaterThan(-1);
  const list = source.slice(
    from + start.length,
    source.indexOf(end, from + start.length),
  );
  const pair = /\(?\s*"([^"\\]*)"\s*(?::|to|,)\s*"([^"\\]*)"\s*\)?/g;
  expect(
    list.replace(pair, '').replace(/[\s,]/g, ''),
    `${file} lists only string pairs`,
  ).toBe('');
  return [...list.matchAll(pair)].map((match) => [match[1], match[2]]);
}

/** Order for comparing lists whose order the shells do not fix. */
const byText = (a: unknown, b: unknown) =>
  String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;

/** The platform's sensitive capabilities: always, and through a param. */
const ALWAYS_SENSITIVE = NATIVE_CAPABILITY_IDS.filter(
  (id) => NATIVE_CAPABILITIES[id].sensitive === true,
).sort(byText);
const SENSITIVE_PARAMS = NATIVE_CAPABILITY_IDS.flatMap((id) => {
  const { sensitive } = NATIVE_CAPABILITIES[id] as {
    sensitive: boolean | { param: string };
  };
  return typeof sensitive === 'object' ? [[id, sensitive.param]] : [];
}).sort(byText);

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

  it('iOS grants widget engines exactly the platform widget calls', () => {
    expect(
      namesIn(
        'ios/HatchAppCore/Sources/HatchAppCore/HostCalls.swift',
        'static let widgetNames: [String] = [',
        ']',
      ),
    ).toEqual([...NATIVE_WIDGET_HOST_CALLS]);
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

describe('NSH desktop host calls', () => {
  const catalog = 'catalog.rs';

  it('grants Apps and widget engines exactly the platform lists', () => {
    expect(
      namesIn(catalog, 'pub const HOST_CALLS: [&str; 9] = [', '];', nshDesktop),
    ).toEqual([...NATIVE_HOST_CALLS]);
    expect(
      namesIn(
        catalog,
        'pub const WIDGET_HOST_CALLS: [&str; 2] = [',
        '];',
        nshDesktop,
      ),
    ).toEqual([...NATIVE_WIDGET_HOST_CALLS]);
  });

  it('knows the platform catalog', () => {
    expect(
      namesIn(catalog, 'pub const IDS: [&str; 11] = [', '];', nshDesktop),
    ).toEqual([...NATIVE_CAPABILITY_IDS]);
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
    // A drifted list would skip the device consent of a sensitive one.
    expect(
      namesIn(file, 'static let alwaysSensitive: Set<String> = [', ']').sort(
        byText,
      ),
    ).toEqual(ALWAYS_SENSITIVE);
    expect(
      pairsIn(
        file,
        'static let sensitiveParam: [String: String] = [',
        ']',
      ).sort(byText),
    ).toEqual(SENSITIVE_PARAMS);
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
    expect(
      namesIn(file, 'private val alwaysSensitive = setOf(', ')').sort(byText),
    ).toEqual(ALWAYS_SENSITIVE);
    expect(
      pairsIn(file, 'internal val sensitiveParam = mapOf(', ')\n').sort(byText),
    ).toEqual(SENSITIVE_PARAMS);
  });

  it('macOS has the platform catalog', () => {
    const file = 'native/capabilities.rs';
    expect(
      namesIn(file, 'pub const IDS: [&str; 11] = [', '];', desktop),
    ).toEqual(NATIVE_CAPABILITY_IDS);
    expect(
      version(file, /pub const CATALOG_VERSION: u32 = (\d+)/, desktop),
    ).toBe(NATIVE_CAPABILITY_CATALOG_VERSION);
    expect(
      namesIn(
        file,
        `const ALWAYS_SENSITIVE: [&str; ${ALWAYS_SENSITIVE.length}] = [`,
        '];',
        desktop,
      ).sort(byText),
    ).toEqual(ALWAYS_SENSITIVE);
    expect(
      pairsIn(
        file,
        `const SENSITIVE_PARAMS: [(&str, &str); ${SENSITIVE_PARAMS.length}] = [`,
        '];',
        desktop,
      ).sort(byText),
    ).toEqual(SENSITIVE_PARAMS);
  });
});
