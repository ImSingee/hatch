/**
 * The central server's announcements in the built-in bundle (`main.tsx`) on
 * a host that plays contract 1.9: the strip above the picker and above the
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
  // It covers the top inset, and the page below keeps no second one.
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
  // The bottom bar stays at the bottom.
  const bar = app.layout('label:Desk')!;
  expect(bar.y + bar.height).toBeLessThanOrEqual(844 - 34);
});

test("follows the UI's language", async () => {
  const app = await start('picker', { locale: 'zh-CN' });
  await app.host.send(CHANGED, { announcements: [SECURITY] });
  await app.waitFor('label:请立即更新 Hatch');
  await app.press('label:请立即更新 Hatch');
  await app.waitFor('text:获取更新');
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
  // The page's own margin, as without the controls.
  expect(app.layout('text:Instances')!.x).toBeLessThan(66);
});
