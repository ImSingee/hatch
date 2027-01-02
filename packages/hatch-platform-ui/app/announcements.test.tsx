/**
 * The central server's announcements in the built-in bundle (`main.tsx`) on
 * a host with `announcements`: the strip above the picker and above the
 * signed-in screens, what it opens, which links open, that it goes only
 * when the host says so, and that the screens below it keep their place and
 * their distance from the top of the window.
 */
import { expect, open, test } from 'nsh/test';
import type { App, OpenOptions } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';
const CHANGED = 'hatch.host.announcements.changed';

const SECURITY = {
  id: 'security',
  severity: 'critical',
  title: { en: 'Update Hatch now', 'zh-CN': '请立即更新 Hatch' },
  body: {
    en: 'This version has **a problem**. [What happened](https://news.example.test/what), [settings](hatch://me).',
    'zh-CN': '这个版本**有问题**。',
  },
  actions: [
    {
      label: { en: 'Get the update', 'zh-CN': '获取更新' },
      url: 'https://news.example.test/update',
    },
    { label: { en: 'Run it' }, url: 'hatch://app/seed-swap' },
  ],
};
const MAINTENANCE = {
  id: 'support',
  severity: 'important',
  title: { en: 'Support for iOS 16 ends' },
  body: { en: 'On 1 March.' },
  actions: [],
};

function host(kind: 'picker' | 'signed-in'): OpenOptions['host'] {
  return {
    handlers: {
      'hatch.host.hello': {
        contract: { min: 1, max: 1 },
        host: { name: 'Hatch', version: '0.1.0', platform: 'ios' },
        capabilities: [
          'url.open',
          'announcements',
          ...(kind === 'picker' ? ['instances'] : []),
        ],
      },
      'hatch.host.session.get':
        kind === 'picker'
          ? null
          : {
              origin: ORIGIN,
              token: 'test-token',
              user: { id: 'u1', name: 'Avery', email: null },
            },
      'hatch.host.session.expired': null,
      'hatch.host.url.open': { opened: true },
      'hatch.host.instances.list': {
        instances: [{ origin: ORIGIN, user: null }],
        current: null,
      },
    },
  };
}

const opened = (app: App) =>
  app.host
    .calls()
    .filter((call) => call.name === 'hatch.host.url.open')
    .map((call) => call.data);

async function start(
  kind: 'picker' | 'signed-in',
  options: Partial<OpenOptions> = {},
): Promise<App> {
  return open('./main.tsx', {
    platform: 'ios',
    width: 390,
    height: 844,
    safeArea: { top: 47, bottom: 34 },
    host: host(kind),
    ...options,
  });
}

test('shows in the picker, opens its text and web links only, and goes when the host withdraws it', async () => {
  const app = await start('picker');
  await app.waitFor('text:hatch.example.test');
  expect(app.shows('label:Update Hatch now')).toBe(false);
  const before = app.layout('text:hatch.example.test')!.y;

  await app.host.send(CHANGED, { announcements: [SECURITY] });
  await app.waitFor('label:Update Hatch now');
  // It covers the top inset the page kept clear of, and the page starts where
  // it ends.
  const strip = app.layout('label:Update Hatch now')!;
  expect(strip.y).toBe(47);
  expect(app.layout('text:hatch.example.test')!.y - before).toBe(strip.height);

  await app.press('label:Update Hatch now');
  await app.waitFor('text:Get the update');
  // The host is asked for web pages only.
  expect(app.shows('text:Run it')).toBe(false);
  await app.press('text:Get the update');
  await app.press('text:What happened');
  await app.press('text:settings');
  expect(opened(app)).toEqual([
    { url: 'https://news.example.test/update', mode: 'browser' },
    { url: 'https://news.example.test/what', mode: 'browser' },
  ]);
  // Closing the text does not dismiss the announcement.
  await app.press('text:Cancel');
  await app.waitUntil(() => !app.shows('text:Get the update'));
  expect(app.shows('label:Update Hatch now')).toBe(true);

  // Withdrawn while it is open: the text goes with it, and the next one
  // does not open on its own.
  await app.press('label:Update Hatch now');
  await app.waitFor('text:Get the update');
  await app.host.send(CHANGED, { announcements: [] });
  await app.waitUntil(() => !app.shows('text:Get the update'));
  expect(app.shows('label:Update Hatch now')).toBe(false);
  expect(app.layout('text:hatch.example.test')!.y).toBe(before);
  await app.host.send(CHANGED, { announcements: [MAINTENANCE] });
  await app.waitFor('label:Support for iOS 16 ends');
  expect(app.shows('text:On 1 March.')).toBe(false);
});

