import { expect, test, vi } from 'vitest';

/** The pages come from `vitest.config.ts`. */
test("the browser's Back works after React handed a link over to NSH", async () => {
  const frame = document.createElement('iframe');
  frame.src = '/agent/handover-1';
  document.body.append(frame);
  const win = () =>
    frame.contentWindow as Window & { follow?: (href: string) => boolean };
  /** The document that shows, whatever the address says. */
  const shows = (title: string, path: string) =>
    vi.waitFor(() => {
      expect(win().document.title).toBe(title);
      expect(win().location.pathname).toBe(path);
    });
  try {
    await shows('NSH', '/agent/handover-1');
    win().location.assign('/settings/handover');
    await shows('React', '/settings/handover');
    await vi.waitFor(() => expect(win().follow).toBeDefined());
    // Another page of React's stays in its router.
    expect(win().follow!('/settings/handover-2')).toBe(false);
    expect(win().follow!('/agent/handover-3')).toBe(true);
    await shows('NSH', '/agent/handover-3');
    win().history.back();
    await shows('React', '/settings/handover-2');
    win().history.go(-2);
    await shows('NSH', '/agent/handover-1');
  } finally {
    frame.remove();
  }
});
