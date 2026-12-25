/** What a backend accepts with `verifyUpload` from `@hatch/app/apps`. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  UploadTooLargeError,
  verifyPlatformRequest,
  verifyUpload,
} from '../../../sdk-internal/app/src/apps';
import {
  appAccessSignaturePayload,
  hatchSignature,
  hatchUploadSignature,
} from '../secrets';

const SECRET = 'app-signing-secret';
const PATH = '/__webhook/photos?album=1';

beforeEach(() => {
  vi.stubGlobal('Deno', {
    env: {
      get: (name: string) =>
        name === 'HATCH_SIGNING_SECRET' ? SECRET : undefined,
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function received(
  headers: Record<string, string>,
  body: BodyInit = 'photo',
  init: { method?: string; path?: string } = {},
) {
  return new Request(`http://127.0.0.1:9999${init.path ?? PATH}`, {
    method: init.method ?? 'POST',
    headers,
    body,
    duplex: 'half',
  } as RequestInit);
}

function uploadHeaders(timestamp = String(Date.now())) {
  return {
    'x-hatch-timestamp': timestamp,
    'x-hatch-upload-signature': hatchUploadSignature(
      SECRET,
      timestamp,
      'POST',
      PATH,
    ),
  };
}

/** The bytes an upload signature covers, as a webhook body could spell them. */
function uploadMessage(timestamp: string) {
  return `hatch-upload-v1\n${timestamp}\nPOST\n${PATH}`;
}

describe('verifyUpload', () => {
  it('gives the body of an upload the platform vetted', async () => {
    const upload = await verifyUpload(received(uploadHeaders()));
    expect(upload?.via).toBe('platform');
    expect(await new Response(upload?.body).text()).toBe('photo');
  });

  it('accepts a relay from another App and names it', async () => {
    const timestamp = String(Date.now());
    const relayed = (caller: string) =>
      received({
        'x-hatch-timestamp': timestamp,
        'x-hatch-caller-app': caller,
        'x-hatch-caller-signature': hatchSignature(
          SECRET,
          timestamp,
          appAccessSignaturePayload('camera', 'POST', PATH),
        ),
      });
    expect(await verifyUpload(relayed('camera'))).toMatchObject({
      via: 'app',
      appId: 'camera',
    });
    expect(await verifyUpload(relayed('someone-else'))).toBeNull();
  });

  it('refuses another method, path or time, and no signature', async () => {
    const headers = uploadHeaders();
    for (const request of [
      received(headers, 'photo', { method: 'PUT' }),
      received(headers, 'photo', { path: '/__webhook/photos?album=2' }),
      received(headers, 'photo', { path: '/__webhook/other?album=1' }),
      received(uploadHeaders(String(Date.now() - 6 * 60 * 1000))),
      received({}),
    ])
      expect(await verifyUpload(request)).toBeNull();
  });

  // The sender chooses the body of an ordinary webhook, so it can spell what
  // an upload signature covers.
  it('never takes one kind of signature for the other', async () => {
    const timestamp = String(Date.now());
    const message = uploadMessage(timestamp);
    for (const body of [message, message.slice('hatch-upload-v1\n'.length)]) {
      const signature = hatchSignature(SECRET, timestamp, body);
      const headers = { 'x-hatch-timestamp': timestamp };
      const webhook = { ...headers, 'x-hatch-signature': signature };
      expect(await verifyPlatformRequest(received(webhook, body))).toEqual({
        via: 'platform',
      });
      for (const request of [
        received(webhook, body),
        received({ ...headers, 'x-hatch-upload-signature': signature }, body),
      ])
        expect(await verifyUpload(request)).toBeNull();

      const { 'x-hatch-upload-signature': uploadSignature } =
        uploadHeaders(timestamp);
      for (const request of [
        received(uploadHeaders(timestamp), body),
        received({ ...headers, 'x-hatch-signature': uploadSignature }, body),
      ])
        expect(await verifyPlatformRequest(request)).toBeNull();
    }
  });

  it('leaves the body unread when verifyPlatformRequest refuses an upload', async () => {
    const pull = vi.fn<() => void>();
    const body = new ReadableStream({ pull }, { highWaterMark: 0 });
    expect(
      await verifyPlatformRequest(received(uploadHeaders(), body)),
    ).toBeNull();
    expect(pull).not.toHaveBeenCalled();
  });

  it('stops reading past the limit', async () => {
    let sent = 0;
    const cancel = vi.fn<() => void>();
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1000;
        controller.enqueue(new Uint8Array(1000));
      },
      cancel,
    });
    const upload = await verifyUpload(received(uploadHeaders(), endless), {
      maxBytes: 5000,
    });
    await expect(new Response(upload?.body).bytes()).rejects.toThrow(
      UploadTooLargeError,
    );
    await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
    expect(sent).toBeLessThan(20_000);

    const exact = await verifyUpload(received(uploadHeaders(), 'photo'), {
      maxBytes: 5,
    });
    expect(await new Response(exact?.body).text()).toBe('photo');
  });
});
