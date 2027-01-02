/**
 * The Me section of the built-in bundle (`main.tsx`) on a host that plays
 * the contract and an instance stubbed here: who is signed in and where,
 * the user's language (which the whole UI and the host follow), how
 * messages reach a working Agent, the theme, the host's licenses, and signing out through the host. Also
 * an App's details, from a Desk pin and from the Apps list, giving up
 * on an App that is still opening, and the web's pages that show inside the
 * app where the host shows pages.
 */
import { expect, open, test } from 'nsh/test';
import type { App, OpenOptions, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';
const USER = { id: 'u1', name: 'Avery', email: null };

const APPS = [
  {
    id: 'a1',
    slug: 'garden-desk',
    name: 'Garden desk',
    description: 'Beds, sowing dates and what to water.',
    status: 'deployed',
    createdAt: '2026-11-02T09:00:00.000Z',
    updatedAt: '2026-12-07T09:00:00.000Z',
    view: { currentVersion: 1, capabilities: ['frontend'] },
  },
  {
    id: 'a2',
    slug: 'seed-swap',
    name: 'Seed swap',
    status: 'deployed',
    iconPath: '/api/app/a2/icon?v=1',
    createdAt: '2026-11-03T09:00:00.000Z',
    updatedAt: '2026-12-07T08:00:00.000Z',
    view: { currentVersion: 4, capabilities: ['frontend'] },
  },
  {
    id: 'a3',
    slug: 'plot-planner',
    name: 'Plot planner',
    status: 'draft',
    createdAt: '2026-11-04T09:00:00.000Z',
    updatedAt: '2026-12-06T09:00:00.000Z',
    view: {},
  },
];

const THEMES = [
  {
    id: 'paper',
    name: 'Paper',
    source: 'preset',
    appearance: 'light',
    primary: '#3355ff',
    valid: true,
  },
  {
    id: 'night-garden',
    name: 'Night garden',
    source: 'custom',
    appearance: 'dark',
    primary: '#22aa77',
    valid: true,
  },
];

type Instance = {
  language: string | null;
  messageMode: 'steer' | 'queue';
  theme: string;
  accent: string;
  /** The session ended: the instance refuses its token. */
  signedOut: boolean;
  /** The instance is older than the shared language: it has no such call. */
  withoutLanguage: boolean;
  /** The instance cannot forget a language that was picked. */
  keepsLanguage: boolean;
  /** Reading an App (`GetApp`) takes this long, in milliseconds. */
  appDelay: number;
  /** Reading the theme (`GetTheme`) takes this long, in milliseconds. */
  themeDelay: number;
  /** Reading the theme fails. */
  themeFails: boolean;
  /** Reading the server's version fails. */
  versionFails: boolean;
  /** Saving the theme (`SetTheme`) takes this long, in milliseconds. */
  saveDelay: number;
  /** Reading an App fails. */
  appFails: boolean;
  /** Reading an App's icon fails, as offline. */
  iconFails: boolean;
  /** The version of Seed swap's icon that `GetApp` names. */
  iconVersion: number;
  /** A version of that icon whose read takes a second. */
  slowIcon: number | null;
  /** The instance's Apps. */
  apps: typeof APPS;
  /** What the user gave the App: a theme's id and an accent, if any. */
  appTheme: string;
  appAccent: string;
};

function instance(settings: Partial<Instance> = {}) {
  const state: Instance = {
    language: null,
    messageMode: 'steer',
    theme: 'paper',
    accent: '',
    signedOut: false,
    withoutLanguage: false,
    keepsLanguage: false,
    appDelay: 0,
    themeDelay: 0,
    versionFails: false,
    themeFails: false,
    saveDelay: 0,
    appFails: false,
    iconFails: false,
    iconVersion: 1,
    slowIcon: null,
    apps: APPS,
    appTheme: '',
    appAccent: '',
    ...settings,
  };
  const themeState = () => ({
    theme: {
      accent: state.accent,
      defaultAccent: 'indigo',
      accents: [
        { name: 'indigo', color: '#4f46e5' },
        { name: 'teal', color: '#0d9488' },
      ],
      theme: THEMES.find((theme) => theme.id === state.theme),
    },
  });
  const appThemeState = () => {
    const chosen = THEMES.find((theme) => theme.id === state.appTheme);
    return {
      theme: {
        appId: 'a1',
        appSlug: 'garden-desk',
        ...(chosen ? { chosenTheme: chosen } : {}),
        ...(state.appAccent ? { chosenAccent: state.appAccent } : {}),
        theme: chosen ?? THEMES.find((theme) => theme.id === state.theme),
        accent: state.appAccent || state.accent,
      },
    };
  };
  const rpc = (method: string, body: Record<string, unknown>) => {
    switch (method) {
      case 'GetAppTheme':
        return appThemeState();
      case 'SetAppTheme':
        if (typeof body.theme === 'string') state.appTheme = body.theme;
        if (typeof body.accent === 'string') state.appAccent = body.accent;
        if (body.clearTheme) state.appTheme = '';
        if (body.clearAccent) state.appAccent = '';
        return appThemeState();
      case 'ResetAppTheme':
        state.appTheme = state.appAccent = '';
        return appThemeState();
      case 'GetStatus':
        return {
          session: {
            user: {
              id: 'u1',
              name: 'Avery Example',
              email: 'avery@example.test',
            },
          },
        };
      case 'GetServerInfo':
        if (state.versionFails)
          return { status: 503, body: { code: 'unavailable' } };
        return {
          server: {
            commit: '0123456789abcdef0123456789abcdef01234567',
            commitTime: '2026-12-01T10:00:00.000Z',
          },
        };
      case 'GetAgentPreferences':
        return { preferences: { messageMode: state.messageMode } };
      case 'UpdateAgentPreferences':
        state.messageMode = body.messageMode as Instance['messageMode'];
        return { preferences: { messageMode: state.messageMode } };
      case 'GetInterfacePreferences':
        // What an instance answers to a call it does not have.
        if (state.withoutLanguage)
          return { status: 404, body: { code: 'not_found' } };
        return {
          preferences: state.language ? { language: state.language } : {},
        };
      case 'UpdateInterfacePreferences':
        if (body.clearLanguage) {
          if (!state.keepsLanguage) state.language = null;
        } else state.language = String(body.language);
        return {
          preferences: state.language ? { language: state.language } : {},
        };
      case 'GetTheme':
        return state.themeFails
          ? { status: 503, body: { code: 'unavailable' } }
          : themeState();
      case 'ListThemes':
        return { themes: THEMES };
      case 'SetTheme':
        if (typeof body.theme === 'string') state.theme = body.theme;
        if (typeof body.accent === 'string') state.accent = body.accent;
        if (body.clearAccent) state.accent = '';
        return themeState();
      case 'ListDashboards':
        return { dashboards: [] };
      case 'ListPins':
        return {
          appPins: [
            {
              id: 'n1',
              appId: 'a1',
              appSlug: 'garden-desk',
              label: 'Garden beds',
              entryHash: '#/beds',
              appStatus: 'deployed',
            },
          ],
        };
      case 'ListApps':
        return { resources: state.apps };
      case 'GetApp': {
        const app =
          state.apps.find((entry) => entry.id === body.id) ??
          state.apps.find((entry) => entry.slug === body.id);
        if (state.appFails)
          return { status: 503, body: { code: 'unavailable' } };
        return app
          ? {
              resource: {
                ...app,
                iconPath: app.iconPath?.replace(
                  /v=\d+$/,
                  `v=${state.iconVersion}`,
                ),
                view: { ...app.view, frontend: { runtime: 'native' } },
              },
            }
          : { status: 404, body: { code: 'not_found' } };
      }
      case 'ListSessions':
        return { sessions: [] };
      case 'GetModelCatalog':
        return { providers: [] };
      default:
        return { status: 501, body: { code: 'unimplemented' } };
    }
  };
  const network: OpenOptions['network'] = {
    [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => {
      const method = /\/hatch\.platform\.v1\.\w+\/(\w+)$/.exec(
        request.url,
      )?.[1];
      if (!method) return { status: 404, body: { code: 'not_found' } };
      if (state.signedOut)
        return { status: 401, body: { code: 'unauthenticated' } };
      const answer = rpc(method, JSON.parse(request.body ?? '{}'));
      const delay =
        method === 'GetApp'
          ? state.appDelay
          : method === 'GetTheme'
            ? state.themeDelay
            : method === 'SetTheme'
              ? state.saveDelay
              : 0;
      return 'status' in answer
        ? { ...(answer as StubResponse), delay }
        : { body: answer as StubResponse['body'], delay };
    },
    [`GET ${ORIGIN}/api/app/*`]: (request: StubRequest): StubResponse =>
      state.iconFails
        ? { error: 'offline' }
        : {
            headers: { 'content-type': 'image/png' },
            body: 'png',
            delay: request.url.includes(`v=${state.slowIcon}&`) ? 1_000 : 0,
          },
    [`GET ${ORIGIN}/*`]: (): StubResponse => ({
      status: 404,
      body: 'Not found',
    }),
  };
  return { state, network };
}

const ALL = [
  'url.open',
  'apps.open',
  'apps.close',
  'session.signOut',
  'theme',
  'language',
  'licenses',
];

function host(
  capabilities: string[] = ALL,
  handlers: Record<string, unknown> = {},
): OpenOptions['host'] {
  let sessions = 0;
  return {
    handlers: {
      'hatch.host.hello': {
        contract: { min: 1, max: 1 },
        host: { name: 'Hatch for Mac', version: '2.4.0', platform: 'macos' },
        capabilities,
      },
      'hatch.host.session.get': { origin: ORIGIN, token: 't0k3n', user: USER },
      'hatch.host.session.expired': null,
      'hatch.host.url.open': { opened: true },
      'hatch.host.apps.open': () => ({
        sessionId: `s${++sessions}`,
        presentation: 'external',
      }),
      'hatch.host.apps.close': null,
      'hatch.host.session.signOut': { signedOut: true },
      'hatch.host.theme.changed': null,
      'hatch.host.language.changed': null,
      'hatch.host.licenses.show': { opened: true },
      'hatch.host.instances.choose': { opened: true },
      ...handlers,
    },
  };
}

const calls = (app: App, name: string) =>
  app.host.calls().filter((call) => call.name === `hatch.host.${name}`);
const posts = (app: App, name: string) =>
  app.host.posts().filter((post) => post.name === `hatch.host.${name}`);
const rpcs = (app: App, method: string) =>
  app.requests().filter((request) => request.url.endsWith(`/${method}`));
const body = (app: App, method: string) =>
  JSON.parse(rpcs(app, method).at(-1)?.body ?? '{}') as unknown;

/** The Desk's tile of the pin: the sidebar, which comes first, has it too. */
const BEDS_TILE = 'label:Garden beds >> nth=1';

async function openMe(options: OpenOptions, me = 'Me'): Promise<App> {
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 900,
    ...options,
  });
  await app.press(`label:${me}`);
  await app.waitFor('text:Avery Example');
  return app;
}

