import { expect, open, test } from 'nsh/test';

const ENTRY = './__hatch_entry.tsx';
const WIDGET = { surface: 'widget:beds', units: { w: 4, h: 3 } };
const REPORTS = {
  'hatch.widget.refreshable': { ok: true },
  'hatch.widget.refreshed': { ok: true },
};

/** The widget reports the App posted, by name. */
function posts(app: Awaited<ReturnType<typeof open>>, name: string) {
  return app.host
    .posts()
    .filter((post) => post.name === name)
    .map((post) => post.data);
}

test('renders the App on its own surface, posting no widget calls', async () => {
  for (const params of [{}, { surface: 'app' }]) {
    const app = await open(ENTRY, {
      platform: 'web',
      host: { params, handlers: REPORTS },
    });
    expect(app.shows('text:The whole App')).toBe(true);
    expect(app.shows('text:Beds widget')).toBe(false);
    // A shell without widgets grants no widget calls: the App's surface
    // makes none, even where a component registers a refresh handler.
    expect(
      app.host.posts().filter((post) => post.name.startsWith('hatch.widget.')),
    ).toEqual([]);
  }
});

test('renders only the widget a host asks for, with its units and size', async () => {
  const app = await open(ENTRY, {
    platform: 'web',
    host: { params: WIDGET, handlers: REPORTS },
  });
  expect(app.shows('text:The whole App')).toBe(false);
  expect(app.shows('text:Beds widget')).toBe(true);
  expect(app.shows('text:units 4x3')).toBe(true);
  await app.waitFor('text:laid out');
  await app.host.send('hatch.widget.units', { w: 6, h: 2 });
  expect(app.shows('text:units 6x2')).toBe(true);
  // Units that are not whole grid cells are ignored.
  await app.host.send('hatch.widget.units', { w: 0, h: 2 });
  expect(app.shows('text:units 6x2')).toBe(true);
});

test('offers a refresh and reports when each one settles', async () => {
  const app = await open(ENTRY, {
    platform: 'web',
    host: { params: WIDGET, handlers: REPORTS },
  });
  expect(posts(app, 'hatch.widget.refreshable')).toEqual([{ supported: true }]);

  await app.host.send('hatch.widget.refresh', { requestId: 'r1' });
  await app.waitFor('text:refreshed 1');
  await app.waitUntil(() => posts(app, 'hatch.widget.refreshed').length === 1);
  expect(posts(app, 'hatch.widget.refreshed')).toEqual([
    { requestId: 'r1', ok: true },
  ]);
});

test('keeps a handler shared by two parts until both end, running it once', async () => {
  const app = await open(ENTRY, {
    platform: 'web',
    host: { params: WIDGET, handlers: REPORTS },
  });
  expect(app.shows('text:details')).toBe(true);
  // The details end with a wide card; the widget itself still refreshes.
  await app.host.send('hatch.widget.units', { w: 6, h: 3 });
  expect(app.shows('text:details')).toBe(false);
  expect(posts(app, 'hatch.widget.refreshable')).toEqual([{ supported: true }]);
  await app.host.send('hatch.widget.refresh', { requestId: 'r3' });
  await app.waitUntil(() => posts(app, 'hatch.widget.refreshed').length === 1);
  expect(posts(app, 'hatch.widget.refreshed')).toEqual([
    { requestId: 'r3', ok: true },
  ]);
  expect(app.shows('text:refreshed 1')).toBe(true);
});

test('reports a refresh whose handler failed', async () => {
  const app = await open(ENTRY, {
    platform: 'web',
    host: { params: WIDGET, handlers: REPORTS },
  });
  await app.host.send('hatch.widget.units', { w: 12, h: 3 });
  await app.host.send('hatch.widget.refresh', { requestId: 'r2' });
  await app.waitUntil(() => posts(app, 'hatch.widget.refreshed').length === 1);
  expect(posts(app, 'hatch.widget.refreshed')).toEqual([
    { requestId: 'r2', ok: false },
  ]);
  expect(app.shows('text:refreshed 0')).toBe(true);
});

test('says so when the App has no such widget', async () => {
  // A widget id the App no longer has, and an App built without widgets.
  for (const [entry, surface] of [
    [ENTRY, 'widget:paths'],
    // Not a widget of the registry, though every object has it.
    [ENTRY, 'widget:constructor'],
    ['./main.tsx', 'widget:beds'],
  ]) {
    const app = await open(entry, {
      platform: 'web',
      host: { params: { surface }, handlers: REPORTS },
    });
    expect(app.shows('text:The whole App')).toBe(false);
    expect(
      app.texts().some((text) => text.startsWith('This App has no widget')),
    ).toBe(true);
  }
});

test('draws the ground of the card on Windows alone, in the theme of the host', async () => {
  // NSH gives a view in another program a ground of its own there, white
  // under a dark theme.
  for (const surface of ['widget:beds', 'widget:paths']) {
    for (const [platform, ground] of [
      ['windows', '#22242c'],
      ['macos', ''],
      ['web', ''],
    ] as const) {
      const app = await open(ENTRY, {
        platform,
        host: { params: { surface }, handlers: REPORTS },
      });
      await app.host.send('hatch.theme', {
        theme: { cssVars: { light: { card: '#22242c' } } },
      });
      const drawn = app.viewStyle('id:hatch-widget')?.backgroundColor;
      expect(drawn ?? '').toMatch(ground ? new RegExp(`^${ground}`) : /^$/);
    }
  }
});
