/**
 * `@hatch/app/native/http-server` against a played shell
 * (`docs/device-http.md`).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

type Call = { name: string; args: Record<string, unknown> };
const CALL = 'hatch.native.device-http.';

async function load(answers: Record<string, () => unknown> = {}) {
  const calls: Call[] = [];
  const listeners = new Map<string, (payload: unknown) => void>();
  const replies: Record<string, () => unknown> = {
    'hatch.native.supports': () => ({ capabilities: ['device-http'] }),
    ...Object.fromEntries(
      Object.entries(answers).map(([name, answer]) => [CALL + name, answer]),
    ),
  };
  vi.resetModules();
  vi.doMock('nsh', () => ({
    setTheme: () => undefined,
    signal: <T>(value: T) =>
      Object.assign(() => value, { set: (next: T) => (value = next) }),
    host: {
      params: {},
      call: async (name: string, args: Record<string, unknown>) => {
        if (name.startsWith(CALL))
          calls.push({ name: name.slice(CALL.length), args });
        return { ok: true, ...((await replies[name]?.()) as object) };
      },
      on: (name: string, listener: (payload: unknown) => void) => {
        listeners.set(name, listener);
        return () => listeners.delete(name);
      },
    },
  }));
  const sdk =
    await import('../../../../sdk-internal/app/src/native-http-server');
  const responses = () => calls.filter(({ name }) => name === 'respond');
  let sent = 0;
  const request = async (fields: object = {}, requestId = `r${++sent}`) => {
    listeners.get(`${CALL}request`)?.({
      requestId,
      method: 'GET',
      path: '/',
      query: '',
      headers: {},
      body: '',
      encoding: 'utf8',
      from: '192.168.1.9',
      access: 'link',
      ...fields,
    });
    return vi.waitFor(() => {
      const found = responses().find(
        ({ args }) => args.requestId === requestId,
      );
      expect(found).toBeDefined();
      return found!.args;
    });
  };
  const change = (state: object) => listeners.get(`${CALL}changed`)?.(state);
  const leave = (requestId: string) =>
    listeners.get(`${CALL}left`)?.({ requestId });
  return { ...sdk, calls, request, change, leave };
}

const link = 'http://192.168.1.7:8421/?key=abc';
const started = () => ({
  running: true,
  link,
  addresses: ['http://192.168.1.7:8421'],
  port: 8421,
  inBackground: false,
});

afterEach(() => {
  vi.doUnmock('nsh');
  vi.restoreAllMocks();
});

describe('deviceServer', () => {
  it('answers requests with what the handler returns', async () => {
    const { deviceServer, calls, request } = await load({ start: started });
    await deviceServer.start(async (it) => {
      if (it.path === '/page') return { html: '<h1>é</h1>' };
      if (it.path === '/echo')
        return { status: 201, json: { got: it.json(), q: it.query.get('q') } };
      if (it.path === '/bytes')
        return {
          bytes: it.bytes().slice().reverse(),
          headers: { 'content-type': 'image/png' },
        };
      return { status: 404 };
    });
    expect(calls[0]).toEqual({
      name: 'start',
      args: { access: 'link', background: false },
    });
    expect(await request({ path: '/page' })).toMatchObject({
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
      body: '<h1>é</h1>',
      encoding: 'utf8',
    });
    expect(
      await request({ path: '/echo', query: 'q=a%20b', body: '{"n":1}' }),
    ).toMatchObject({ status: 201, body: '{"got":{"n":1},"q":"a b"}' });
    // Larger than one call takes arguments, and no UTF-8.
    const bytes = Buffer.from(
      Uint8Array.from({ length: 300_000 }, (_, index) => index % 251),
    );
    const back = await request({
      path: '/bytes',
      body: bytes.toString('base64'),
      encoding: 'base64',
    });
    expect(back.headers).toEqual({ 'content-type': 'image/png' });
    expect(
      Buffer.from(back.body as string, 'base64').equals(bytes.reverse()),
    ).toBe(true);
    expect(await request({ path: '/other' })).toMatchObject({ status: 404 });
  });

  it('tells the sender nothing of an error, and blames them for bad JSON', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { deviceServer, request } = await load({ start: started });
    await deviceServer.start((it) => {
      if (it.method === 'POST') return it.json();
      if (it.path === '/two') return { text: 'a', html: 'b' };
      throw new Error('secret reason');
    });
    for (const [fields, status] of [
      [{}, 500],
      [{ path: '/two' }, 500],
      [{ method: 'POST', body: '{' }, 400],
    ] as const)
      expect(await request(fields)).toMatchObject({ status, body: '' });
    expect(log).toHaveBeenCalledTimes(2);
  });

  it('says once that a cookie is not sent', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { deviceServer, request } = await load({ start: started });
    await deviceServer.start(() => ({ headers: { 'set-cookie': 'a=1' } }));
    expect(await request()).toMatchObject({ status: 200 });
    await request();
    expect(log).toHaveBeenCalledOnce();
  });

  it('tells the handler that nobody waits any more, and the shell when it is done', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { deviceServer, calls, request, leave } = await load({
      start: started,
      status: started,
      respond: () => ({ ok: false, code: 'not_found', message: 'No.' }),
    });
    const signals: AbortSignal[] = [];
    await deviceServer.start(async ({ signal }) => {
      signals.push(signal);
      await new Promise((_, stop) =>
        signal.addEventListener('abort', () => stop(signal.reason)),
      );
      return {};
    });
    const answers = ['a', 'b'].map((id) => request({}, id));
    await vi.waitFor(() => expect(signals).toHaveLength(2));
    leave('a');
    // The shell learns that the App runs, and that it is done with this one.
    await answers[0];
    expect(calls.map(({ name }) => name)).toContain('status');
    expect(signals.map((it) => it.aborted)).toEqual([true, false]);
    leave('b');
    await answers[1];
    await new Promise((done) => setTimeout(done));
    expect(log).not.toHaveBeenCalled();
  });

  it('reports an answer the shell refuses, not one whose sender left', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let code = 'not_found';
    const { deviceServer, request } = await load({
      start: started,
      respond: () => ({ ok: false, code, message: 'No.' }),
    });
    await deviceServer.start(() => ({ text: 'a' }));
    await request();
    await new Promise((done) => setTimeout(done));
    expect(log).not.toHaveBeenCalled();
    code = 'invalid_argument';
    await request();
    await vi.waitFor(() => expect(log).toHaveBeenCalledOnce());
  });

  it('keeps the server that runs when a new start fails', async () => {
    let refuse = false;
    const { deviceServer, request } = await load({
      start: () =>
        refuse
          ? { ok: false, code: 'not_consented', message: 'no' }
          : started(),
    });
    await deviceServer.start(() => ({ text: 'first' }));
    refuse = true;
    await expect(
      deviceServer.start(() => ({ text: 'second' }), { access: 'open' }),
    ).rejects.toMatchObject({ code: 'not_consented' });
    expect(await request()).toMatchObject({ body: 'first' });
  });

  it('leaves requests to the handler that runs until the new one is let in', async () => {
    const answers: ((reply: unknown) => void)[] = [];
    const { deviceServer, request } = await load({
      start: () => new Promise((done) => answers.push(done)),
    });
    const reply = async (it: object) => {
      await vi.waitFor(() => expect(answers).not.toHaveLength(0));
      answers.shift()!(it);
    };
    const refused = { ok: false, code: 'not_consented', message: 'no' };
    const first = deviceServer.start(() => ({ text: 'first' }));
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    // The shell may hand over a request before it says that the server runs.
    expect(await request()).toMatchObject({ body: 'first' });
    await reply(started());
    await first;

    // The user is being asked, twice at once.
    const more = ['second', 'third'].map((text) =>
      deviceServer
        .start(() => ({ text }), { access: 'open' })
        .catch((error: { code: string }) => error.code),
    );
    expect(await request()).toMatchObject({ body: 'first' });
    await reply(refused);
    await reply(refused);
    expect(await Promise.all(more)).toEqual(['not_consented', 'not_consented']);
    expect(await request()).toMatchObject({ body: 'first' });
  });

  it('resumes the server that was on as Hatch quit, and no other', async () => {
    const without = await load({ start: started, status: () => ({}) });
    expect(await without.deviceServer.resume(() => ({}))).toBeNull();
    expect(without.calls.map(({ name }) => name)).toEqual(['status']);
    const { deviceServer, calls, request } = await load({
      start: started,
      status: () => ({ running: false, restarts: 'open' }),
    });
    const server = await deviceServer.resume(() => ({ text: 'again' }));
    expect(server?.running).toBe(true);
    expect(calls.at(-1)).toEqual({
      name: 'start',
      args: { access: 'open', background: true },
    });
    expect(await request({ access: 'open' })).toMatchObject({
      body: 'again',
    });
  });

  it('hands nobody without the key to a handler for those who have it', async () => {
    const answers: ((reply: unknown) => void)[] = [];
    const { deviceServer, request } = await load({
      start: () => new Promise((done) => answers.push(done)),
    });
    const first = deviceServer.start(() => ({ text: 'for the link' }));
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    answers.shift()!(started());
    await first;

    // The shell lets everyone in before the App hears that it does.
    const second = deviceServer.start(() => ({ text: 'for all' }), {
      access: 'open',
    });
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    const open = { access: 'open' };
    expect(await request(open)).toMatchObject({ body: 'for all' });
    answers.shift()!({ ok: false, code: 'failed', message: 'no port' });
    await expect(second).rejects.toMatchObject({ code: 'failed' });
    expect(await request()).toMatchObject({ body: 'for the link' });
    expect(await request(open)).toMatchObject({ status: 503, body: '' });
  });

  it('does not take a server for running that ended as it started', async () => {
    const { deviceServer, useDeviceServer } = await load({
      start: () => ({ running: false }),
    });
    const server = await deviceServer.start(() => ({}));
    expect(server.running).toBe(false);
    expect(useDeviceServer()().running).toBe(false);
  });

  it('follows what the shell says of the server', async () => {
    const { deviceServer, useDeviceServer, change } = await load({
      start: started,
      status: () => ({ running: false }),
      renewLink: () => ({ link: `${link}2` }),
    });
    const state = useDeviceServer();
    const server = await deviceServer.start(() => ({}));
    expect(state()).toMatchObject({ running: true, link });
    change({ running: true, reason: 'no-network', addresses: [] });
    expect(server).toMatchObject({ link: null, reason: 'no-network' });
    expect(await server.renewLink()).toBe(`${link}2`);
    expect(state().link).toBe(`${link}2`);
    await server.stop();
    expect(state()).toMatchObject({ running: false, link: null });
  });

  it('has the new link also when something else changed meanwhile', async () => {
    let now: object = started();
    const { deviceServer, useDeviceServer, change } = await load({
      start: started,
      status: () => now,
      renewLink: () => {
        // Said before the shell made the key.
        change({ ...started(), inBackground: true });
        now = { ...started(), link: `${link}2`, inBackground: true };
        return { link: `${link}2` };
      },
    });
    const server = await deviceServer.start(() => ({}));
    expect(await server.renewLink()).toBe(`${link}2`);
    expect(useDeviceServer()()).toMatchObject({
      link: `${link}2`,
      inBackground: true,
    });
  });
});