test('shows who is signed in, where, and this app', async () => {
  const { network } = instance();
  const app = await openMe({ network, host: host() });
  for (const text of [
    'avery@example.test',
    'hatch.example.test',
    '0123456',
    'Hatch for Mac',
    '2.4.0',
  ])
    await app.waitFor(`text:${text}`);
  await app.press('text:Open source licenses');
  await app.waitUntil(() => calls(app, 'licenses.show').length === 1);
});

test("offers to read the server's version again when it could not", async () => {
  const { network, state } = instance({ versionFails: true });
  const app = await openMe({ network, host: host() });
  await app.waitFor('text:Try again');
  state.versionFails = false;
  await app.press('label:Server version, Try again');
  await app.waitFor('text:0123456');
  expect(app.shows('text:Try again')).toBe(false);
});

test('keeps who is signed in on the screen at the largest text size', async () => {
  const { network } = instance();
  const app = await openMe({
    network,
    host: host(),
    platform: 'ios',
    width: 390,
    height: 844,
    fontScale: 3.1,
  });
  await app.waitFor('text:avery@example.test');
  for (const line of ['text:Avery Example', 'text:avery@example.test']) {
    const box = app.layout(line);
    expect(box && box.x + box.width <= 390).toBe(true);
  }
});

test("shows the user's language, and makes another theirs everywhere", async () => {
  const { network, state } = instance({ language: 'zh-CN' });
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 900,
    network,
    host: host(),
  });
  // The whole UI follows the language the user picked, and the host too.
  await app.waitFor('label:我');
  await app.waitUntil(() => posts(app, 'language.changed').length === 1);
  expect(posts(app, 'language.changed')[0].data).toEqual({
    language: 'zh-CN',
  });
  // A section already visited keeps where it was across the change.
  await app.press('label:App');
  await app.rightClick('text:Seed swap');
  await app.press('label:App 详情');
  await app.waitFor('text:a2');
  await app.press('label:我');
  await app.press('text:语言');
  await app.press('text:English');
  await app.waitFor('label:Me');
  await app.press('label:Apps');
  await app.waitFor('text:a2');
  expect(state.language).toBe('en');
  expect(body(app, 'UpdateInterfacePreferences')).toEqual({ language: 'en' });
  expect(posts(app, 'language.changed').at(-1)?.data).toEqual({
    language: 'en',
  });
});

test('follows the device again after a language was picked', async () => {
  const { network, state } = instance({ language: 'zh-CN' });
  const app = await openMe({ network, host: host() }, '我');
  await app.press('text:语言');
  await app.press('text:跟随本设备');
  await app.waitFor('label:Me');
  expect(state.language).toBe(null);
  expect(posts(app, 'language.changed').at(-1)?.data).toEqual({
    language: null,
  });
  await app.waitFor('text:Same as this device');
});

test('says an instance is too old to forget the language', async () => {
  const { network } = instance({ language: 'en', keepsLanguage: true });
  const app = await openMe({ network, host: host() });
  await app.press('text:Language');
  await app.press('text:Same as this device');
  await app.waitFor('text:This instance is too old for this. Update it first.');
});

test('changes how messages reach a working Agent', async () => {
  const { network, state } = instance();
  const app = await openMe({ network, host: host() });
  await app.waitFor('text:Steer');
  await app.press('text:Messages while the Agent works');
  await app.press('text:Queue');
  await app.waitUntil(() => state.messageMode === 'queue');
  expect(body(app, 'UpdateAgentPreferences')).toEqual({ messageMode: 'queue' });
  await app.waitFor('text:Queue');
});

