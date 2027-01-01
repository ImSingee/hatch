/**
 * The appearance page of the settings (`main.tsx`) on a host that plays the
 * contract and an instance stubbed here: a theme is made from a copy, edited,
 * and deleted; what the instance finds wrong shows at the fields and keeps
 * what was typed; and a change made elsewhere shows by itself.
 */
import { expect, open, test } from 'nsh/test';
import type { App, OpenOptions, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';

type Json = Record<string, unknown>;

const refusal = (connect: string, code: string): StubResponse => ({
  status: 409,
  body: {
    code: connect,
    message: 'Refused.',
    details: [{ type: 'hatch.platform.v1.PublicError', debug: { code } }],
  },
});

const LIGHT = {
  background: '#F5F5F4',
  foreground: '#1C1917',
  card: '#FFFFFF',
  primary: '#3F51C7',
  secondary: '#E7E5E4',
  muted: '#EFEEED',
  'muted-foreground': '#57534E',
  border: '#D6D3D1',
  destructive: '#C92A2A',
};
const DARK = { ...LIGHT, background: '#141414', foreground: '#F2F2F2' };

const theme = (
  id: string,
  name: string,
  source: 'preset' | 'custom',
  appearance: 'light' | 'dark',
): Json => ({
  id,
  name,
  source,
  appearance,
  primary: LIGHT.primary,
  valid: true,
  document: {
    name,
    appearance,
    colors: appearance === 'dark' ? DARK : LIGHT,
    radius: 10,
    fonts: { sans: 'Schibsted Grotesk', mono: 'Spline Sans Mono' },
  },
});

function instance() {
  const calls: { method: string; body: Json }[] = [];
  const state = {
    fails: new Map<string, StubResponse>(),
    problems: [] as Json[],
    checked: [] as Json[],
    theme: 'desk',
    accent: 'teal',
    themes: [
      theme('desk', 'Desk', 'preset', 'light'),
      theme('desk-dark', 'Desk Dark', 'preset', 'dark'),
      theme('t1', 'Harbour', 'custom', 'light'),
      {
        ...theme('t2', 'Old rules', 'custom', 'light'),
        valid: false,
      },
    ],
    apps: [] as Json[],
    /** What the instance's next connection for events says. */
    event: { type: 'other' } as Json,
  };
  const find = (id: unknown) => state.themes.find((one) => one.id === id);
  const current = () => ({
    theme: {
      accent: state.accent,
      accents: [{ name: 'teal', color: '#0D9488' }],
      accentOverridesPrimary: state.accent !== '',
      theme: find(state.theme),
    },
  });
  const answer = (method: string, body: Json): Json | StubResponse => {
    switch (method) {
      case 'GetCurrentUser':
        return { user: { id: 'u1', name: 'Avery' } };
      case 'GetTheme':
        return current();
      case 'SetTheme':
        if (typeof body.theme === 'string') state.theme = body.theme;
        if (typeof body.accent === 'string') state.accent = body.accent;
        if (body.clearAccent) state.accent = '';
        return current();
      case 'ListThemes':
        return { themes: state.themes };
      case 'ValidateTheme':
        // `checked`: what only the user's accent makes wrong.
        return state.problems.length > 0
          ? { ok: false, problems: state.problems }
          : state.checked.length > 0 && body.withCurrentAccent
            ? { ok: false, problems: state.checked }
            : { ok: true };
      case 'CreateTheme':
      case 'UpdateTheme': {
        const document = body.document as Json;
        const id = (body.id as string | undefined) ?? 't9';
        const saved = {
          ...theme(id, document.name as string, 'custom', 'light'),
          appearance: document.appearance,
          document,
        };
        state.themes = find(id)
          ? state.themes.map((one) => (one.id === id ? saved : one))
          : [...state.themes, saved];
        return { theme: saved };
      }
      case 'DeleteTheme':
        state.themes = state.themes.filter((one) => one.id !== body.id);
        return {};
      case 'ListAppThemes':
        return { themes: state.apps };
      default:
        return {};
    }
  };
  const network: OpenOptions['network'] = {
    [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => {
      const method = /\.v1\.\w+\/(\w+)$/.exec(request.url)?.[1] ?? '';
      const body = JSON.parse(request.body ?? '{}') as Json;
      calls.push({ method, body });
      const failure = state.fails.get(method);
      if (failure) return failure;
      const said = answer(method, body);
      return typeof (said as StubResponse).status === 'number'
        ? (said as StubResponse)
        : { body: said as StubResponse['body'] };
    },
    [`GET ${ORIGIN}/api/events`]: (): StubResponse => {
      const body = `event: platform\ndata: ${JSON.stringify(state.event)}\n\n`;
      state.event = { type: 'other' };
      return { headers: { 'content-type': 'text/event-stream' }, body };
    },
    [`GET ${ORIGIN}/*`]: { status: 404, body: '' },
  };
  const asked = (method: string) =>
    calls.filter((call) => call.method === method).map((call) => call.body);
  return { state, network, asked };
}

async function openAppearance(
  server: ReturnType<typeof instance>,
  options: OpenOptions = {},
): Promise<App> {
  const app = await open('./main.tsx', {
    platform: 'android',
    width: 412,
    height: 4000,
    network: server.network,
    host: {
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Hatch', version: '2.4.0', platform: 'android' },
          capabilities: ['url.open', 'links', 'commands', 'theme'],
        },
        'hatch.host.session.get': {
          origin: ORIGIN,
          token: 't0k3n',
          user: { id: 'u1', name: 'Avery', email: null },
        },
        'hatch.host.theme.changed': null,
      },
    },
    ...options,
  });
  await app.waitUntil(
    () => app.shows('label:Me') || app.shows('label:Account: Avery'),
  );
  await app.host.send('hatch.host.link.open', {
    path: '/settings/appearance',
  });
  await app.waitFor('text:Harbour');
  return app;
}

