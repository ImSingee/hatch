import { expect, it } from 'vitest';
import { browserOf } from '../app/core/browser';
import type { Page } from '../app/core/browser';

const files = {
  chunks: { 'Chat.js': '/files/app.1.js' },
  sides: { nsh_part_text_view: { url: '/files/nsh-text-view.2.wasm' } },
};

const none = () => undefined;

function page(fetch: Page['fetch']) {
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
  });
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
