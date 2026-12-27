/** Files, links, the clipboard and sharing of a native App in a browser. */
import { page, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  createPlayerDevice,
  deviceFeatures,
  dispositionName,
} from '../../../../sdk-internal/app/src/native-player-device';

type Answer = Record<string, unknown> & { ok: boolean };

const events: { event: string; payload: unknown }[] = [];
let front = true;
let device: ReturnType<typeof createPlayerDevice>;
let answer: Answer | undefined;

/** Has the user press a button that makes the call, as an App does. */
async function press(name: string, input: Record<string, unknown> = {}) {
  answer = undefined;
  const button = document.createElement('button');
  button.textContent = 'Go';
  button.addEventListener('click', () => {
    void device.call(name, input).then((said) => (answer = said));
  });
  document.body.append(button);
  await userEvent.click(page.getByRole('button', { name: 'Go' }));
  button.remove();
}

const said = async (): Promise<Answer> => {
  await vi.waitFor(() => expect(answer).toBeDefined());
  return answer!;
};

/** The chooser the page opened, answered with files of these names. */
async function choose(...files: File[]) {
  const input = await vi.waitFor(() => {
    const found = document.querySelector<HTMLInputElement>('input[type=file]');
    expect(found).not.toBeNull();
    return found!;
  });
  const chosen = new DataTransfer();
  for (const file of files) chosen.items.add(file);
  input.files = chosen.files;
  input.dispatchEvent(new Event(files.length ? 'change' : 'cancel'));
}

async function picked(...files: File[]) {
  await press('hatch.files.pick', { source: 'files', multiple: true });
  await choose(...files);
  return (await said()).files as { id: string; name: string }[];
}