const themeChanges = (app: App) =>
  app.host.posts().filter((post) => post.name === 'hatch.host.theme.changed')
    .length;

/** Opens a theme's menu and chooses from it. */
async function choose(app: App, name: string, action: string) {
  await app.press(`label:Actions for ${name}`);
  await app.press(`text:${action}`);
}

test('makes a theme from a copy of the one in use, and does not switch to it', async () => {
  const server = instance();
  server.state.themes.push(theme('t3', 'desk COPY', 'custom', 'light'));
  const app = await openAppearance(server);
  await app.press('label:New theme');
  // "Desk copy" is taken, whatever its case.
  await app.waitUntil(() => app.value('label:Name') === 'Desk copy 2');
  await app.clear('label:Name');
  await app.type('label:Name', 'Reef');
  await app.press('label:Save theme');
  await app.waitFor('text:Reef');
  await app.waitUntil(() => !app.shows('label:Save theme'));
  expect(server.asked('ValidateTheme')).toMatchObject([
    {
      document: { name: 'Reef', colors: LIGHT },
      withCurrentAccent: false,
    },
  ]);
  expect(server.asked('CreateTheme')).toHaveLength(1);
  expect(server.asked('SetTheme')).toHaveLength(0);
  expect(themeChanges(app)).toBe(1);
});