test('says so when no host is there to open a link', async () => {
  let asked = 0;
  let fail = () => {};
  const app = await start('picker', {
    host: {
      handlers: {
        ...host('picker')?.handlers,
        // Never answers; the second time once an announcement is there.
        'hatch.host.session.get': () => {
          if (++asked === 1) throw new Error('no');
          return new Promise((_, reject) => {
            fail = () => reject(new Error('no'));
          });
        },
      },
    },
  });
  // Neither resolves before the host has answered.
  const retried = app.press('label:Try again');
  const until = async (done: () => boolean) => {
    while (!done()) await new Promise((next) => setTimeout(next, 5));
  };
  await until(() => asked === 2);
  const sent = app.host.send(CHANGED, { announcements: [SECURITY] });
  await until(() => app.shows('label:Update Hatch now'));
  fail();
  await Promise.all([retried, sent]);
  await app.waitFor('text:Could not start');
  await app.press('label:Update Hatch now');
  await app.waitFor('text:Get the update');
  await app.press('text:Get the update');
  await app.waitFor('text:Could not open the link');
  expect(opened(app)).toEqual([]);
});

// A page that reached under the strip would lose its top there on iOS: in a
// native navigation stack the inset is only what still overlaps the page.
test('starts the page below the strip, which has covered the inset', async () => {
  const options = host('picker')!;
  const hello = options.handlers!['hatch.host.hello'] as {
    capabilities: string[];
  };
  hello.capabilities = ['announcements'];
  const app = await start('picker', { platform: 'windows', host: options });
  await app.waitFor('text:Signed out');
  // This look's page scrolls from its very top, and keeps the inset inside.
  const page = () => app.layout('label:Signed out')!.y;
  const text = () => app.layout('text:Signed out')!.y;
  const [top, before] = [page(), text()];
  expect(top).toBe(0);
  await app.host.send(CHANGED, { announcements: [SECURITY] });
  await app.waitFor('label:Update Hatch now');
  const strip = app.layout('label:Update Hatch now')!;
  expect(page()).toBe(strip.y + strip.height);
  expect(text() - before).toBe(strip.height);
});

test('shows above the signed-in screens, which stay as they were', async () => {
  const app = await start('signed-in');
  await app.waitFor('label:Me');
  await app.press('label:Me');
  await app.waitFor('text:Avery');
  await app.host.send(CHANGED, { announcements: [SECURITY, MAINTENANCE] });
  await app.waitFor('label:Update Hatch now (and 1 more)');
  expect(app.shows('text:Avery')).toBe(true);
  await app.press('label:Update Hatch now (and 1 more)');
  await app.waitFor('text:On 1 March.');
  // The bottom bar stays at the bottom: over the home indicator, as low as
  // the system's own floating tab bar.
  const bar = app.layout('label:Home')!;
  expect(bar.y + bar.height).toBeLessThanOrEqual(844 - 21);
  expect(bar.y + bar.height).toBeGreaterThan(844 - 40);
});

test("follows the UI's language", async () => {
  const app = await start('picker', { locale: 'zh-CN' });
  await app.host.send(CHANGED, { announcements: [SECURITY] });
  await app.waitFor('label:请立即更新 Hatch');
  await app.press('label:请立即更新 Hatch');
  await app.waitFor('text:获取更新');
});