test('says an instance is too old to keep the language', async () => {
  const { network } = instance({ withoutLanguage: true });
  const app = await openMe({ network, host: host() });
  await app.waitFor('text:Could not load your language');
  await app.waitFor('text:This instance is too old for this. Update it first.');
});

test('picks a theme and an accent where the host draws them', async () => {
  const { network, state } = instance();
  const app = await openMe({ network, host: host() });
  await app.waitFor('text:Paper');
  await app.press('text:Appearance');
  await app.press('text:Night garden');
  await app.waitUntil(() => state.theme === 'night-garden');
  expect(body(app, 'SetTheme')).toEqual({ theme: 'night-garden' });
  await app.waitUntil(() => posts(app, 'theme.changed').length === 1);
  await app.press('text:Teal');
  await app.waitUntil(() => state.accent === 'teal');
  await app.press("text:The theme's own");
  await app.waitUntil(() => state.accent === '');
  expect(body(app, 'SetTheme')).toEqual({ clearAccent: true });
  expect(posts(app, 'theme.changed')).toHaveLength(3);
});

test('keeps a saved theme over a read that answers after it', async () => {
  // Both reads of the theme (the overview's and Appearance's) answer late,
  // with the theme as it was before the save.
  const { network, state } = instance({ themeDelay: 2_000 });
  const app = await openMe({ network, host: host(), clock: {} });
  await app.press('text:Appearance');
  await app.press('text:Night garden');
  await app.waitUntil(() => state.theme === 'night-garden');
  await app.clock?.runFor(2_000);
  await app.press('label:Back');
  await app.waitFor('text:Night garden');
  expect(app.shows('text:Paper')).toBe(false);
});

test('lands a theme saved just before going back, for the overview and the host', async () => {
  const { network, state } = instance({ saveDelay: 2_000 });
  const app = await openMe({ network, host: host(), clock: {} });
  await app.press('text:Appearance');
  await app.press('text:Night garden');
  await app.press('label:Back');
  await app.clock?.runFor(2_000);
  await app.waitUntil(() => state.theme === 'night-garden');
  await app.waitFor('text:Night garden');
  await app.waitUntil(() => posts(app, 'theme.changed').length === 1);
});

test('keeps the overview offering to read the theme again after Appearance read it', async () => {
  // The overview's read fails; Appearance reads again, slowly, and the
  // user goes back before it answers.
  const { network, state } = instance({ themeFails: true });
  const app = await openMe({ network, host: host(), clock: {} });
  await app.waitFor('text:Could not load your theme');
  // On a phone the note's words wrap beside its button.
  await app.setViewport(390, 844);
  const words = app.layout('text:Could not load your theme')!;
  expect(words.x + words.width).toBeLessThan(390);
  await app.setViewport(1200, 900);
  state.themeDelay = 2_000;
  await app.press('text:Appearance');
  await app.waitFor('text:Night garden');
  await app.press('label:Back');
  await app.clock?.runFor(2_000);
  await app.waitFor('text:Could not load your theme');
  state.themeFails = false;
  state.themeDelay = 0;
  await app.press('label:Try again');
  await app.waitFor('text:Paper');
});

test('offers to read the theme again on Appearance', async () => {
  const { network, state } = instance({ themeFails: true });
  const app = await openMe({ network, host: host() });
  await app.press('text:Appearance');
  await app.waitFor('text:Night garden');
  state.themeFails = false;
  await app.press('label:Try again');
  await app.waitFor('text:Teal');
});

test('signs out only in the host without the capability', async () => {
  const { network } = instance();
  const app = await openMe({
    network,
    host: host(['url.open', 'apps.open', 'apps.close']),
  });
  await app.waitFor('text:Paper');
  await app.waitFor("text:Sign out from the app's menu.");
  expect(app.shows('text:Open source licenses')).toBe(false);
  expect(app.shows('label:Sign out')).toBe(false);
  expect(rpcs(app, 'ListThemes')).toHaveLength(0);
  expect(posts(app, 'language.changed')).toHaveLength(0);
});

test('signs out through the host once the user confirms', async () => {
  const { network } = instance();
  const app = await openMe({ network, host: host() });
  await app.press('label:Sign out');
  await app.waitFor('text:Sign out?');
  // The host does that: nobody finds out afterwards.
  expect(app.shows('text:/Apps saved on this device/')).toBe(true);
  await app.press('text:Cancel');
  await app.waitUntil(() => !app.shows('text:Sign out?'));
  expect(calls(app, 'session.signOut')).toHaveLength(0);

  await app.press('label:Sign out');
  await app.waitFor('text:Sign out?');
  // The dialog's button, over the section's.
  await app.press('label:Sign out >> nth=0');
  await app.waitUntil(() => calls(app, 'session.signOut').length === 1);
  // The host ends the App sessions, then the session.
  await app.host.send('hatch.host.session.changed', null);
  await app.waitFor(
    'text:Sign in to your Hatch instance in the app to see your chats.',
  );
});

test('shows what Apps were allowed here, and takes it back', async () => {
  const { network } = instance();
  const older = await openMe({ network, host: host() });
  expect(older.shows('text:App permissions')).toBe(false);

  let readable = true;
  const at = '2026-12-20T09:00:00.000Z';
  let consents = [
    { appId: 'a2', capability: 'alarm', at },
    {
      appId: 'a1',
      capability: 'health',
      params: { read: ['steps', 'sleep', 'aura'], write: ['weight'] },
      at: null,
    },
    { appId: 'a3', capability: 'device-http', at: null },
    // An App the instance no longer lists, and what a newer host may ask.
    { appId: 'gone', capability: 'telepathy', at: null },
  ];
  const app = await openMe({
    network,
    host: host([...ALL, 'consents'], {
      'hatch.host.consents.list': () => {
        if (!readable) throw new Error('They cannot be read.');
        return { consents };
      },
      'hatch.host.consents.withdraw': (data: { appId: string }) => {
        // The host could not write the last one.
        if (data.appId === 'gone') return { withdrawn: false };
        consents = consents.filter((entry) => entry.appId !== data.appId);
        return { withdrawn: true };
      },
    }),
  });
  await app.press('text:App permissions');
  await app.waitFor('text:Seed swap');
  await app.waitFor('text:Alarms · allowed on Dec 20, 2026');
  // What of it, in full: more than the row's line has room for.
  await app.press('text:Health data');
  await app.waitFor('text:Can read: Steps, Sleep, aura');
  await app.waitFor('text:Can add: Weight');
  await app.press('label:Close');
  await app.waitUntil(() => !app.shows('text:Can add: Weight'));
  await app.waitFor('text:Unknown App');
  await app.waitFor('text:telepathy');

  await app.press('text:Seed swap');
  const lost =
    'text:Withdrawing this removes the alarms it set on this device, including any that is ringing now. It can ask you again.';
  await app.waitFor(lost);
  await app.press('label:Close');
  await app.waitUntil(() => !app.shows(lost));
  expect(calls(app, 'consents.withdraw')).toHaveLength(0);

  await app.press('text:Seed swap');
  await app.press('label:Withdraw');
  await app.waitUntil(() => !app.shows('text:Alarms'));
  expect(calls(app, 'consents.withdraw')[0].data).toEqual({
    appId: 'a2',
    capability: 'alarm',
  });

  await app.press('text:Answering other devices on the network');
  await app.waitFor(
    'text:Withdrawing this stops its server, and the links it gave away no longer work. It can ask you again.',
  );
  await app.press('label:Close');
  await app.waitUntil(() => !app.shows('label:Withdraw'));

  await app.press('text:telepathy');
  await app.press('label:Withdraw');
  await app.waitFor('text:Could not withdraw the permission');
  expect(app.shows('text:Unknown App')).toBe(true);

  // Read again as the user comes back; what was read before may be old.
  readable = false;
  await app.press('label:Desk');
  await app.press('label:Me');
  await app.waitFor('text:Could not load the permissions');
  expect(app.shows('text:Unknown App')).toBe(true);
  // Allowed or ended meanwhile.
  readable = true;
  consents = [];
  await app.press('label:Try again');
  await app.waitFor('text:Nothing allowed yet');
  expect(app.shows('text:Could not load the permissions')).toBe(false);
});