test('shows what is wrong with a theme at its fields, and keeps what was typed', async () => {
  const server = instance();
  server.state.theme = 't1';
  server.state.problems = [
    { code: 'invalid_color', path: 'colors.primary' },
    {
      code: 'low_contrast',
      foreground: 'primary-ink',
      background: 'primary-tint',
      ratio: 2.314,
    },
  ];
  const app = await openAppearance(server);
  await choose(app, 'Harbour', 'Edit');
  await app.waitFor('label:Primary');
  await app.clear('label:Primary');
  await app.type('label:Primary', 'teal');
  await app.press('label:Save theme');
  await app.waitFor('text:The theme was not saved');
  // At the field, and in the list by the buttons.
  expect(app.texts('text:/^Primary/').length).toBeGreaterThan(1);
  expect(app.shows('text:/2\\.31/')).toBe(true);
  // The theme in use is checked with the user's accent over it.
  expect(server.asked('ValidateTheme')[0].withCurrentAccent).toBe(true);
  expect(server.asked('UpdateTheme')).toHaveLength(0);
  expect(app.value('label:Primary')).toBe('teal');

  server.state.problems = [];
  await app.clear('label:Primary');
  await app.type('label:Primary', '#0B7285');
  await app.press('label:Save theme');
  await app.waitUntil(() => !app.shows('label:Save theme'));
  expect(server.asked('UpdateTheme')).toMatchObject([
    { id: 't1', document: { colors: { ...LIGHT, primary: '#0B7285' } } },
  ]);
});

test('says at the name that it is taken, until it is changed', async () => {
  const server = instance();
  server.state.fails.set(
    'UpdateTheme',
    refusal('already_exists', 'THEME_NAME_TAKEN'),
  );
  const app = await openAppearance(server);
  await choose(app, 'Harbour', 'Edit');
  await app.waitFor('label:Name');
  await app.clear('label:Name');
  await app.type('label:Name', 'Desk');
  await app.press('label:Save theme');
  await app.waitFor('text:The theme was not saved');
  expect(app.texts('text:/name/i').length).toBeGreaterThan(1);
  await app.press('label:Dark');
  await app.waitUntil(() => app.value('label:Background') === DARK.background);
  expect(app.shows('text:The theme was not saved')).toBe(true);
  await app.type('label:Name', ' two');
  await app.waitUntil(() => !app.shows('text:The theme was not saved'));
});

test('says what the accent does to a theme the page did not know was in use', async () => {
  const server = instance();
  const app = await openAppearance(server);
  await choose(app, 'Harbour', 'Edit');
  await app.waitFor('label:Primary');
  server.state.fails.set('UpdateTheme', {
    ...refusal('invalid_argument', 'THEME_INVALID'),
    status: 400,
  });
  server.state.checked = [
    {
      code: 'low_contrast',
      foreground: 'primary-ink',
      background: 'primary-tint',
      ratio: 2.314,
    },
  ];
  await app.press('label:Save theme');
  await app.waitFor('text:/2\\.31/');
  expect(
    server.asked('ValidateTheme').map((body) => body.withCurrentAccent),
  ).toEqual([false, true]);
});

test('names a theme whose document has no name as the library does', async () => {
  const server = instance();
  const unnamed = theme('t3', 'Custom theme', 'custom', 'light');
  delete (unnamed.document as Json).name;
  server.state.themes.push(unnamed);
  const app = await openAppearance(server);
  await choose(app, 'Custom theme', 'Edit');
  await app.waitUntil(() => app.value('label:Name') === 'Custom theme');
});

test('stays where it is on an iPhone when the first change locks it', async () => {
  const app = await openAppearance(instance(), {
    platform: 'ios',
    width: 390,
    height: 700,
  });
  await choose(app, 'Harbour', 'Edit');
  await app.waitFor('label:Name');
  await app.wait(500);
  const before = app.layout('label:Name')!.y;
  await app.type('label:Name', '!');
  await app.waitUntil(() => app.value('label:Name') === 'Harbour!');
  await app.wait(300);
  expect(app.layout('label:Name')!.y).toBe(before);
});

test('starts a dark theme from dark colours, and forgets what was not saved', async () => {
  const server = instance();
  const app = await openAppearance(server);
  await choose(app, 'Harbour', 'Edit');
  await app.waitFor('label:Background');
  await app.press('label:Dark');
  await app.waitUntil(() => app.value('label:Background') === DARK.background);
  await app.press('label:Cancel');
  await app.waitUntil(() => !app.shows('label:Save theme'));
  expect(server.asked('UpdateTheme')).toHaveLength(0);
  // Opened again it is the saved one.
  await choose(app, 'Harbour', 'Edit');
  await app.waitUntil(() => app.value('label:Background') === LIGHT.background);
});