beforeEach(() => {
  events.length = 0;
  front = true;
  // No chooser of the system: the tests choose.
  vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
  device = createPlayerDevice({
    appId: 'notes',
    onScreen: () => front,
    send: (event, payload) => events.push({ event, payload }),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

test('a picked file is read by its id until it is released', async () => {
  const [first, second] = await picked(
    new File(['é'], 'a.csv', { type: 'text/csv' }),
    new File(['b'], 'b'),
  );
  expect([first, second]).toEqual([
    { id: first.id, name: 'a.csv', size: 2, type: 'text/csv' },
    { id: second.id, name: 'b', size: 1, type: '' },
  ]);
  expect(await device.call('hatch.files.read', { id: first.id })).toEqual({
    ok: true,
    content: 'w6k=',
  });
  await device.call('hatch.files.release', { ids: [first.id, 'other'] });
  expect(await device.call('hatch.files.read', { id: first.id })).toMatchObject(
    { code: 'file_gone' },
  );
  // Another page's App, or this one after a reload, holds none of them.
  const other = createPlayerDevice({
    appId: 'notes',
    onScreen: () => true,
    send: () => undefined,
  });
  expect(await other.call('hatch.files.read', { id: second.id })).toMatchObject(
    { code: 'file_gone' },
  );
});

test('picking nothing answers with no file, and what is too large is not read', async () => {
  await press('hatch.files.pick', { source: 'photos', videos: true });
  expect(
    document.querySelector<HTMLInputElement>('input[type=file]')!.accept,
  ).toBe('image/*,video/*');
  await choose();
  expect(await said()).toEqual({ ok: true, files: [] });

  // A browser that never says so: the next press answers the one before.
  const forgotten = device.call('hatch.files.pick', { source: 'files' });
  const [edge, over] = await picked(
    new File([new Uint8Array(8 * 1024 * 1024)], 'edge'),
    new File([new Uint8Array(8 * 1024 * 1024 + 1)], 'over'),
  );
  expect(await forgotten).toEqual({ ok: true, files: [] });
  expect(await device.call('hatch.files.read', { id: edge.id })).toMatchObject({
    ok: true,
  });
  expect(await device.call('hatch.files.read', { id: over.id })).toMatchObject({
    code: 'too_large',
  });
});

test('picking, opening and copying need a press just now, and all of it the screen', async () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  // As a browser reports it a few seconds after a press.
  vi.stubGlobal('navigator', {
    userActivation: { isActive: false },
    clipboard: { writeText: vi.fn<() => Promise<void>>() },
  });
  const url = 'https://example.com/';
  for (const [name, input] of [
    ['hatch.files.pick', { source: 'files' }],
    ['hatch.links.open', { url }],
    ['hatch.clipboard.write', { text: 'a' }],
  ] as const)
    expect({ name, ...(await device.call(name, input)) }).toMatchObject({
      name,
      code: 'needs_touch',
      message: expect.stringContaining('pick first, then load data') as string,
    });
  vi.unstubAllGlobals();

  front = false;
  for (const [name, input] of [
    ['hatch.files.pick', { source: 'files' }],
    ['hatch.links.open', { url }],
    ['hatch.clipboard.write', { text: 'a' }],
    ['hatch.files.save', { transfer: 't', name: 'a', content: '' }],
    ['hatch.files.save', { transfer: 't', path: '/a' }],
  ] as const) {
    await press(name, input);
    expect([name, await said()]).toMatchObject([
      name,
      { code: 'not_in_front' },
    ]);
  }
  expect(open).not.toHaveBeenCalled();

  front = true;
  await press('hatch.links.open', { url });
  expect(await said()).toEqual({ ok: true });
  expect(open).toHaveBeenCalledExactlyOnceWith(
    url,
    '_blank',
    'noopener,noreferrer',
  );
  await press('hatch.links.open', { url: 'javascript:alert(1)' });
  expect(await said()).toMatchObject({ code: 'not_allowed' });
});

/** A server's side of an `XMLHttpRequest`, which a test cannot route. */
function serve(
  respond: (request: Sent) => Partial<{
    status: number;
    responseURL: string;
    body: string;
  }> | null,
) {
  const all: Sent[] = [];
  class Request extends EventTarget {
    upload = new EventTarget();
    responseType = '';
    responseURL = '';
    response: ArrayBuffer | null = null;
    status = 0;
    sent: Sent = { method: '', url: '', headers: {}, body: null };
    open(method: string, url: string) {
      Object.assign(this.sent, { method, url });
    }
    setRequestHeader(name: string, value: string) {
      this.sent.headers[name] = value;
    }
    getResponseHeader() {
      return 'text/plain';
    }
    abort() {
      this.dispatchEvent(new Event('abort'));
    }
    send(body: File) {
      this.sent.body = body;
      all.push(this.sent);
      const said = respond(this.sent);
      if (!said) return;
      this.upload.dispatchEvent(
        new ProgressEvent('load', { loaded: body.size }),
      );
      this.status = said.status ?? 200;
      this.responseURL = said.responseURL ?? this.sent.url;
      this.response = new TextEncoder().encode(said.body ?? '').buffer;
      this.dispatchEvent(new Event('load'));
    }
  }
  vi.stubGlobal('XMLHttpRequest', Request);
  return all;
}
type Sent = {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: File | null;
};

test('an upload goes to the App’s webhook as a stream, wherever the App is', async () => {
  const [{ id }] = await picked(
    new File(['abc'], 'a.csv', { type: 'text/csv' }),
  );
  front = false;
  const requests = serve(() => ({ status: 413, body: 'Too large' }));
  const upload = (path: string, transfer = 't1') =>
    device.call('hatch.files.upload', { transfer, id, path, method: 'POST' });
  expect(await upload('/rows?name=a')).toEqual({
    ok: true,
    status: 413,
    type: 'text/plain',
    body: 'Too large',
  });
  expect(requests).toMatchObject([
    {
      method: 'POST',
      url: `${location.origin}/api/app/notes/hook/rows?name=a`,
      headers: { 'x-hatch-body': 'streamed', 'content-type': 'text/csv' },
    },
  ]);
  expect(events).toEqual([
    {
      event: 'hatch.files.progress',
      payload: { transfer: 't1', sent: 3, total: 3 },
    },
  ]);
  expect(await upload('/../../other/hook/a')).toMatchObject({
    code: 'not_allowed',
  });
  expect(requests).toHaveLength(1);
  serve(() => ({ responseURL: `${location.origin}/elsewhere` }));
  expect(await upload('/a')).toMatchObject({ code: 'not_allowed' });
  serve(() => ({ status: 302 }));
  expect(await upload('/a')).toMatchObject({ code: 'not_allowed' });
  serve(() => ({ body: 'x'.repeat(1024 * 1024 + 1) }));
  expect(await upload('/a')).toMatchObject({ code: 'failed' });
});

test('four transfers at a time, each ended by a cancel', async () => {
  const [{ id }] = await picked(new File(['abc'], 'a'));
  serve(() => null);
  const upload = (transfer: string) =>
    device.call('hatch.files.upload', {
      transfer,
      id,
      path: '/a',
      method: 'PUT',
    });
  const all = ['1', '2', '3', '4'].map(upload);
  expect(await upload('5')).toMatchObject({ code: 'too_many' });
  for (const transfer of ['1', '2', '3', '4', 'none'])
    expect(await device.call('hatch.files.cancel', { transfer })).toEqual({
      ok: true,
    });
  for (const ended of await Promise.all(all))
    expect(ended).toMatchObject({ code: 'cancelled' });
  serve(() => ({}));
  expect(await upload('1')).toMatchObject({ ok: true, status: 200 });
});

test('a file is saved under one name, and a refusal is not', async () => {
  const saved: { name: string; href: string }[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push({ name: this.download, href: this.href });
  });
  const text = async (index: number) => (await fetch(saved[index].href)).text();
  const save = (input: Record<string, unknown>) =>
    device.call('hatch.files.save', { transfer: 't', ...input });
  expect(await save({ name: 'é.txt', content: 'w6k=' })).toEqual({
    ok: true,
    result: 'saved',
  });
  expect(saved[0].name).toBe('é.txt');
  expect(await text(0)).toBe('é');
  for (const bad of [
    { name: 'a', content: 'no base64!' },
    { name: 'a' },
    { content: '' },
    { name: 'a', content: '', path: '/a' },
  ])
    expect(await save(bad)).toMatchObject({ code: 'invalid_argument' });
  expect(
    await save({ name: 'a', content: 'A'.repeat(11_184_816) }),
  ).toMatchObject({ code: 'too_large' });

  const real = fetch;
  const asked = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', asked);
  const headers = { 'content-disposition': 'attachment; filename="b.pdf"' };
  asked.mockResolvedValueOnce(new Response('one', { headers }));
  asked.mockResolvedValueOnce(new Response('two', { headers }));
  asked.mockResolvedValueOnce(new Response('three'));
  await save({ path: '/files/a' });
  await save({ path: '/files/a', name: 'own.pdf' });
  await save({ path: '/files/a%20c.pdf' });
  expect(saved.slice(1).map(({ name }) => name)).toEqual([
    'b.pdf',
    'own.pdf',
    'a c.pdf',
  ]);
  expect(asked.mock.calls[0]).toMatchObject([
    `${location.origin}/api/app/notes/hook/files/a`,
    { credentials: 'same-origin', redirect: 'manual' },
  ]);
  asked.mockResolvedValueOnce(new Response('No', { status: 404 }));
  expect(await save({ path: '/a' })).toMatchObject({ status: 404, body: 'No' });
  // A refusal without an end is not read to it.
  const ended = vi.fn<() => void>();
  let parts = 0;
  const endless = new ReadableStream({
    pull(controller) {
      if ((parts += 1) > 100) controller.close();
      else controller.enqueue(new Uint8Array(256 * 1024));
    },
    cancel: ended,
  });
  asked.mockResolvedValueOnce(new Response(endless, { status: 500 }));
  expect(await save({ path: '/a' })).toMatchObject({ code: 'failed' });
  expect(ended).toHaveBeenCalledOnce();
  // Over plain http the platform would refuse it: said before it is asked.
  vi.stubGlobal('isSecureContext', false);
  expect(await save({ path: '/a' })).toMatchObject({
    code: 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM',
    message: expect.stringContaining('https') as string,
  });
  expect(asked).toHaveBeenCalledTimes(5);
  expect(saved).toHaveLength(4);
  vi.stubGlobal('fetch', real);
});

test('text is copied, also where the page has no clipboard of its own', async () => {
  let copied = '';
  document.addEventListener(
    'copy',
    () => (copied = String(getSelection() ?? '')),
  );
  vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(
    new Error('no clipboard'),
  );
  const field = document.createElement('input');
  document.body.append(field);
  field.focus();
  await press('hatch.clipboard.write', { text: 'one\ntwo' });
  expect(await said()).toEqual({ ok: true });
  expect(copied).toBe('one\ntwo');
  expect(document.querySelector('textarea')).toBeNull();
  await press('hatch.clipboard.write', { text: 'x'.repeat(262_145) });
  expect(await said()).toMatchObject({ code: 'too_large' });
});

test('the browser is given what an App shares, in its own terms', async () => {
  const shared: ShareData[] = [];
  let outcome: () => Promise<void> = () => Promise.resolve();
  vi.stubGlobal('navigator', {
    userActivation: { isActive: true },
    canShare: ({ files }: ShareData) => !files?.[0].name.endsWith('.exe'),
    share: (data: ShareData) => {
      // Chromium's `canShare` looks at no type, and its browser process then
      // refuses all but these (`share_service_impl.cc`; the kinds used here).
      const [file] = data.files ?? [];
      const kinds = ['text/csv', 'text/plain', 'application/pdf', 'image/png'];
      if (
        file &&
        !(
          /\.(?:csv|txt|pdf|png)$/i.test(file.name) && kinds.includes(file.type)
        )
      )
        return Promise.reject(new DOMException('', 'NotAllowedError'));
      shared.push(data);
      return outcome();
    },
  });
  const share = (input: Record<string, unknown>) =>
    device.call('hatch.share.open', input);
  const url = 'https://example.com/';
  expect(await share({ text: 'Beds', url })).toEqual({ ok: true });
  expect(shared).toEqual([{ text: 'Beds', url }]);
  for (const bad of [
    {},
    { text: '' },
    { transfer: 't', text: 'a', name: 'a', content: '' },
    { transfer: 't', content: '' },
    { transfer: 't', id: 'f1', path: '/a' },
  ])
    expect(await share(bad)).toMatchObject({ code: 'invalid_argument' });
  for (const [input, code] of [
    [{ url: 'mailto:a@example.com' }, 'not_allowed'],
    [{ url: 'javascript:alert(1)' }, 'not_allowed'],
    [{ transfer: 't', path: '/../other' }, 'not_allowed'],
    [{ transfer: 't', id: 'none' }, 'file_gone'],
    [{ text: 'x'.repeat(262_145) }, 'too_large'],
    [
      { transfer: 't', name: 'a.exe', content: '' },
      'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM',
    ],
  ] as const)
    expect(await share(input)).toMatchObject({ code });
  expect(shared).toHaveLength(1);

  await share({ transfer: 't', name: 'é.txt', content: 'w6k=' });
  const real = fetch;
  const asked = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', asked);
  const headers = {
    'content-disposition': 'attachment; filename="b.pdf"',
    'content-type': 'application/pdf',
  };
  asked.mockResolvedValueOnce(new Response('one', { headers }));
  await share({ transfer: 't', path: '/files/a' });
  const typed = { 'content-type': 'Text/CSV; charset=utf-8' };
  asked.mockResolvedValueOnce(new Response('two', { headers: typed }));
  await share({ transfer: 't', path: '/beds.csv' });
  const unknown = { 'content-type': 'application/octet-stream' };
  asked.mockResolvedValueOnce(new Response('three', { headers: unknown }));
  await share({ transfer: 't', path: '/plan.PNG' });
  const files = shared.slice(1).map((data) => data.files![0]);
  expect(files.map(({ name, type }) => [name, type])).toEqual([
    ['é.txt', 'text/plain'],
    ['b.pdf', 'application/pdf'],
    ['beds.csv', 'text/csv'],
    ['plan.PNG', 'image/png'],
  ]);
  expect(await Promise.all(files.map((file) => file.text()))).toEqual([
    'é',
    'one',
    'two',
    'three',
  ]);
  // Another press would change nothing for a kind the browser does not share.
  for (const name of ['a.zip', 'a.json'])
    expect(await share({ transfer: 't', name, content: '' })).toMatchObject({
      code: 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM',
      message: expect.stringContaining('saveFile()') as string,
    });
  asked.mockResolvedValueOnce(new Response('No', { status: 404 }));
  expect(await share({ transfer: 't', path: '/a' })).toMatchObject({
    status: 404,
    body: 'No',
  });
  // The press is over by the time the file is here.
  asked.mockImplementationOnce(() => {
    (navigator.userActivation as { isActive: boolean }).isActive = false;
    return Promise.resolve(new Response('late'));
  });
  expect(await share({ transfer: 't', path: '/late' })).toMatchObject({
    code: 'needs_touch',
    message: expect.stringContaining('next press') as string,
  });
  vi.stubGlobal('fetch', real);
  (navigator.userActivation as { isActive: boolean }).isActive = true;

  const fails = (name: string) => () =>
    Promise.reject(new DOMException('', name));
  // Nobody tells an App what the user did with the sheet.
  outcome = fails('AbortError');
  expect(await share({ text: 'a' })).toEqual({ ok: true });
  outcome = () => new Promise(() => {});
  expect(await share({ text: 'a' })).toEqual({ ok: true });
  for (const [name, code] of [
    ['NotAllowedError', 'failed'],
    ['InvalidStateError', 'busy'],
    ['DataError', 'failed'],
  ]) {
    outcome = fails(name);
    expect(await share({ text: 'a' })).toMatchObject({ code });
  }
  // An older browser does not say whether there was a press.
  const { userActivation } = navigator;
  Object.assign(navigator, { userActivation: undefined });
  outcome = fails('NotAllowedError');
  expect(await share({ text: 'a' })).toMatchObject({ code: 'needs_touch' });
  Object.assign(navigator, { userActivation });
  front = false;
  expect(await share({ text: 'a' })).toMatchObject({ code: 'not_in_front' });
  front = true;
  (navigator.userActivation as { isActive: boolean }).isActive = false;
  expect(await share({ text: 'a' })).toMatchObject({ code: 'needs_touch' });
  vi.stubGlobal('navigator', {});
  expect(deviceFeatures()).not.toContain('share');
  expect(await share({ text: 'a' })).toMatchObject({
    code: 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM',
  });
});

test('the name a backend gives a file is read in both its forms', () => {
  expect(
    [
      null,
      'attachment',
      'attachment; filename=a.pdf',
      'attachment; filename="a \\"b\\".pdf"',
      'attachment; filename="x"; filename*=UTF-8\'\'%E6%97%A5.pdf',
      'attachment; filename="x"; filename*=UTF-8\'\'%E6',
    ].map(dispositionName),
  ).toEqual([null, null, 'a.pdf', 'a "b".pdf', '日.pdf', 'x']);
});