test('leaves for the instance picker where the host has one', async () => {
  const { network } = instance();
  const older = await openMe({ network, host: host() });
  expect(older.shows('text:Switch instance')).toBe(false);

  const app = await openMe({
    network,
    host: host([...ALL, 'instances.choose']),
  });
  await app.press('text:Switch instance');
  await app.waitUntil(() => calls(app, 'instances.choose').length === 1);
  // The host stops this engine; until it does, nothing else changes.
  await app.waitFor('text:Avery Example');
  // Signed out (the host stops the engine after), the way to the picker.
  await app.host.send('hatch.host.session.changed', null);
  await app.press('text:Choose an instance');
  await app.waitUntil(() => calls(app, 'instances.choose').length === 2);
});

test('asks for the picker once while the host has not answered', async () => {
  const { network } = instance();
  const opened: { app: App | null } = { app: null };
  let waited = false;
  const app = await openMe({
    network,
    host: host([...ALL, 'instances.choose'], {
      // No step runs while the answer is out (each waits until the app is
      // quiet): the handler looks with the test's own timers, then answers.
      'hatch.host.instances.choose': async () => {
        const end = Date.now() + 10_000;
        while (!waited && Date.now() < end) {
          waited = !(opened.app as App).enabled('text:Switch instance');
          if (!waited) await new Promise((resolve) => setTimeout(resolve, 5));
        }
        return { opened: false };
      },
    }),
  });
  opened.app = app;
  await app.press('text:Switch instance');
  expect(waited).toBe(true);
  await app.waitUntil(() => app.enabled('text:Switch instance'));
  expect(calls(app, 'instances.choose')).toHaveLength(1);
});

test('signs no one out when another user signed in while it asked', async () => {
  const { network } = instance();
  const app = await openMe({ network, host: host() });
  await app.press('label:Sign out');
  await app.waitFor('text:Sign out?');
  await app.host.send('hatch.host.session.changed', {
    origin: ORIGIN,
    token: 't2',
    user: { id: 'u2', name: 'Blake', email: null },
  });
  // Blake's screens read their account; the question stays open.
  await app.waitUntil(() => rpcs(app, 'GetStatus').length === 2);
  await app.waitFor('text:Sign out?');
  await app.press('label:Sign out >> nth=0');
  await app.waitUntil(() => !app.shows('text:Sign out?'));
  expect(calls(app, 'session.signOut')).toHaveLength(0);
});

test('says so when the host did not sign out', async () => {
  const { network } = instance();
  const app = await openMe({
    network,
    host: host(ALL, { 'hatch.host.session.signOut': { signedOut: false } }),
  });
  await app.press('label:Sign out');
  await app.waitFor('text:Sign out?');
  // The dialog's button, over the section's.
  await app.press('label:Sign out >> nth=0');
  await app.waitFor('text:Could not sign out');
  expect(app.shows('text:Avery Example')).toBe(true);
});

test('says why the host did not sign out', async () => {
  const { network } = instance();
  const app = await openMe({
    network,
    host: host(ALL, {
      'hatch.host.session.signOut': {
        error: { code: 'keychain', message: 'The keychain is locked.' },
      },
    }),
  });
  await app.press('label:Sign out');
  await app.waitFor('text:Sign out?');
  await app.press('label:Sign out >> nth=0');
  await app.waitFor('text:Could not sign out');
  await app.waitFor('text:The keychain is locked.');
  expect(app.shows('text:Avery Example')).toBe(true);
});

test('stops waiting for a host that said it signed out but never did', async () => {
  const { network } = instance();
  const app = await openMe({ network, host: host(), clock: {} });
  await app.press('label:Sign out');
  await app.waitFor('text:Sign out?');
  await app.press('label:Sign out >> nth=0');
  await app.waitUntil(() => calls(app, 'session.signOut').length === 1);
  await app.clock?.runFor(30_000);
  await app.waitFor('text:Could not sign out');
  expect(app.shows('text:Avery Example')).toBe(true);
});

test("shows a pinned App's details from the Desk, and opens it", async () => {
  const { network } = instance();
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 900,
    network,
    host: host(),
  });
  await app.waitFor('label:Garden beds');
  await app.rightClick(BEDS_TILE);
  await app.press('label:App details');
  await app.waitFor('text:Beds, sowing dates and what to water.');
  await app.waitFor('text:Pinned');
  await app.waitFor('text:a1');
  // The pin's menu closes as the page shows.
  await app.waitUntil(() => !app.shows('text:Unpin'));
  await app.press('label:Open');
  await app.waitUntil(() => calls(app, 'apps.open').length === 1);
  expect(calls(app, 'apps.open')[0].data).toMatchObject({
    appId: 'a1',
    route: '',
  });
  // Back on the Desk, the Desk shows, not the details.
  await app.press('label:Desk');
  await app.waitFor('label:Garden beds');
  expect(app.shows('text:a1')).toBe(false);
});

test("shows an App's details from the Apps list", async () => {
  const { network } = instance();
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 900,
    network,
    host: host(),
  });
  await app.press('label:Apps');
  await app.waitFor('text:Seed swap');
  await app.rightClick('text:Seed swap');
  await app.press('label:App details');
  await app.waitFor('text:a2');
  // The row's menu closes as the page shows.
  await app.waitUntil(() => !app.shows('text:Open in browser'));
  await app.waitFor('text:An App on your Hatch instance.');
  expect(app.shows('text:Pinned')).toBe(false);
  await app.press('label:Open');
  await app.waitUntil(() => calls(app, 'apps.open').length === 1);
  await app.waitFor('text:Seed swap is open in its own window');
});

test('makes an application of one App, makes it again and removes it', async () => {
  const { network } = instance();
  let made = false;
  let trouble: string | null = null;
  const failing = () =>
    trouble ? { error: { code: trouble, message: 'For the log.' } } : null;
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 1100,
    network,
    host: host([...ALL, 'standalone'], {
      'hatch.host.standalone.get': () => ({ made }),
      'hatch.host.standalone.create': () => {
        const failed = failing();
        if (failed) return failed;
        made = true;
        return { made };
      },
      'hatch.host.standalone.open': () => ({ opened: made }),
      'hatch.host.standalone.remove': () => {
        const failed = failing();
        if (failed) return failed;
        made = false;
        return { signedOut: false };
      },
    }),
  });
  await app.press('label:Apps');
  await app.rightClick('text:Seed swap');
  await app.press('label:App details');

  trouble = 'not_deployed';
  await app.press('text:Create an application');
  await app.waitFor('text:The App has nothing deployed to open');
  expect(app.shows('text:For the log.')).toBe(false);
  trouble = null;
  await app.press('text:Create an application');
  await app.waitFor(
    'text:Seed swap is in the Applications folder of your home folder',
  );
  await app.press('text:Open the application');
  await app.waitUntil(() => calls(app, 'standalone.open').length === 1);
  expect(calls(app, 'standalone.open')[0]?.data).toEqual({ appId: 'a2' });

  await app.press('text:Create it again');
  await app.waitFor('text:The application is up to date');

  await app.press('text:Remove the application');
  await app.press('label:Cancel');
  expect(calls(app, 'standalone.remove')).toHaveLength(0);
  trouble = 'running';
  await app.press('text:Remove the application');
  await app.press('label:Remove');
  await app.waitFor('text:It is still open. Quit it, then try again');
  trouble = null;
  await app.press('text:Remove the application');
  await app.press('label:Remove');
  // The host could not end its session: the user hears where to.
  await app.waitFor(
    'text:Its sign-in is still valid. End it on the web, in Settings › Account',
  );
  await app.waitFor('text:Create an application');
});