test('deletes a theme once confirmed, and names the Apps that keep one', async () => {
  const server = instance();
  const app = await openAppearance(server);
  app.onDialog(() => 'Delete');
  server.state.apps = [
    { appId: 'a1', appName: 'Garden', chosenTheme: { id: 't1' } },
    { appId: 'a2', appName: 'Other', chosenTheme: { id: 'desk' } },
  ];
  server.state.fails.set(
    'DeleteTheme',
    refusal('aborted', 'THEME_USED_BY_APP'),
  );
  await choose(app, 'Harbour', 'Delete');
  await app.waitFor('text:/Garden/');
  expect(app.shows('text:/Other/')).toBe(false);
  expect(app.shows('text:Harbour')).toBe(true);

  server.state.fails.clear();
  await choose(app, 'Harbour', 'Delete');
  await app.waitUntil(() => !app.shows('text:Harbour'));
});

test('does not pick a theme that needs fixing, but lets it be fixed', async () => {
  const server = instance();
  const app = await openAppearance(server);
  await app.press('text:Harbour');
  await app.waitUntil(() => server.state.theme === 't1');
  expect(app.shows('text:/Needs fixing/')).toBe(true);
  await choose(app, 'Old rules', 'Edit');
  await app.waitUntil(() => app.value('label:Name') === 'Old rules');
  expect(server.asked('SetTheme')).toEqual([{ theme: 't1' }]);
});

test('shows a theme made on another device by itself', async () => {
  const server = instance();
  const app = await openAppearance(server);
  server.state.themes.push(theme('t4', 'Meadow', 'custom', 'light'));
  server.state.event = { type: 'themes.updated' };
  await app.waitFor('text:Meadow');
});

test('picks a colour with the sliders, which keep the hue through black', async () => {
  const app = await openAppearance(instance());
  await choose(app, 'Harbour', 'Edit');
  await app.press('label:Pick a colour for Primary');
  await app.waitFor('label:Brightness');
  const hue = app.accessibility('label:Hue')?.value;
  await app.drag('label:Brightness', { x: -400 });
  await app.waitUntil(() => app.value('label:Primary') === '#000000');
  expect(app.accessibility('label:Hue')?.value).toEqual(hue);
  await app.drag('label:Brightness', { x: 400 });
  await app.waitUntil(() => app.value('label:Primary') !== '#000000');
  expect(app.accessibility('label:Hue')?.value).toEqual(hue);
  await app.press('label:Pick a colour for Primary');
  await app.waitUntil(() => !app.shows('label:Brightness'));
});

test('keeps Save in view and scrolls the rest, whatever the window', async () => {
  for (const [platform, width, height] of [
    ['macos', 1100, 600],
    ['windows', 1100, 600],
    ['web', 1100, 600],
    ['web', 500, 600],
    ['ios', 1024, 768],
    ['android', 390, 700],
    ['ios', 390, 700],
  ] as const) {
    const server = instance();
    server.state.problems = [{ code: 'invalid_color', path: 'colors.card' }];
    const app = await openAppearance(server, { platform, width, height });
    await choose(app, 'Harbour', 'Edit');
    await app.waitFor('label:Save theme');
    const bottom = (selector: string) => {
      const { y, height: tall } = app.layout(selector)!;
      return y + tall;
    };
    expect(bottom('label:Save theme')).toBeLessThan(height + 1);
    // Why it was not saved comes at the end, and is brought into view.
    await app.press('label:Save theme');
    const why = 'text:The theme was not saved';
    await app.waitFor(why);
    await app.waitUntil(() => bottom(why) < app.layout('label:Save theme')!.y);
  }
});
