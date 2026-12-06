/** What the native App player passes the App at launch (`host.params`). */
import { describe, expect, it } from 'vitest';
import {
  createUnitsRelay,
  launchParams,
} from '../../../../sdk-internal/app/src/native-player';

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

describe('the grid units of a widget surface', () => {
  it('starts the App with units that changed before it ran, and sends changes made while it started once it has', () => {
    const sent: { w: number; h: number }[] = [];
    const relay = createUnitsRelay({ w: 4, h: 3 }, (units) => sent.push(units));
    // A resize while the player loads: the App starts at the new size.
    relay.update({ w: 6, h: 3 });
    expect(relay.launch()).toEqual({ w: 6, h: 3 });
    // A resize while the App starts, before its widget listens.
    relay.update({ w: 6, h: 4 });
    expect(sent).toEqual([]);
    relay.started();
    expect(sent).toEqual([{ w: 6, h: 4 }]);
    // Running: each change goes at once.
    relay.update({ w: 8, h: 4 });
    expect(sent).toEqual([
      { w: 6, h: 4 },
      { w: 8, h: 4 },
    ]);
  });

  it('sends nothing on start when the units did not change while the App started', () => {
    const sent: unknown[] = [];
    const relay = createUnitsRelay({ w: 4, h: 3 }, (units) => sent.push(units));
    relay.launch();
    relay.started();
    expect(sent).toEqual([]);
  });
});
