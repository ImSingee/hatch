/** What a page has and NSH's headless web has not (`web-page.tsx`): its
 * address, from the launch parameter `address`, and the few parts of
 * `window` the UI uses (`core/browser.ts`). */
import { UrlScheme, host } from 'nsh';
import type { Page } from '../core/browser';

const address = host.params.address as string;
/** Whether the browser asks before the page goes, as a call the test can
 * read. */
const asks = (type: string, asked: boolean) => {
  if (type === 'beforeunload')
    host.post('hatch.host.url.open', { url: address, asks: asked });
};
const page: Page = {
  addEventListener: (type) => asks(type, true),
  removeEventListener: (type) => asks(type, false),
  // Where the page goes, as a call the test can read.
  location: {
    href: address,
    assign: (url) => host.post('hatch.host.url.open', { url }),
    reload: () => undefined,
  },
  open: (url, target) => {
    host.post('hatch.host.url.open', { url, target });
    return {};
  },
  navigator: {
    clipboard: {
      writeText: (text) => {
        host.post('hatch.host.url.open', { copied: text });
        return Promise.resolve();
      },
    },
  },
  // Copying without the clipboard above is all that makes elements.
  document: { getElementById: () => null } as unknown as Page['document'],
  fetch: () => Promise.reject(new Error('No network of its own.')),
  AbortController,
  localStorage: { getItem: () => null, setItem: () => undefined },
};
// Around the frame the UI's code runs in.
Object.assign(globalThis, { parent: page });
UrlScheme.setUrl(address);
// What the UI writes into it, as a call the test can read.
const { setUrl } = UrlScheme;
UrlScheme.setUrl = (url, options) => {
  host.post('hatch.host.url.open', { url, ...options });
  return setUrl(url, options);
};

// A step of the browser through its history, as NSH tells of one: `step`
// says where to.
const moved = new Set<(event: { url: string }) => void>();
const { on } = UrlScheme;
UrlScheme.on = ((
  event: 'change',
  listener: (event: { url: string }) => void,
) => {
  if (event === 'change') moved.add(listener);
  return on(event, listener);
}) as typeof on;
host.on('dev.page.step', (data) => {
  const { url } = data as { url: string };
  // Not within an event's batch, as in the browser.
  setTimeout(() => {
    setUrl(url);
    for (const listener of moved) listener({ url });
  });
});
