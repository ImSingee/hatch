/** `device` of `@hatch/app/native`, against a client that answers by hand. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { call, listeners } = vi.hoisted(() => ({
  call: vi.fn<(name: string, args: never, options?: object) => unknown>(),
  listeners: new Map<string, (payload: unknown) => void>(),
}));

vi.mock('nsh', () => ({
  host: {
    params: {},
    call: async (...args: [string, never, object?]) => call(...args),
    on: (event: string, listener: (payload: unknown) => void) => {
      listeners.set(event, listener);
      return () => undefined;
    },
  },
  setTheme: () => undefined,
}));

const load = async () => {
  vi.resetModules();
  return (await import('../../../../sdk-internal/app/src/native')).device;
};

const FILE = { id: 'f1', name: 'a b.csv', size: 3, type: 'text/csv' };
const ok = { ok: true, status: 201, type: 'application/json', body: '{"a":1}' };

/** The calls so far of one name, by their arguments. */
const sent = (name: string) =>
  call.mock.calls.filter(([of]) => of === name).map(([, args]) => args);

beforeEach(() => {
  call.mockReset();
});

describe('device', () => {
  it('sends a picked file and tells how far it is', async () => {
    const device = await load();
    let answer: (said: object) => void = () => {};
    call.mockImplementation((name) =>
      name === 'hatch.files.pick'
        ? { ok: true, files: [FILE] }
        : new Promise<object>((resolve) => (answer = resolve)),
    );
    const [file] = await device.pickFiles({ types: ['.csv'] });
    const told: number[][] = [];
    const upload = file.upload('/rows/日 1?name=a b', {
      onProgress: (...at) => told.push(at),
    });
    await vi.waitFor(() => expect(sent('hatch.files.upload')).toHaveLength(1));
    const { transfer, ...args } = sent('hatch.files.upload')[0] as {
      transfer: string;
    };
    expect(args).toEqual({
      id: 'f1',
      path: '/rows/%E6%97%A5%201?name=a%20b',
      method: 'POST',
    });
    // The user or a slow network may take longer than a host call has.
    expect(call.mock.lastCall![2]).toEqual({ timeout: 0 });
    const progress = listeners.get('hatch.files.progress')!;
    progress({ transfer, sent: 1, total: 3 });
    progress({ transfer: 'another', sent: 2, total: 3 });
    answer(ok);
    const { status, json } = await upload;
    expect([status, json(), told]).toEqual([201, { a: 1 }, [[1, 3]]]);
  });

  it('rejects with what the backend said when it refused', async () => {
    const device = await load();
    call.mockImplementation((name) =>
      name === 'hatch.files.pick'
        ? { ok: true, files: [FILE] }
        : { ok: true, status: 413, type: 'text/plain', body: 'Too large' },
    );
    const [file] = await device.pickFiles();
    const refused = { code: 'refused', status: 413, body: 'Too large' };
    await expect(file.upload('/a')).rejects.toMatchObject(refused);
    await expect(device.saveFile({ path: '/a' })).rejects.toMatchObject(
      refused,
    );
  });

  it('runs three uploads and one save at a time, and a cancel ends one', async () => {
    const device = await load();
    const open: ((answer: object) => void)[] = [];
    call.mockImplementation((name) => {
      if (name === 'hatch.files.pick') return { ok: true, files: [FILE] };
      if (name === 'hatch.files.cancel') {
        open[0]({ ok: false, code: 'cancelled', message: '' });
        return { ok: true };
      }
      return new Promise((resolve) => open.push(resolve));
    });
    const [file] = await device.pickFiles();
    const first = new AbortController();
    const waits = new AbortController();
    const all = [first, waits, undefined, undefined, undefined].map(
      (abort, index) =>
        file.upload(`/${index}`, { signal: abort?.signal }).catch(String),
    );
    // The fifth is not wanted any more before its turn.
    const late = new AbortController();
    const never = file.upload('/never', { signal: late.signal }).catch(String);
    await vi.waitFor(() => expect(open).toHaveLength(3));
    late.abort('changed my mind');
    expect(await never).toBe('changed my mind');
    first.abort('no');
    expect(await all[0]).toBe('no');
    await vi.waitFor(() => expect(open).toHaveLength(4));
    for (const answer of open) answer(ok);
    await vi.waitFor(() => expect(open).toHaveLength(5));
    open[4](ok);
    await Promise.all(all);
    expect(
      sent('hatch.files.upload').map(({ path }: { path: string }) => path),
    ).toEqual(['/0', '/1', '/2', '/3', '/4']);

    open.length = 0;
    const saves = ['/a', '/b'].map((path) => device.saveFile({ path }));
    await vi.waitFor(() => expect(open).toHaveLength(1));
    open[0]({ ok: true, result: 'cancelled' });
    expect(await saves[0]).toBe('cancelled');
    await vi.waitFor(() => expect(open).toHaveLength(2));
    open[1]({ ok: true, result: 'saved' });
    expect(await saves[1]).toBe('saved');
  });

  it('hands over what the App made, and too much of it before it is copied', async () => {
    const device = await load();
    call.mockReturnValue({ ok: true, result: 'saved' });
    await device.saveFile({ name: 'a.txt', content: 'é', type: 'text/plain' });
    expect(sent('hatch.files.save')).toMatchObject([
      { name: 'a.txt', type: 'text/plain', content: 'w6k=' },
    ]);
    const content = new Uint8Array(8 * 1024 * 1024 + 1);
    await expect(device.saveFile({ name: 'a', content })).rejects.toMatchObject(
      { code: 'too_large' },
    );
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('opens an address the way every client takes it', async () => {
    const device = await load();
    call.mockReturnValue({ ok: true });
    await device.openLink('https://例え.jp/日 記');
    await device.openLink('tel:+49 30');
    expect(sent('hatch.links.open')).toEqual([
      { url: 'https://xn--r8jz45g.jp/%E6%97%A5%20%E8%A8%98' },
      { url: 'tel:+49%2030' },
    ]);
    await expect(device.openLink('example.com')).rejects.toMatchObject({
      code: 'invalid_argument',
    });
  });

  it('shares a text, a link and any file it has', async () => {
    const device = await load();
    call.mockImplementation((name) =>
      name === 'hatch.files.pick' ? { ok: true, files: [FILE] } : { ok: true },
    );
    const [file] = await device.pickFiles();
    await device.share({ text: 'Beds', url: 'https://例え.jp/日' });
    await device.shareFile(file);
    // An App that keeps more about a file copies it.
    await device.shareFile({ ...file, status: 'new' } as typeof file);
    await device.shareFile({ path: '/日.pdf', name: 'b.pdf' });
    await device.shareFile({ name: 'a.txt', content: 'é' });
    const transfer = expect.stringMatching(/^t\d+$/) as string;
    expect(sent('hatch.share.open')).toEqual([
      { text: 'Beds', url: 'https://xn--r8jz45g.jp/%E6%97%A5' },
      { transfer, id: 'f1' },
      { transfer, id: 'f1' },
      { transfer, path: '/%E6%97%A5.pdf', name: 'b.pdf' },
      { transfer, name: 'a.txt', content: 'w6k=' },
    ]);
    // The user or a slow network may take longer than a host call has.
    const shares = call.mock.calls.filter(
      ([name]) => name === 'hatch.share.open',
    );
    expect(shares.map(([, , options]) => options)).toEqual(
      shares.map(() => ({ timeout: 0 })),
    );
    call.mockReturnValue({ ok: true, status: 404, type: '', body: 'No' });
    await expect(device.shareFile({ path: '/a' })).rejects.toMatchObject({
      code: 'refused',
      status: 404,
      body: 'No',
    });
  });

  it('has one code for every client that cannot', async () => {
    const device = await load();
    // An older client: it grants none of the calls and says nothing of them.
    call.mockImplementation((name) => {
      if (name === 'hatch.native.supports')
        return { ok: true, capabilities: [] };
      throw Object.assign(new Error('denied'), { code: 'ERR_ACCESS_DENIED' });
    });
    expect(await device.supports('files')).toBe(false);
    const code = 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM';
    await expect(device.pickPhotos()).rejects.toMatchObject({ code });
    // One that says why keeps its reason.
    call.mockReturnValue({ ok: false, code, message: 'Needs https.' });
    await expect(device.saveFile({ path: '/a' })).rejects.toThrow(
      'Needs https.',
    );
  });
});