test('speaks the language the signed-in user picked, over the device one', async () => {
  const app = await start('signed-in', {
    network: {
      [`POST ${ORIGIN}/*`]: ({ url }) =>
        url.endsWith('/GetInterfacePreferences')
          ? { body: { preferences: { language: 'zh-CN' } } }
          : { status: 501, body: { code: 'unimplemented' } },
    },
  });
  await app.host.send(CHANGED, { announcements: [SECURITY] });
  await app.waitFor('label:请立即更新 Hatch');
  // Signed out, it follows the device again.
  await app.host.send('hatch.host.session.changed', null);
  await app.waitFor('label:Update Hatch now');
});

test('takes the first of the preferred languages it has', async () => {
  const app = await start('picker', {
    locale: 'fr-FR',
    localeSettings: { languages: ['fr-FR', 'zh-Hans-CN', 'en-US'] },
  });
  await app.host.send(CHANGED, { announcements: [SECURITY] });
  await app.waitFor('label:请立即更新 Hatch');
});

test("starts after an iPad window's controls, and the page below needs no room for them", async () => {
  const app = await start('picker', {
    width: 600,
    height: 950,
    safeArea: { top: 10, bottom: 10, left: 66 },
    reservedRegions: [
      {
        kind: 'occlusion',
        bounds: { origin: { x: 21, y: 21 }, size: { width: 41, height: 22 } },
      },
    ],
  });
  await app.host.send(CHANGED, { announcements: [SECURITY] });
  await app.waitFor('label:Update Hatch now');
  const strip = app.layout('label:Update Hatch now')!;
  expect(strip.x).toBeGreaterThanOrEqual(66);
  expect(strip.y + strip.height).toBeGreaterThanOrEqual(43);
  // The page's own margin and its place under the strip, as in a window
  // without the controls.
  const plain = await start('picker', {
    width: 600,
    height: 950,
    safeArea: { top: 10, bottom: 10 },
  });
  await plain.host.send(CHANGED, { announcements: [SECURITY] });
  await plain.waitFor('label:Update Hatch now');
  const other = plain.layout('label:Update Hatch now')!;
  const title = app.layout('text:Instances')!;
  const plainTitle = plain.layout('text:Instances')!;
  expect(title.x).toBe(plainTitle.x);
  expect(title.y - (strip.y + strip.height)).toBe(
    plainTitle.y - (other.y + other.height),
  );
});

test('draws none on a host that does not list the capability', async () => {
  const options = host('picker')!;
  const hello = options.handlers!['hatch.host.hello'] as {
    capabilities: string[];
  };
  hello.capabilities = hello.capabilities.filter(
    (name) => name !== 'announcements',
  );
  const app = await start('picker', { host: options });
  await app.waitFor('text:hatch.example.test');
  const before = app.layout('text:hatch.example.test')!;
  await app.host.send(CHANGED, { announcements: [SECURITY] });
  await app.wait(300);
  expect(app.shows('label:Update Hatch now')).toBe(false);
  expect(app.layout('text:hatch.example.test')!).toEqual(before);
});

/** Opens the sheet on `announcements` in the picker. */
async function reading(announcements: readonly unknown[]): Promise<App> {
  const app = await start('picker');
  await app.host.send(CHANGED, { announcements });
  await app.waitFor('text:/^Update Hatch now/');
  await app.press('text:/^Update Hatch now/');
  await app.waitFor('text:Cancel');
  return app;
}
const announced = (en: string) => ({ ...SECURITY, body: { en } });

test('scrolls to the last link of a long text, above the home indicator', async () => {
  const app = await reading([
    announced(
      Array.from(
        { length: 40 },
        (_, at) => `Paragraph ${at + 1} says what happened and what to do.`,
      ).join('\n\n'),
    ),
  ]);
  await app.scroll('text:Paragraph 1 says what happened and what to do.', 9999);
  const button = app.layout('label:Get the update')!;
  expect(button.y + button.height).toBeLessThanOrEqual(844 - 34);
  await app.press('label:Get the update');
  expect(opened(app)).toEqual([
    { url: 'https://news.example.test/update', mode: 'browser' },
  ]);
});

