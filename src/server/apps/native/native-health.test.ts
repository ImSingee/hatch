/** What `health.status()` says where the App cannot use health data. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const call = vi.fn<(name: string, args: unknown) => Promise<unknown>>();

vi.mock('nsh', () => ({
  host: {
    call: (name: string, args: unknown) => call(name, args),
    on: vi.fn<() => () => void>(),
  },
  setTheme: vi.fn<() => void>(),
}));

beforeEach(() => {
  call.mockReset();
  // The SDK keeps the shell's answer while the App runs.
  vi.resetModules();
});

describe('health.status', () => {
  it.each([
    ['no shell has it', { offered: [], granted: ['health'] }],
    ['the App was not granted it', { offered: ['health'], granted: [] }],
    ['neither', { offered: [], granted: [] }],
  ])('names the reason: %s', async (_, support) => {
    call.mockResolvedValue({ ok: true, capabilities: [], ...support });
    const { health } =
      await import('../../../../sdk-internal/app/src/native-health');
    expect(await health.status()).toEqual({
      available: false,
      reason: support.offered.length ? 'not-granted' : 'unsupported-device',
      consent: false,
      read: {},
      write: {},
    });
    expect(call.mock.calls.map(([name]) => name)).toEqual([
      'hatch.native.supports',
    ]);
  });
});
