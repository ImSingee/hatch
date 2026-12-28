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
import {
  NATIVE_CAPABILITY_NSH_PERMISSIONS,
  NATIVE_WIDGET_HOST_CALLS,
  composeNativeNshJson,
} from '../../../app-native-config';
import {
  NATIVE_DEVICE_CALLS,
  NATIVE_HOST_CALLS,
  nativeNshBase,
  nativePackageCapabilities,
} from './nsh-config';

const native = new URL('../../../../clients/phone-core/', import.meta.url);
const desktop = new URL(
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

  it("grants an App's own session exactly the platform's device calls", () => {
    expect(
      namesIn(
        'ios/HatchAppCore/Sources/HatchAppCore/HostCalls.swift',
        'static let deviceNames: [String] = [',
        ']',
      ),
    ).toEqual([...NATIVE_DEVICE_CALLS]);
    expect(
      namesIn(
        'android/core/src/main/kotlin/dev/hatch/app/core/HostBridge.kt',
        'val deviceNames: List<String> = listOf(',
        ')',
      ),
    ).toEqual([...NATIVE_DEVICE_CALLS]);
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

describe('desktop host calls', () => {
  const catalog = 'catalog.rs';

  it('grants Apps and widget engines exactly the platform lists', () => {
    expect(
      namesIn(
        'device.rs',
        'pub const DEVICE_CALLS: [&str; 9] = [',
        '];',
        desktop,
      ),
    ).toEqual([...NATIVE_DEVICE_CALLS]);
    expect(
      namesIn(catalog, 'pub const HOST_CALLS: [&str; 9] = [', '];', desktop),
    ).toEqual([...NATIVE_HOST_CALLS]);
    expect(
      namesIn(
        catalog,
        'pub const WIDGET_HOST_CALLS: [&str; 2] = [',
        '];',
        desktop,
      ),
    ).toEqual([...NATIVE_WIDGET_HOST_CALLS]);
  });
});

describe('what NSH itself guards for a native capability', () => {
  const permissions = Object.entries(NATIVE_CAPABILITY_NSH_PERMISSIONS);

  it('is declared by the package of an App with the capability only', () => {
    for (const [id, audio] of [
      ['media', true],
      ['widget', undefined],
    ] as const) {
      const native = [{ id }];
      const written = JSON.parse(
        composeNativeNshJson(
          { id: 'a', name: 'A', entry: 'app/App.tsx', native },
          nativeNshBase(),
        ),
      ) as { capabilities: Record<string, unknown> };
      const derived = nativePackageCapabilities({
        app: { runtime: 'native', native },
      });
      expect([written.capabilities.audio, derived.audio]).toEqual([
        audio,
        audio,
      ]);
    }
  });

  it('is granted by every shell as the package declares it', () => {
    expect(
      pairsIn(
        'ios/HatchAppCore/Sources/HatchAppCore/HostCalls.swift',
        'static let nshPermissions: [String: String] = [',
        ']',
      ),
    ).toEqual(permissions);
    expect(
      pairsIn(
        'android/core/src/main/kotlin/dev/hatch/app/core/HostBridge.kt',
        'val nshPermissions: Map<String, String> = mapOf(',
        ')\n',
      ),
    ).toEqual(permissions);
    expect(
      pairsIn(
        'catalog.rs',
        `const NSH_PERMISSIONS: [(&str, &str); ${permissions.length}] = [`,
        '];',
        desktop,
      ),
    ).toEqual(permissions);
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

  it('the desktop host has the platform catalog', () => {
    const file = 'catalog.rs';
    expect(
      namesIn(file, 'pub const IDS: [&str; 10] = [', '];', desktop),
    ).toEqual(NATIVE_CAPABILITY_IDS);
    expect(
      version(file, /pub const CATALOG_VERSION: u32 = (\d+)/, desktop),
    ).toBe(NATIVE_CAPABILITY_CATALOG_VERSION);
    expect(
      namesIn(
        file,
        `pub const ALWAYS_SENSITIVE: [&str; ${ALWAYS_SENSITIVE.length}] = [`,
        '];',
        desktop,
      ).sort(byText),
    ).toEqual(ALWAYS_SENSITIVE);
    expect(
      pairsIn(
        file,
        `pub const SENSITIVE_PARAMS: [(&str, &str); ${SENSITIVE_PARAMS.length}] = [`,
        '];',
        desktop,
      ).sort(byText),
    ).toEqual(SENSITIVE_PARAMS);
  });
});
