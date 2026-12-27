/** What the native App player passes the App at launch (`host.params`). */
import { describe, expect, it } from 'vitest';
import {
  createLifeReport,
  createUnitsRelay,
  launchParams,
  surfaceGrant,
} from '../../../../sdk-internal/app/src/native-player';
import { parseSurfaceMessage } from '../../../../sdk-internal/app/src/native-surface';
import { NATIVE_DEVICE_CALLS } from './nsh-config';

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

  it('names an Android device for a browser that names no platform, keeping the web look', () => {
    const android =
      'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36';
    const tablet =
      'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
    expect(launchParams('/a', '', null, undefined, android)).toEqual({
      route: '/a',
      deviceOS: 'android',
    });
    expect(
      launchParams('/a', '?platform=web', null, undefined, tablet),
    ).toEqual({ route: '/a', deviceOS: 'android' });
    // The platform a shell names wins, and says it all.
    for (const platform of ['android', 'ios', 'macos'])
      expect(
        launchParams('/a', `?platform=${platform}`, null, undefined, android),
      ).toEqual({ route: '/a', platform });
    // Other devices, and Android's "desktop site" (no Android in it).
    for (const userAgent of [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
      '',
    ])
      expect(launchParams('/a', '', null, undefined, userAgent)).toEqual({
        route: '/a',
      });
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

describe('the grant of a player page', () => {
  it('grants the widget reports to a widget surface, and files, links and the clipboard to the App', () => {
    const grant = JSON.stringify({
      host: [
        'hatch.rpc',
        ...NATIVE_DEVICE_CALLS,
        'hatch.widget.refreshable',
        'hatch.widget.refreshed',
        'hatch.native.health.*',
      ],
    });
    expect(JSON.parse(surfaceGrant(grant, '?surface=widget:beds'))).toEqual({
      host: [
        'hatch.rpc',
        'hatch.widget.refreshable',
        'hatch.widget.refreshed',
        'hatch.native.health.*',
      ],
    });
    for (const search of ['', '?surface=app', '?surface=widget:']) {
      expect(JSON.parse(surfaceGrant(grant, search))).toEqual({
        host: ['hatch.rpc', ...NATIVE_DEVICE_CALLS, 'hatch.native.health.*'],
      });
    }
  });
});

describe('the grid units of a widget surface', () => {
  it('takes every footprint the Desk gives, up to its tallest placement', () => {
    // A resized free-form widget can be taller than the manifest's 12 rows.
    expect(
      parseSurfaceMessage({
        type: 'init',
        route: '',
        accent: 'teal',
        visible: true,
        units: { w: 12, h: 40 },
      }),
    ).toMatchObject({ type: 'init', units: { w: 12, h: 40 } });
    expect(parseSurfaceMessage({ type: 'widget-units', w: 4, h: 100 })).toEqual(
      { type: 'widget-units', w: 4, h: 100 },
    );
    for (const bad of [
      { w: 13, h: 3 },
      { w: 4, h: 101 },
      { w: 0, h: 3 },
      { w: 4, h: 2.5 },
    ]) {
      expect(parseSurfaceMessage({ type: 'widget-units', ...bad })).toBeNull();
    }
  });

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

describe('what a player page reports about its App', () => {
  const page = () => {
    const posted: unknown[] = [];
    const shown: string[] = [];
    const report = createLifeReport(
      (message) => posted.push(message),
      (message) => shown.push(message),
    );
    return { posted, shown, report };
  };

  it('never reports started after the page failed', () => {
    const { posted, shown, report } = page();
    // An engine error while the module runs, then the module finishes.
    report.error('Pump gauge cannot draw', false);
    report.started();
    expect(posted).toEqual([
      { type: 'failed', message: 'Pump gauge cannot draw' },
    ]);
    expect(shown).toEqual(['This App could not start: Pump gauge cannot draw']);
  });

  it('leaves a running App alone when it did not catch an error', () => {
    const { posted, shown, report } = page();
    report.started();
    report.error('a handler threw', false);
    expect(posted).toEqual([{ type: 'started' }]);
    expect(shown).toEqual([]);
  });

  it('reports once that the engine of a running App stopped', () => {
    const { posted, shown, report } = page();
    report.started();
    report.error('panicked', true);
    report.error('already borrowed', true);
    expect(posted).toEqual([
      { type: 'started' },
      { type: 'stopped', message: 'panicked' },
    ]);
    expect(shown).toEqual(['This App stopped: panicked']);
  });
});