test('removes the application of an App that is gone', async () => {
  const { network } = instance();
  let made = true;
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 900,
    network,
    host: host([...ALL, 'links', 'standalone'], {
      'hatch.host.standalone.get': () => ({ made }),
      'hatch.host.standalone.remove': () => {
        made = false;
        return { signedOut: true };
      },
    }),
  });
  // Show in Hatch, in the application itself.
  await app.host.send('hatch.host.link.open', { path: '/app/gone1/manage' });
  await app.waitFor('text:Could not load this App');
  await app.press('text:Remove the application');
  await app.waitFor('text:Remove this application?');
  await app.press('label:Remove');
  await app.waitUntil(() => !app.shows('text:On this Mac'));
  expect(calls(app, 'standalone.remove')[0]?.data).toEqual({ appId: 'gone1' });
});

test('offers no application of an App that does not open', async () => {
  const { network } = instance();
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 1100,
    network,
    host: host([...ALL, 'standalone'], {
      'hatch.host.standalone.get': { made: false },
    }),
  });
  await app.press('label:Apps');
  await app.rightClick('text:Plot planner');
  await app.press('label:App details');
  await app.waitFor('text:a3');
  await app.waitUntil(() => calls(app, 'standalone.get').length === 1);
  expect(app.shows('text:On this Mac')).toBe(false);
});

test('chooses the Apps in the menu bar, and whether Hatch opens at login', async () => {
  const { network } = instance();
  const row = { shown: true, fits: true, elsewhere: false };
  let items: (typeof row & { appId: string; name: string })[] | null = null;
  let openAtLogin = 'off';
  let refused = false;
  const state = () => ({ items, openAtLogin });
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 1100,
    network,
    host: host([...ALL, 'menuBar'], {
      'hatch.host.menuBar.get': state,
      'hatch.host.menuBar.set': (data: unknown) => {
        const { appId, shown } = data as { appId: string; shown: boolean };
        items = (items ?? []).map((item) => ({
          ...item,
          shown: item.appId === appId ? shown : item.shown,
          fits: true,
        }));
        return state();
      },
      'hatch.host.menuBar.openAtLogin': (data: unknown) => {
        if (refused)
          return { error: { code: 'failed', message: 'Not permitted.' } };
        openAtLogin = (data as { open: boolean }).open
          ? 'needsApproval'
          : 'off';
        return state();
      },
    }),
  });
  await app.press('label:Me');
  await app.press('text:Menu bar');
  // Not read from the instance yet, which is not the same as none.
  await app.waitFor('text:Apps not loaded yet');
  expect(app.shows('text:No Apps for the menu bar')).toBe(false);
  items = [
    { ...row, appId: 'a1', name: 'Garden desk' },
    { ...row, appId: 'a2', name: 'Seed swap', fits: false },
    { ...row, appId: 'a3', name: 'Water', elsewhere: true },
  ];
  await app.host.send('hatch.host.menuBar.changed', null);
  await app.waitFor(
    'text:The menu bar has no more room. Hide another App to see this one.',
  );
  // One that is hidden makes room for the other.
  await app.press('label:Show Garden desk in the menu bar');
  await app.waitUntil(
    () =>
      !app.shows(
        'text:The menu bar has no more room. Hide another App to see this one.',
      ),
  );
  expect(calls(app, 'menuBar.set')[0]?.data).toEqual({
    appId: 'a1',
    shown: false,
  });

  // Its own application draws it: the switch here would do nothing.
  await app.waitFor(
    'text:Its own application is open: use Show in Menu Bar in its menu.',
  );
  await app.press('label:Show Water in the menu bar').catch(() => undefined);
  expect(calls(app, 'menuBar.set')).toHaveLength(1);

  refused = true;
  await app.press('label:Open Hatch at login');
  await app.waitFor('text:Could not change whether Hatch opens at login');
  const waits =
    'text:macOS is waiting for you to allow it, in System Settings › General › Login Items.';
  expect(app.shows(waits)).toBe(false);
  refused = false;
  await app.press('label:Open Hatch at login');
  await app.waitFor(waits);

  // An App lost its item elsewhere.
  items = [];
  await app.host.send('hatch.host.menuBar.changed', null);
  await app.waitFor('text:No Apps for the menu bar');
});

test('keeps the menu bar page on what is newer than the answer to a change', async () => {
  const { network } = instance();
  const row = { shown: true, fits: true, elsewhere: false };
  let items = [{ ...row, appId: 'a1', name: 'Garden desk' }];
  let openAtLogin = 'off';
  let answer: (() => void) | undefined;
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 1100,
    network,
    host: host([...ALL, 'menuBar'], {
      'hatch.host.menuBar.get': () => ({ items, openAtLogin }),
      // The system takes its time, and the answer has the Apps as they were.
      'hatch.host.menuBar.openAtLogin': () => {
        const before = items;
        return new Promise((resolve) => {
          answer = () => {
            openAtLogin = 'on';
            resolve({ items: before, openAtLogin });
          };
        });
      },
    }),
  });
  await app.press('label:Me');
  await app.press('text:Menu bar');
  await app.press('label:Open Hatch at login');
  await app.waitUntil(() => answer !== undefined);
  items = [...items, { ...row, appId: 'a2', name: 'Seed swap' }];
  await app.host.send('hatch.host.menuBar.changed', null);
  await app.waitFor('text:Seed swap');
  const reads = calls(app, 'menuBar.get').length;
  answer?.();
  // It is read again, for what the change did.
  await app.waitUntil(() => calls(app, 'menuBar.get').length > reads);
  await app.waitFor('text:Seed swap');
});

test('offers no menu bar where the host has none', async () => {
  const { network } = instance();
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 1100,
    network,
    host: host(),
  });
  await app.press('label:Me');
  await app.waitFor('text:Interface version');
  expect(app.shows('text:Menu bar')).toBe(false);
});

test('opens an App with nothing deployed from its details, where Apps says why', async () => {
  const { network } = instance();
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 900,
    network,
    host: host(),
  });
  await app.press('label:Apps');
  await app.rightClick('text:Plot planner');
  await app.press('label:App details');
  await app.waitFor('text:a3');
  await app.press('label:Open');
  await app.waitFor('text:Plot planner is not deployed yet');
  expect(calls(app, 'apps.open')).toHaveLength(0);
});

