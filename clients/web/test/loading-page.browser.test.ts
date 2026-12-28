/** What the page shows until the UI does: the way back to the classic UI only
 * when something is wrong, not on a line that is merely slow. */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import css from '../src/page.css?raw';
import type { EarlyFiles } from '../src/early-files';
import { loadingMarkup } from '../src/loading-page';
import { start } from '../src/start';

const TIMES = { slowMs: 100, stalledMs: 400, stuckMs: 1200, tickMs: 20 };
const FILES: EarlyFiles = {
  build: 'test',
  files: ['/api/platform-ui/nsh.wasm'],
  engine: [0],
  every: [],
  screens: {},
};
const words = (en: string) => ({ en, 'zh-CN': `${en} (zh)` });

let engine: ReadableStreamDefaultController<Uint8Array>;
let stop = () => {};
const style = document.createElement('style');
style.textContent = css;

const classic = () => page.getByRole('link', { name: 'Classic' });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const status = () => document.getElementById('status')!;

beforeEach(() => {
  localStorage.clear();
  document.documentElement.lang = 'en';
  document.head.append(style);
  document.body.innerHTML = `<div id="app"></div><div id="status"></div>${loadingMarkup(
    {
      slow: words('Still loading'),
      stalled: words('Nothing arrives'),
      failed: words('A file is missing'),
      stuck: words('It does not start'),
      again: words('Again'),
      classic: words('Classic'),
    },
  )}`;
  vi.stubGlobal('fetch', () =>
    Promise.resolve(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            engine = controller;
          },
        }),
      ),
    ),
  );
  stop = start(FILES, [], TIMES);
});

afterEach(() => {
  stop();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  style.remove();
});

async function deliver(ms: number) {
  for (let passed = 0; passed < ms; passed += 50) {
    engine.enqueue(new Uint8Array(8));
    await wait(50);
    expect(document.documentElement.dataset.loading).not.toBe('stalled');
  }
}

test('a slow line that delivers says so, and offers no other UI', async () => {
  await deliver(1000);
  await expect.element(page.getByText('Still loading').first()).toBeVisible();
  await expect.element(classic()).not.toBeInTheDocument();
});

test('a line that stands still offers the classic UI until bytes come again', async () => {
  await deliver(200);
  await expect.element(classic()).toBeVisible();
  await expect.element(page.getByText('Nothing arrives').first()).toBeVisible();
  await deliver(200);
  await expect.element(classic()).not.toBeInTheDocument();
});

test('a file that fails offers the classic UI at once, with the error', async () => {
  // As NSH's start script says it.
  status().className = 'failed';
  status().innerHTML =
    '<strong>This app could not be loaded.</strong><pre>nsh.wasm: HTTP 404</pre>';
  await expect.element(classic()).toBeVisible();
  await expect
    .element(page.getByText('A file is missing').first())
    .toBeVisible();
  await expect
    .element(page.getByText('nsh.wasm: HTTP 404').last())
    .toBeVisible();
});

test("a page whose own script fails offers it too: NSH's cannot say so", async () => {
  const fail = (src: string) => {
    const script = document.createElement('script');
    // Not run, only named.
    script.type = 'text/plain';
    script.src = src;
    document.body.append(script);
    script.dispatchEvent(new Event('error'));
  };
  fail('https://extension.example.test/x.js');
  await wait(100);
  await expect.element(classic()).not.toBeInTheDocument();
  fail('/api/platform-ui/nsh-start.js');
  await expect.element(classic()).toBeVisible();
});

test('a UI that has all its files and does not start says that', async () => {
  engine.close();
  await wait(TIMES.stalledMs + 200);
  await expect.element(classic()).not.toBeInTheDocument();
  await expect.element(classic()).toBeVisible();
  await expect
    .element(page.getByText('It does not start').first())
    .toBeVisible();
});

test('files that come to the frame of the UI count too', async () => {
  engine.close();
  const frame = document.createElement('iframe');
  document.body.append(frame);
  for (let i = 0; i < 8; i += 1) {
    const image = frame.contentDocument!.createElement('img');
    image.src = `/api/platform-ui/${i}.png`;
    frame.contentDocument!.body.append(image);
    await wait(TIMES.stuckMs / 5);
    expect(document.documentElement.dataset.loading).not.toBe('stuck');
  }
  await expect.element(classic()).toBeVisible();
});

test('a later visit follows files the browser has dropped as well', async () => {
  stop();
  localStorage.setItem(
    'hatch.web.loaded',
    JSON.stringify({ build: 'test', screens: [] }),
  );
  stop = start(
    { ...FILES, files: [...FILES.files, '/api/platform-ui/x.js'], every: [1] },
    [],
    TIMES,
  );
  engine.close();
  await wait(TIMES.stalledMs + 100);
  // `engine` is now the answer of the file asked for last.
  await deliver(TIMES.stuckMs + 300);
  await expect.element(classic()).not.toBeInTheDocument();
});

test('nothing of it is left once the UI runs', async () => {
  await expect.element(page.getByText('Still loading').first()).toBeVisible();
  status().hidden = true;
  await wait(TIMES.stuckMs + 200);
  expect(document.documentElement.dataset.loading).toBeUndefined();
  await expect.element(classic()).not.toBeInTheDocument();
});
