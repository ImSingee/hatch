import { expect, it, vi } from 'vitest';
import { browserOf } from '../app/core/browser';
import type { Page } from '../app/core/browser';

const files = {
  chunks: { 'Chat.js': '/files/app.1.js' },
  sides: { nsh_part_text_view: { url: '/files/nsh-text-view.2.wasm' } },
};

const none = () => undefined;

function page(fetch: Page['fetch'], more: Partial<Page> = {}) {
  return browserOf({
    location: { href: '/', assign: none, reload: none },
    localStorage: { getItem: () => null, setItem: none },
    addEventListener: none,
    removeEventListener: none,
    document: {
      getElementById: (id) =>
        id === 'nsh-app' ? { textContent: JSON.stringify(files) } : null,
    },
    fetch,
    AbortController,
    navigator: {},
    ...more,
  } as Page);
}

it('tells a page whose files are gone from one without a connection', async () => {
  const gone = (missing: string | null) =>
    page(async (url) => ({ status: url === missing ? 404 : 200 }));
  expect(await gone('/files/app.1.js').isOutdated()).toBe(true);
  expect(await gone('/files/nsh-text-view.2.wasm').isOutdated()).toBe(true);
  expect(await gone(null).isOutdated()).toBe(false);
  const offline = page(() => Promise.reject(new TypeError('Failed to fetch')));
  expect(await offline.isOutdated()).toBe(false);
});

it('tells it without waiting for a file that gets no answer', async () => {
  const stalled = new Promise<never>(() => undefined);
  const signals: AbortSignal[] = [];
  const instance = (answers: Record<string, Promise<{ status: number }>>) =>
    page((url, { signal }) => {
      signals.push(signal as AbortSignal);
      return answers[url] ?? stalled;
    });
  const gone = Promise.resolve({ status: 404 });
  const lost = Promise.reject(new TypeError('Failed to fetch'));
  const part = '/files/nsh-text-view.2.wasm';
  expect(await instance({ [part]: gone }).isOutdated()).toBe(true);
  expect(
    await instance({ '/files/app.1.js': lost, [part]: gone }).isOutdated(),
  ).toBe(true);

  vi.useFakeTimers();
  try {
    const answer = instance({}).isOutdated();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await answer).toBe(false);
  } finally {
    vi.useRealTimers();
  }
  // What is still under way would keep the connections from the next try.
  expect(signals).toHaveLength(6);
  expect(signals.every(({ aborted }) => aborted)).toBe(true);
});

it('copies where the browser has no clipboard, as over plain HTTP', async () => {
  const copied: string[] = [];
  const over = (allowed: boolean) => {
    let field = { value: '' };
    return page(() => Promise.reject(new Error('unused')), {
      document: {
        getElementById: () => null,
        createElement: () => {
          field = { value: '', style: {}, select: none, remove: none } as never;
          return field as never;
        },
        body: { append: none },
        execCommand: () => {
          if (allowed) copied.push(field.value);
          return allowed;
        },
      },
    });
  };
  await over(true).copy('0123abc');
  expect(copied).toEqual(['0123abc']);
  await expect(over(false).copy('0123abc')).rejects.toThrow('not copied');
});

it('has the browser ask before the page goes, for as long as it is asked to', () => {
  const page = new EventTarget();
  const { askBeforeLeaving } = browserOf(page as unknown as Page);
  const asks = () =>
    !page.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const stop = askBeforeLeaving();
  expect(asks()).toBe(true);
  stop();
  expect(asks()).toBe(false);
});
