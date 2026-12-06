/** What the native App player passes the App at launch (`host.params`). */
import { describe, expect, it } from 'vitest';
import { launchParams } from '../../../../sdk-internal/app/src/native-player';

describe('the native player launch parameters', () => {
  it('passes the platform the Mobile app or the macOS app names in the address', () => {
    expect(launchParams('/notes', '?platform=ios')).toEqual({
      route: '/notes',
      platform: 'ios',
    });
    expect(launchParams('', '?platform=android')).toEqual({
      route: '',
      platform: 'android',
    });
    expect(launchParams('/b', '?platform=macos')).toEqual({
      route: '/b',
      platform: 'macos',
    });
    expect(launchParams('/b', '?platform=windows')).toEqual({
      route: '/b',
      platform: 'windows',
    });
  });

  it('passes the route alone in a browser and for any other platform', () => {
    for (const search of [
      '',
      '?x=1',
      '?platform=',
      '?platform=web',
      '?platform=linux',
      '?platform=IOS',
    ])
      expect(launchParams('/a', search)).toEqual({ route: '/a' });
  });

  it('passes the package build the platform names in the page', () => {
    expect(launchParams('/a', '?platform=ios', '7')).toEqual({
      route: '/a',
      platform: 'ios',
      packageBuild: 7,
    });
    expect(launchParams('', '', '1')).toEqual({ route: '', packageBuild: 1 });
    // A page made before the platform named it, or for no activation yet.
    for (const build of [null, '', '0', '-1', '1.5', '07', 'x', '1e3'])
      expect(launchParams('/a', '', build)).toEqual({ route: '/a' });
    expect(launchParams('/a', '', '9007199254740993')).toEqual({
      route: '/a',
    });
  });

  it('passes the surface the Desk names, and a widget surface its units', () => {
    expect(
      launchParams('', '?surface=widget%3Abeds&platform=macos', '3', {
        w: 4,
        h: 3,
      }),
    ).toEqual({
      route: '',
      platform: 'macos',
      surface: 'widget:beds',
      units: { w: 4, h: 3 },
      packageBuild: 3,
    });
    // The App's own surface takes no units.
    expect(launchParams('/a', '?surface=app', null, { w: 4, h: 3 })).toEqual({
      route: '/a',
      surface: 'app',
    });
    // Anything else starts the App, as before surfaces existed.
    for (const search of [
      '?surface=',
      '?surface=widget:',
      '?surface=widget:a/b',
      '?surface=widget:a%20b',
      '?surface=dashboard',
      '?surface=APP',
    ])
      expect(launchParams('/a', search, null, { w: 1, h: 1 })).toEqual({
        route: '/a',
      });
  });
});