test("refreshes an App's details, and keeps them when a refresh fails", async () => {
  const { network, state } = instance();
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 900,
    network,
    host: host(),
  });
  await app.press('label:Apps');
  await app.rightClick('text:Seed swap');
  await app.press('label:App details');
  await app.waitFor('text:a2');
  state.appFails = true;
  await app.press('label:Refresh');
  await app.waitFor("text:Couldn't refresh this App");
  expect(app.shows('text:a2')).toBe(true);
  state.appFails = false;
  await app.press('label:Try again >> nth=0');
  await app.waitUntil(() => !app.shows("text:Couldn't refresh this App"));
  expect(rpcs(app, 'GetApp')).toHaveLength(3);
});

test("reads an App's icon again on Refresh when it could not", async () => {
  const { network, state } = instance({ iconFails: true });
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 900,
    network,
    host: host(),
  });
  const icons = () =>
    // The details' size; the list reads its own.
    app
      .requests()
      .filter((request) => request.url.endsWith('/a2/icon?v=1&size=128'));
  await app.press('label:Apps');
  await app.rightClick('text:Seed swap');
  await app.press('label:App details');
  await app.waitFor('text:a2');
  await app.waitUntil(() => icons().length > 0);
  const before = icons().length;
  state.iconFails = false;
  await app.press('label:Refresh');
  await app.waitUntil(() => icons().length > before);
  // Read once, it is not read again.
  await app.waitUntil(() => rpcs(app, 'GetApp').length === 2);
  const read = icons().length;
  await app.press('label:Refresh');
  await app.waitUntil(() => rpcs(app, 'GetApp').length === 3);
  expect(icons()).toHaveLength(read);
});

test("reads an App's icon once, and shows the newest one", async () => {
  const { network, state } = instance({ slowIcon: 1 });
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 900,
    network,
    host: host(),
  });
  // The details' size; the list reads its own.
  const icons = (version: number) =>
    app
      .requests()
      .filter((request) =>
        request.url.endsWith(`/a2/icon?v=${version}&size=128`),
      );
  await app.press('label:Apps');
  await app.rightClick('text:Seed swap');
  await app.press('label:App details');
  await app.waitFor('text:a2');
  await app.waitUntil(() => icons(1).length === 1);
  // A refresh while the icon is still on its way does not ask again.
  await app.press('label:Refresh');
  await app.waitUntil(() => rpcs(app, 'GetApp').length === 2);
  expect(icons(1)).toHaveLength(1);
  // A new icon, read at once; then the old one answers.
  state.iconVersion = 2;
  await app.press('label:Refresh');
  await app.waitUntil(() => icons(2).length === 1);
  // Past the old icon's second (the stub's delay runs in real time).
  await app.wait(1_500);
  // The new icon stays: the next refresh has nothing to read.
  await app.press('label:Refresh');
  await app.waitUntil(() => rpcs(app, 'GetApp').length === 4);
  expect(icons(2)).toHaveLength(1);
});

test('gives up on an App that is still opening', async () => {
  // The App is read before the host is asked to open it, slowly.
  const { network } = instance({ appDelay: 5_000 });
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 900,
    clock: {},
    network,
    host: host(),
  });
  await app.press('label:Apps');
  await app.press('text:Seed swap');
  await app.waitFor('text:Opening Seed swap');
  await app.press('label:Cancel');
  await app.waitFor('text:Seed swap is closed');
  await app.clock?.runFor(5_000);
  expect(calls(app, 'apps.open')).toHaveLength(0);
  expect(app.shows('text:Opening Seed swap')).toBe(false);
});

test("gives up on an App that is still opening from its row's menu", async () => {
  const { network } = instance({ appDelay: 5_000 });
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 900,
    clock: {},
    network,
    host: host(),
  });
  await app.press('label:Apps');
  await app.press('text:Seed swap');
  await app.waitFor('text:Opening Seed swap');
  await app.rightClick('text:Seed swap >> nth=0');
  // The menu's, after the Opening page's own.
  await app.waitUntil(() => app.shows('label:App details'));
  await app.press('label:Cancel >> nth=1');
  await app.waitFor('text:Seed swap is closed');
  await app.clock?.runFor(5_000);
  expect(calls(app, 'apps.open')).toHaveLength(0);
});

test("shows the library's own words, such as a sheet's Cancel, in the user's language", async () => {
  const { network } = instance({ language: 'zh-CN' });
  const app = await open('./main.tsx', {
    platform: 'ios',
    network,
    host: host(),
  });
  await app.waitFor('label:Garden beds');
  await app.press('label:固定 App');
  await app.waitFor('text:取消');
  expect(app.shows('text:Cancel')).toBe(false);
  await app.press('text:取消');
  await app.waitUntil(() => !app.shows('text:取消'));
});

/** A host that shows the instance's pages, each in a session `s1`,
 * `s2` and on. */
function pagesHost(
  handlers: Record<string, unknown> = {},
  capabilities: string[] = [],
): OpenOptions['host'] {
  let sessions = 0;
  return host([...ALL, 'apps.attach', 'pages', 'links', ...capabilities], {
    'hatch.host.apps.open': () => ({
      sessionId: `s${++sessions}`,
      presentation: 'embedded',
    }),
    'hatch.host.apps.attach': { attached: true },
    ...handlers,
  });
}

/** Shows a page only the web has. */
const openWebPage = (app: App) =>
  app.host.send('hatch.host.link.open', { path: '/passkeys/add' });

const ANDROID: OpenOptions = { platform: 'android', width: 412, height: 892 };

test('shows a settings page of the web inside the app, and Back leaves them', async () => {
  const { network } = instance();
  const app = await openMe({ ...ANDROID, network, host: pagesHost() });
  await openWebPage(app);
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  expect(calls(app, 'apps.open').map((call) => call.data)).toEqual([
    { surface: 'page', path: '/passkeys/add' },
  ]);
  expect(calls(app, 'apps.attach')[0].data).toMatchObject({ sessionId: 's1' });
  // The page alone: the sections and their tab bar are out of the way.
  expect(app.shows('text:Avery Example')).toBe(false);
  expect(app.shows('label:Home')).toBe(false);
  await app.press('label:Back');
  await app.waitFor('text:Avery Example');
  await app.waitUntil(() => calls(app, 'apps.close').length === 1);
  expect(calls(app, 'apps.close')[0].data).toEqual({ sessionId: 's1' });
  expect(calls(app, 'url.open')).toEqual([]);
});

test('follows what the user changed on a page: the language, the theme', async () => {
  const { network, state } = instance();
  const app = await openMe({
    ...ANDROID,
    network,
    host: pagesHost({}, ['theme']),
  });
  await openWebPage(app);
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  state.language = 'zh-CN';
  await app.press('label:Back');
  await app.waitFor('text:账户');
  // The host reads the theme again and draws it.
  expect(posts(app, 'theme.changed')).toHaveLength(1);
});

test('shows the theme a page changed, though a read was still out', async () => {
  const { network, state } = instance({ themeDelay: 3_000 });
  const app = await openMe({
    ...ANDROID,
    network,
    host: pagesHost(),
    clock: {},
  });
  await openWebPage(app);
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  state.theme = 'night-garden';
  state.themeDelay = 0;
  await app.press('label:Back');
  await app.clock?.runFor(3_000);
  await app.waitFor('text:Night garden');
});