test('scrolls through eight announcements', async () => {
  const app = await reading(
    Array.from({ length: 8 }, (_, at) => ({
      ...SECURITY,
      id: `a${at}`,
      body: { en: `Text ${at + 1}, **with** a few words.\n\nAnd some more.` },
      actions: [
        {
          label: { en: `Read ${at + 1}` },
          url: `https://news.example.test/${at + 1}`,
        },
      ],
    })),
  );
  await app.scroll('label:Read 1', 9999);
  await app.press('label:Read 8');
  expect(opened(app)).toEqual([
    { url: 'https://news.example.test/8', mode: 'browser' },
  ]);
});

test('draws every body the protocol allows, or its source, and never nothing', async () => {
  const bodies: Record<string, { body: string; shows: string }> = {
    'a long paragraph': {
      body: `Start ${'word '.repeat(1_000)}end.`,
      shows: 'Start word',
    },
    'a long heading': {
      body: `# Head ${'word '.repeat(80)}\n\nText.`,
      shows: 'Head word',
    },
    'a list of five levels': {
      body: [0, 1, 2, 3, 4]
        .map((level) => `${'  '.repeat(level)}- Level ${level + 1}`)
        .join('\n'),
      shows: 'Level 5',
    },
    'many blocks': {
      body: Array.from({ length: 300 }, (_, at) => `Line ${at + 1}.`).join(
        '\n\n',
      ),
      shows: 'Line 300.',
    },
    'a long code block': {
      body: `\`\`\`\n${'code();\n'.repeat(700)}last();\n\`\`\``,
      shows: 'last();',
    },
    'the largest body': { body: `Top ${'a'.repeat(16_380)}`, shows: 'Top aaa' },
    'code in a footnote': {
      body: 'Read this[^n].\n\n[^n]: Note.\n\n    ```\n    Keep this warning.\n    ```',
      shows: 'Keep this warning.',
    },
    // Nothing of these can be drawn: their source shows.
    'quotes nested past drawing': {
      body: `${'>'.repeat(9_000)} Deep`,
      shows: '>>>>',
    },
    'a definition alone': {
      body: '[news]: https://news.example.test/',
      shows: '[news]: https://news.example.test/',
    },
    'a rule alone': { body: '***', shows: '***' },
    // The platform's reader fails on this one.
    'a comment left open between two kinds of list': {
      body: '- > <!-- old\n1. Update now',
      shows: '1. Update now',
    },
  };
  for (const [name, { body, shows }] of Object.entries(bodies)) {
    const app = await reading([announced(body)]);
    const drawn = app.texts().some((text) => text.includes(shows));
    if (!drawn) throw new Error(`${name} is not drawn`);
  }
}, 120_000);

test('puts each level of a list on a line of its own, further in', async () => {
  const app = await reading([
    announced('- One\n  - Two\n    - Three\n\n> Quoted\n>\n> - Inside'),
  ]);
  const place = (text: string) => app.layout(`text:${text}`)!;
  const levels = ['One', 'Two', 'Three'].map(place);
  for (const at of [1, 2]) {
    expect(levels[at].y).toBeGreaterThan(levels[at - 1].y);
    expect(levels[at].x).toBeGreaterThan(levels[at - 1].x);
  }
  expect(place('Inside').y).toBeGreaterThan(place('Quoted').y);
});

test('shows the whole label of an action', async () => {
  const label =
    'Read how to move your data to the new version before the first of March';
  const app = await reading([
    {
      ...SECURITY,
      actions: [
        { label: { en: 'Go' }, url: 'https://news.example.test/go' },
        { label: { en: label }, url: 'https://news.example.test/move' },
      ],
    },
  ]);
  const text = app.layout(`text:${label}`)!;
  const button = app.layout(`label:${label}`)!;
  expect(text.x).toBeGreaterThan(button.x);
  expect(text.x + text.width).toBeLessThan(button.x + button.width);
  // Two lines, in a taller button.
  expect(button.height).toBeGreaterThan(app.layout('label:Go')!.height);
  expect(text.height).toBeGreaterThan(app.layout('text:Go')!.height);
  expect(text.y).toBeGreaterThan(button.y);
  expect(text.y + text.height).toBeLessThan(button.y + button.height);
});
