/**
 * `native.supports(id)` in `@hatch/app/native`: true only where the running
 * shell offers the capability and the App holds the grant; a call to a
 * capability that is not supported fails with NSH's
 * `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM` without reaching the shell.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const call = vi.hoisted(() =>
  vi.fn<(name: string, args?: unknown) => Promise<unknown>>(),
);

vi.mock('nsh', () => ({
  host: { params: {}, call, on: vi.fn<() => () => void>() },
  setTheme: vi.fn<() => void>(),
}));

async function load() {
  vi.resetModules();
  return import('../../../../sdk-internal/app/src/native');
}

/** A shell answering `supports` with `answer`, other calls with ok. */
function shell(answer: object | Error) {
  call.mockImplementation(async (name) => {
    if (name === 'hatch.native.supports') {
      if (answer instanceof Error) throw answer;
      return { ok: true, ...answer };
    }
    return { ok: true, name };
  });
}

beforeEach(() => call.mockReset());

describe('native capabilities in @hatch/app', () => {
  it('supports what the shell offers and the App holds, once asked', async () => {
    shell({
      capabilities: ['health'],
      offered: ['health', 'alarm'],
      granted: ['health', 'widget'],
      catalogVersion: 1,
    });
    const { native, nativeSupport, nativeSupports } = await load();
    expect(await native.supports('health')).toBe(true);
    expect(await native.supports('alarm')).toBe(false);
    expect(await native.supports('widget')).toBe(false);
    expect(await nativeSupports()).toEqual(['health']);
    expect(await nativeSupport()).toEqual({
      capabilities: ['health'],
      offered: ['health', 'alarm'],
      granted: ['health', 'widget'],
      catalogVersion: 1,
      device: [],
    });
    // The answer is fixed while the App runs.
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('supports nothing on the web or a shell from before grants', async () => {
    shell({ capabilities: [] });
    let loaded = await load();
    expect(await loaded.native.supports('health')).toBe(false);
    expect((await loaded.nativeSupport()).catalogVersion).toBeNull();
    shell(Object.assign(new Error('no host'), { code: 'ERR_NSH_HOST_ERROR' }));
    loaded = await load();
    expect(await loaded.native.supports('health')).toBe(false);
    // A failed answer is not kept: the next check asks the shell again.
    shell({ capabilities: ['health'] });
    expect(await loaded.native.supports('health')).toBe(true);
  });

  it('refuses an unsupported capability without calling the shell', async () => {
    shell({ capabilities: ['health'] });
    const { native } = await load();
    await expect(native.call('widget', 'reload')).rejects.toMatchObject({
      code: 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM',
    });
    expect(call.mock.calls.map(([name]) => name)).toEqual([
      'hatch.native.supports',
    ]);
    await expect(native.call('health', 'read', { a: 1 })).resolves.toEqual({
      ok: true,
      name: 'hatch.native.health.read',
    });
  });

  it('reports only a call NSH or the shell refused as unavailable', async () => {
    const { native } = await load();
    for (const code of [
      'ERR_ACCESS_DENIED',
      'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM',
    ]) {
      call.mockImplementation(async (name) => {
        if (name === 'hatch.native.supports')
          return { ok: true, capabilities: ['health'] };
        throw Object.assign(new Error('refused'), { code });
      });
      await expect(native.call('health', 'read')).rejects.toMatchObject({
        code: 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM',
      });
    }
    // A mistyped method or the handler's own failure is the App's to see.
    for (const code of ['unimplemented', 'ERR_NSH_HOST_ERROR']) {
      call.mockImplementation(async (name) => {
        if (name === 'hatch.native.supports')
          return { ok: true, capabilities: ['health'] };
        throw Object.assign(new Error('failed'), { code });
      });
      await expect(native.call('health', 'raed')).rejects.toMatchObject({
        code,
      });
    }
    call.mockImplementation(async (name) =>
      name === 'hatch.native.supports'
        ? { ok: true, capabilities: ['health'] }
        : { ok: false, code: 'invalid_argument', message: 'bad' },
    );
    await expect(native.call('health', 'read')).rejects.toMatchObject({
      code: 'invalid_argument',
    });
  });
});
