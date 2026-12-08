/**
 * The platform UI package's identity, which hosts check before they start
 * it (`docs/platform-ui-host.md`): an id no App's package can have, and a
 * signed version that names the host contract.
 */
import { describe, expect, it } from 'vitest';
import { nshAppId } from '../../../src/app-native-config';
import {
  PLATFORM_UI_HOST_API,
  PLATFORM_UI_NSH_APP_ID,
  platformUiVersion,
  readPlatformUiVersion,
} from '../scripts/identity';

describe('the platform UI package id', () => {
  it('is one no App can be signed as, under the App packages’ certificate', () => {
    expect(PLATFORM_UI_NSH_APP_ID.startsWith('dev.hatch.app.')).toBe(true);
    // An App's NSH id is letters and digits after the prefix, whatever its
    // id: nothing that could spell the platform UI's.
    for (const appId of [
      'platform-ui',
      'platform.ui',
      'Platform-UI',
      'platformx2dui',
      'platform‐ui',
      '01jx0000000000000000000000',
    ]) {
      const id = nshAppId(appId);
      expect(id).not.toBe(PLATFORM_UI_NSH_APP_ID);
      expect(id).toMatch(/^dev\.hatch\.app\.[a-z0-9]+$/);
    }
  });
});

describe('the platform UI package version', () => {
  it('signs the host contract and the commit it was built from', () => {
    const version = platformUiVersion('0.1.0', 'ab'.repeat(20));
    expect(version).toBe(
      `0.1.0+hostapi.${PLATFORM_UI_HOST_API.major}.${PLATFORM_UI_HOST_API.minor}.abababababab`,
    );
    expect(readPlatformUiVersion(version)).toEqual({
      product: '0.1.0',
      hostApi: PLATFORM_UI_HOST_API,
      commit: 'abababababab',
    });
    expect(
      readPlatformUiVersion(
        platformUiVersion('1.2.0-rc.1', null, { major: 2, minor: 0 }),
      ),
    ).toEqual({
      product: '1.2.0-rc.1',
      hostApi: { major: 2, minor: 0 },
      commit: null,
    });
  });

  it('drops the build metadata of a release version, which semver allows once', () => {
    const version = platformUiVersion('1.2.3+build.7', null);
    expect(version).toBe(
      `1.2.3+hostapi.${PLATFORM_UI_HOST_API.major}.${PLATFORM_UI_HOST_API.minor}.dev`,
    );
    expect(readPlatformUiVersion(version)?.product).toBe('1.2.3');
    expect(() => platformUiVersion('1.2.3+', null)).toThrow(
      'is not a release version',
    );
  });

  it('reads no other version as a platform UI version', () => {
    for (const version of [
      '1.0.0',
      '0.1.0+hostapi.1.1',
      '0.1.0+hostapi.1.x.abababababab',
      '0.1.0+hostapi.01.1.abababababab',
      '0.1.0+hostapi.1.1.ABABABABABAB',
      '0.1.0+hostapi.1.1.abababababab.extra',
      'v0.1.0+hostapi.1.1.dev',
      // The same vectors as the Swift and Kotlin cores read.
      '0.1.0-+hostapi.1.1.dev',
      '0.1.0-\u00e9+hostapi.1.1.dev',
      '0.1.0-rc_1+hostapi.1.1.dev',
      '1\u0301.1.0+hostapi.1.1.dev',
      '\u0660.1.0+hostapi.1.1.dev',
      '0.1.0+hostapi.\u0661.1.dev',
      '0.1.0+hostapi.1000000.1.dev',
      '0.1.0+hostapi.1.1.dev\n',
    ])
      expect(readPlatformUiVersion(version)).toBeNull();
    expect(() => platformUiVersion('latest', null)).toThrow(
      'is not a release version',
    );
    expect(() => platformUiVersion('0.1.0', 'not-a-sha')).toThrow(
      'is not a commit SHA',
    );
  });
});