test('knows the Apps as a page left them: one renamed opens, one deleted goes', async () => {
  const { network, state } = instance();
  // No poll reads the list first: the clock stands still.
  const app = await openMe({
    ...ANDROID,
    network,
    host: pagesHost(),
    clock: {},
  });
  const link = (path: string) =>
    app.host.send('hatch.host.link.open', { path });
  await link('/apps');
  await app.waitFor('text:Seed swap');
  await link('/passkeys/add');
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  state.apps = APPS.filter((one) => one.id === 'a1');
  await app.press('label:Back');
  await app.waitUntil(() => !app.shows('text:Seed swap'));
  // The page's own Open App, at the address the App has now.
  await link('/passkeys/add');
  await app.waitUntil(() => calls(app, 'apps.attach').length === 2);
  state.apps = state.apps.map((one) => ({ ...one, slug: 'garden-beds' }));
  await link('/app/garden-beds');
  await app.waitUntil(() => calls(app, 'apps.open').length === 3);
  expect(calls(app, 'apps.open')[2].data).toMatchObject({
    appId: 'a1',
    slug: 'garden-beds',
  });
  // An App the instance does not have still says so.
  await link('/app/no-such-app');
  await app.waitFor('text:/not found|no longer/i');
});

test('reads an App a link named by its slug again after a page renamed it', async () => {
  const { network, state } = instance();
  const app = await openMe({
    ...ANDROID,
    network,
    host: pagesHost(),
  });
  await app.host.send('hatch.host.link.open', {
    path: '/app/garden-desk/manage',
  });
  await app.waitFor('text:a1');
  await app.host.send('hatch.host.link.open', { path: '/passkeys/add' });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  state.apps = state.apps.map((one) =>
    one.id === 'a1' ? { ...one, slug: 'garden-beds' } : one,
  );
  await app.press('label:Back');
  await app.waitFor('text:/^.app.garden-beds$/');
});

test('reads an App again after its page, though a refresh was still out', async () => {
  const { network, state } = instance();
  const app = await openMe({
    ...ANDROID,
    network,
    host: pagesHost(),
  });
  await app.host.send('hatch.host.link.open', {
    path: '/app/garden-desk/manage',
  });
  await app.waitFor('text:a1');
  state.appDelay = 3_000;
  await app.press('label:Refresh');
  state.appDelay = 0;
  await app.host.send('hatch.host.link.open', { path: '/passkeys/add' });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  await app.press('label:Back');
  await app.waitUntil(() => rpcs(app, 'GetApp').length === 3);
});

test("shows a page of the web inside the app, back on the App's details after", async () => {
  const { network } = instance();
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 900,
    network,
    host: pagesHost(),
  });
  await app.waitFor('label:Garden beds');
  await app.rightClick(BEDS_TILE);
  await app.press('label:App details');
  await app.waitFor('text:a1');
  await app.host.send('hatch.host.link.open', { path: '/passkeys/add' });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  expect(calls(app, 'apps.open')[0].data).toEqual({
    surface: 'page',
    path: '/passkeys/add',
  });
  await app.press('label:Back');
  await app.waitFor('text:a1');
});

test('says why a page did not open, tries again, and offers the browser', async () => {
  const { network } = instance();
  const answers = ['package_unavailable', 'package_unavailable', null];
  const app = await openMe({
    ...ANDROID,
    network,
    host: pagesHost({
      'hatch.host.apps.open': () => {
        const code = answers.shift();
        return code
          ? { error: { code, message: 'No answer.' } }
          : { sessionId: 's1', presentation: 'embedded' };
      },
    }),
  });
  await openWebPage(app);
  await app.waitFor('text:Could not open the page');
  await app.press('label:Open again');
  await app.waitUntil(() => calls(app, 'apps.open').length === 2);
  await app.waitFor('text:Could not open the page');
  await app.press('label:Open in browser');
  await app.waitFor('text:Avery Example');
  expect(calls(app, 'url.open')[0].data).toEqual({
    url: `${ORIGIN}/passkeys/add`,
    mode: 'browser',
  });
  await openWebPage(app);
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
});

test('opens the browser where this device cannot show pages', async () => {
  const { network } = instance();
  const app = await openMe({
    ...ANDROID,
    network,
    host: pagesHost({
      'hatch.host.apps.open': {
        error: { code: 'unsupported_runtime', message: 'Too old.' },
      },
    }),
  });
  await openWebPage(app);
  await app.waitUntil(() => calls(app, 'url.open').length === 1);
  await app.waitFor('text:Avery Example');
  expect(app.shows('text:Could not open the page')).toBe(false);
});

test('opens a page the host closed again', async () => {
  const { network } = instance();
  const app = await openMe({ ...ANDROID, network, host: pagesHost() });
  await openWebPage(app);
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  await app.host.send('hatch.host.apps.closed', {
    sessionId: 's1',
    reason: 'closed',
  });
  await app.waitFor('text:This page was closed');
  expect(posts(app, 'session.expired')).toEqual([]);
  await app.press('label:Open again');
  await app.waitUntil(() => calls(app, 'apps.attach').length === 2);
  expect(calls(app, 'apps.attach')[1].data).toMatchObject({ sessionId: 's2' });
});

// Changing the password on the page signs this app out as well: the way to
// the sign-in starts as the page closes or is left, without "closed".
for (const how of ['closes', 'is left'])
  test(`leads to the sign-in when the session ended and the page ${how}`, async () => {
    const { network, state } = instance();
    // No poll finds it first: the clock stands still.
    const app = await openMe({
      ...ANDROID,
      network,
      host: pagesHost(),
      clock: {},
    });
    await openWebPage(app);
    await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
    state.signedOut = true;
    if (how === 'closes')
      await app.host.send('hatch.host.apps.closed', {
        sessionId: 's1',
        reason: 'closed',
      });
    else await app.press('label:Back');
    await app.waitUntil(() => posts(app, 'session.expired').length === 1);
    expect(app.shows('text:This page was closed')).toBe(false);
  });

test('a link to a screen takes the place of the page, and one to a page shows it', async () => {
  const { network } = instance();
  const app = await openMe({
    ...ANDROID,
    network,
    host: pagesHost(),
  });
  await openWebPage(app);
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  await app.host.send('hatch.host.link.open', { path: '/apps' });
  await app.waitFor('text:Seed swap');
  await app.waitUntil(() => calls(app, 'apps.close').length === 1);
  await app.host.send('hatch.host.link.open', { path: '/passkeys/add' });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 2);
  expect(calls(app, 'apps.open')[1].data).toEqual({
    surface: 'page',
    path: '/passkeys/add',
  });
  // Another page replaces it: one session at a time.
  await app.host.send('hatch.host.link.open', { path: '/passkeys/add' });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 3);
  expect(calls(app, 'apps.close').map((call) => call.data)).toEqual([
    { sessionId: 's1' },
    { sessionId: 's2' },
  ]);
});

