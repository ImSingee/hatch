/**
 * An App's page opened on its own loads itself again when the platform
 * refuses its deployment: once, and not under the user's hands.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

type Field = { tagName: string; value: string; isContentEditable: boolean };

function page(options: { framed?: boolean } = {}) {
  const reload = vi.fn<() => void>();
  const kept = new Map<string, string>();
  const self: Record<string, unknown> = { location: { reload } };
  self.parent = options.framed ? {} : self;
  const doc = Object.assign(new EventTarget(), {
    activeElement: null as Field | null,
  });
  vi.stubGlobal('window', self);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  });
  return { reload, doc };
}

/** The module as a freshly loaded page has it. */
async function loaded() {
  vi.resetModules();
  return import('../../../../sdk-internal/app/src/data-stale');
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('reloads once, however often a page that stays stale is refused', async () => {
  const { reload } = page();
  (await loaded()).reloadStalePage('deployment-v1');
  expect(reload).toHaveBeenCalledOnce();
  const again = await loaded();
  again.reloadStalePage('deployment-v1');
  again.reloadStalePage('deployment-v1');
  expect(reload).toHaveBeenCalledOnce();
  // The next deploy is another matter.
  again.reloadStalePage('deployment-v2');
  expect(reload).toHaveBeenCalledTimes(2);
});

it('waits until the user has left the field they write in', async () => {
  const { reload, doc } = page();
  doc.activeElement = {
    tagName: 'TEXTAREA',
    value: 'Half a sentence',
    isContentEditable: false,
  };
  (await loaded()).reloadStalePage('deployment-v1');
  expect(reload).not.toHaveBeenCalled();
  doc.activeElement = null;
  doc.dispatchEvent(new Event('focusout'));
  await vi.advanceTimersByTimeAsync(0);
  expect(reload).toHaveBeenCalledOnce();
});

it('leaves an App in a window of Hatch to that window', async () => {
  const { reload } = page({ framed: true });
  (await loaded()).reloadStalePage('deployment-v1');
  expect(reload).not.toHaveBeenCalled();
});