// The host sends the link for an address the page went to.
test('a page that leads to the settings or to an App closes, and Back passes it by', async () => {
  const { network } = instance();
  const app = await open('./main.tsx', {
    ...ANDROID,
    network,
    host: pagesHost({}, ['links']),
  });
  const link = (path: string) =>
    app.host.send('hatch.host.link.open', { path });
  await app.waitFor('label:Garden beds');
  await app.longPress('label:Garden beds');
  await app.press('label:App details');
  await app.waitFor('text:a1');
  for (const [index, there] of [
    {
      path: '/settings/users',
      shows: 'text:Control whether sign-up is open and manage who has access.',
      under: 'Avery Example',
    },
    {
      path: '/app/seed-swap/manage',
      shows: 'text:a2',
      // Where it was opened from.
      under: 'a1',
    },
  ].entries()) {
    await openWebPage(app);
    await app.waitUntil(() => calls(app, 'apps.attach').length === index + 1);
    await link(there.path);
    await app.waitFor(there.shows);
    await app.waitUntil(() => calls(app, 'apps.close').length === index + 1);
    expect(calls(app, 'apps.close')[index].data).toEqual({
      sessionId: `s${index + 1}`,
    });
    await app.press('label:Back');
    await app.waitUntil(() => !app.shows(there.shows));
    expect(app.shows(`text:${there.under}`)).toBe(true);
    expect(calls(app, 'apps.attach')).toHaveLength(index + 1);
    // What the page had been over is as the user left it.
    if (!app.shows('label:Back')) await app.press('label:Home');
    await app.waitFor('text:a1');
  }
});

test("does what the app's menu asks about the page on screen", async () => {
  const { network } = instance();
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 900,
    network,
    host: pagesHost({}, ['links', 'commands']),
  });
  const link = (path: string) =>
    app.host.send('hatch.host.link.open', { path });
  const choose = (command: string) =>
    app.host.send('hatch.host.command', { command });
  const opened = () =>
    calls(app, 'url.open').map((call) =>
      (call.data as { url: string }).url.slice(ORIGIN.length),
    );
  /** The path the browser is asked for. */
  const browser = async () => {
    const before = opened().length;
    await choose('openInBrowser');
    await app.waitUntil(() => opened().length > before);
    return opened().at(-1);
  };
  await app.waitFor('label:Garden beds');
  // Nothing to go back to, and a command of a later contract.
  await choose('back');
  await choose('zoomIn');
  expect(app.shows('label:Garden beds')).toBe(true);
  await app.rightClick(BEDS_TILE);
  await app.press('label:App details');
  await app.waitFor('text:a1');
  expect(await browser()).toBe('/app/garden-desk/manage');
  await choose('back');
  await app.waitUntil(() => !app.shows('text:a1'));
  await link('/apps');
  await app.waitFor('text:Seed swap');
  expect(await browser()).toBe('/apps');
  await app.press('text:Seed swap');
  expect(await browser()).toBe('/app/seed-swap');
  await link('/more');
  await app.press('text:Appearance');
  expect(await browser()).toBe('/settings/appearance');
  await choose('back');
  await app.waitFor('text:Avery Example');
  expect(await browser()).toBe('/settings');
  // A page of the instance, over Me: the browser gets it, not the app.
  await link('/passkeys/add');
  await app.waitUntil(() => calls(app, 'apps.attach').length === 2);
  expect(await browser()).toBe('/passkeys/add');
  await choose('back');
  await app.waitFor('text:Avery Example');
  expect(calls(app, 'apps.close').at(-1)?.data).toEqual({ sessionId: 's2' });

  await choose('toggleSidebar');
  await app.waitFor('label:Show sidebar');
  expect(app.shows('label:Desk')).toBe(false);
  await choose('toggleSidebar');
  await app.waitFor('label:Hide sidebar');
});

test('opens an App in the browser from the menu, also one that failed or is looked for', async () => {
  const { network } = instance();
  let looking = false;
  const usual = network as Record<
    string,
    (request: StubRequest) => StubResponse
  >;
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 900,
    network: {
      ...usual,
      [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => ({
        ...usual[`POST ${ORIGIN}/*`](request),
        ...(looking && request.url.endsWith('/ListApps') && { delay: 5000 }),
      }),
    },
    host: pagesHost(
      {
        'hatch.host.apps.open': {
          error: { code: 'package_unavailable', message: '' },
        },
      },
      ['links', 'commands'],
    ),
  });
  const opened = () =>
    calls(app, 'url.open').map((call) => (call.data as { url: string }).url);
  const browser = async () => {
    const before = opened().length;
    await app.host.send('hatch.host.command', { command: 'openInBrowser' });
    await app.waitUntil(() => opened().length > before);
    return opened().at(-1)?.slice(ORIGIN.length);
  };
  await app.waitFor('label:Garden beds');
  await app.host.send('hatch.host.link.open', {
    path: '/app/seed-swap#beds/3',
  });
  await app.waitFor('text:Could not open Seed swap');
  expect(await browser()).toBe('/app/seed-swap#beds/3');
  looking = true;
  await app.host.send('hatch.host.link.open', { path: '/app/new-app#/3' });
  expect(await browser()).toBe('/app/new-app#/3');
  expect(app.shows('text:Could not open new-app')).toBe(false);
});

test('goes back from the page that covers a screen, not from the screen', async () => {
  const { network } = instance();
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 900,
    network,
    host: pagesHost({}, ['links', 'commands']),
  });
  const back = () => app.host.send('hatch.host.command', { command: 'back' });
  const closed = (count: number) =>
    app.waitUntil(() => calls(app, 'apps.close').length === count);
  await app.waitFor('label:Garden beds');
  await app.rightClick(BEDS_TILE);
  await app.press('label:App details');
  await app.waitFor('text:a1');
  await app.host.send('hatch.host.link.open', { path: '/passkeys/add' });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 1);
  await back();
  await closed(1);
  await app.waitFor('text:a1');
  await back();
  await app.waitUntil(() => !app.shows('text:a1'));

  await app.press('label:Me');
  await app.press('text:Appearance');
  await app.waitFor('text:Accent colour');
  await app.host.send('hatch.host.link.open', { path: '/passkeys/add' });
  await app.waitUntil(() => calls(app, 'apps.attach').length === 2);
  // Nor does it hide the sidebar the page covers.
  await app.host.send('hatch.host.command', { command: 'toggleSidebar' });
  await back();
  await closed(2);
  await app.waitFor('text:Accent colour');
  expect(app.shows('label:Hide sidebar')).toBe(true);
  // An App on screen, over the list.
  await app.press('label:Apps');
  await app.press('text:Seed swap');
  await app.waitUntil(() => calls(app, 'apps.attach').length === 3);
  await back();
  await app.waitFor('text:Garden desk');
  expect(app.shows('text:Seed swap')).toBe(true);
});

test('gives an App a theme and an accent of its own, and takes them back', async () => {
  const { network, state } = instance();
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 900,
    network,
    host: host(),
  });
  await app.waitFor('label:Garden beds');
  await app.rightClick(BEDS_TILE);
  await app.press('label:App details');
  await app.press('text:Theme');
  await app.waitFor('text:Theme of Garden desk');
  await app.press('text:Night garden');
  await app.waitUntil(() => state.appTheme === 'night-garden');
  expect(body(app, 'SetAppTheme')).toEqual({
    app: 'a1',
    theme: 'night-garden',
  });
  // The host reads it again, and the user's own theme stays.
  await app.waitUntil(() => posts(app, 'theme.changed').length === 1);
  expect(state.theme).toBe('paper');
  await app.press('text:Teal');
  await app.waitUntil(() => state.appAccent === 'teal');
  await app.waitFor('text:Night garden · Teal');
  await app.press('text:Look the same as Hatch');
  await app.waitUntil(() => state.appTheme === '');
  expect(body(app, 'ResetAppTheme')).toEqual({ app: 'a1' });
});
