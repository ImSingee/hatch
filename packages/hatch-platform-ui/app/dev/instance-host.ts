/**
 * What a native host asks an instance while the picker runs, for the dev
 * harness: whether an address is a Hatch instance, the native sign-in
 * (Better Auth's device login, RFC 8628, as the Mobile and desktop apps
 * run it), who a new session is, which host contract the instance's
 * platform UI is built for, and revoking a session. Only the harness
 * imports it; real hosts do the same in Swift, Kotlin and Rust
 * (`docs/platform-ui-host.md`, "The instance picker").
 */
import type { HostUser } from '../host/contract';

/** The device client the harness signs in as: the Mobile app's, whose
 * approval page sends the browser nowhere afterwards (`hatch-desktop`'s
 * would open the `hatch://` app installed on this computer). */
export const DEV_DEVICE_CLIENT = 'hatch-mobile';

/** Each request's own limit, as the desktop app's client has. */
const REQUEST_TIMEOUT_MS = 15_000;

async function request(
  url: string,
  init: RequestInit & { timeout?: number },
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    init.timeout ?? REQUEST_TIMEOUT_MS,
  );
  const outer = init.signal;
  const abort = () => controller.abort();
  outer?.addEventListener('abort', abort, { once: true });
  try {
    // Every call names a fixed endpoint: a redirect elsewhere is refused.
    return await fetch(url, {
      ...init,
      redirect: 'manual',
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', abort);
  }
}

async function json(response: Response): Promise<Record<string, unknown>> {
  try {
    const value: unknown = await response.json();
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

const rpcUrl = (origin: string, method: string) =>
  `${origin}/api/rpc/hatch.platform.v1.${method}`;

const CONNECT_JSON = {
  'content-type': 'application/json',
  'connect-protocol-version': '1',
};

/** Whether `origin` answers as a Hatch instance: its public API refuses an
 * anonymous `AuthService.GetStatus` with Connect's `unauthenticated`, as
 * the desktop app checks. */
export async function probeInstance(
  origin: string,
): Promise<'ok' | 'unreachable' | 'not_hatch'> {
  let response: Response;
  try {
    response = await request(rpcUrl(origin, 'AuthService/GetStatus'), {
      method: 'POST',
      headers: CONNECT_JSON,
      body: '{}',
    });
  } catch {
    return 'unreachable';
  }
  const body = await json(response);
  return response.status === 401 && body.code === 'unauthenticated'
    ? 'ok'
    : 'not_hatch';
}

export type DeviceCode = {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  /** Seconds, at most 30 minutes. */
  expiresIn: number;
  /** Seconds between polls, at least 1. */
  interval: number;
};

/** Starts a device login: the user approves it in the browser. */
export async function requestDeviceCode(
  origin: string,
): Promise<DeviceCode | 'unreachable' | 'refused'> {
  let response: Response;
  try {
    response = await request(`${origin}/api/auth/device/code`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: DEV_DEVICE_CLIENT }),
    });
  } catch {
    return 'unreachable';
  }
  const body = await json(response);
  const {
    device_code: deviceCode,
    user_code: userCode,
    verification_uri_complete: verificationUrl,
    expires_in: expiresIn,
    interval,
  } = body;
  if (
    !response.ok ||
    typeof deviceCode !== 'string' ||
    !deviceCode ||
    deviceCode.length > 8192 ||
    typeof userCode !== 'string' ||
    typeof verificationUrl !== 'string' ||
    typeof expiresIn !== 'number' ||
    !(expiresIn > 0)
  )
    return 'refused';
  return {
    deviceCode,
    userCode,
    verificationUrl,
    expiresIn: Math.min(expiresIn, 1800),
    interval: Math.min(
      Math.max(typeof interval === 'number' && interval > 0 ? interval : 5, 1),
      60,
    ),
  };
}

export type Poll =
  | { kind: 'pending' }
  | { kind: 'slow_down' }
  /** No usable answer (the network, a 5xx, an unreadable body): ask again
   * at the next interval. Only the grant's own answers end a sign-in. */
  | { kind: 'unavailable' }
  | { kind: 'approved'; token: string }
  | { kind: 'denied' }
  | { kind: 'expired' }
  | { kind: 'failed' };

/** A token Better Auth issued: printable ASCII, bounded. */
function validToken(value: string): boolean {
  return (
    value.length > 0 && value.length <= 8192 && /^[\x21-\x7e]+$/.test(value)
  );
}

/** Asks once whether the user approved the device login. */
export async function pollDeviceToken(
  origin: string,
  deviceCode: string,
  signal: AbortSignal,
): Promise<Poll> {
  let response: Response;
  try {
    response = await request(`${origin}/api/auth/device/token`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_id: DEV_DEVICE_CLIENT,
        device_code: deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      }),
    });
  } catch {
    return { kind: 'unavailable' };
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // An unreadable body is no answer.
  }
  const value =
    typeof body === 'object' && body !== null
      ? (body as Record<string, unknown>)
      : null;
  if (typeof value?.access_token === 'string')
    return validToken(value.access_token)
      ? { kind: 'approved', token: value.access_token }
      : { kind: 'failed' };
  switch (value?.error) {
    case 'authorization_pending':
      return { kind: 'pending' };
    case 'slow_down':
      return { kind: 'slow_down' };
    case 'access_denied':
      return { kind: 'denied' };
    case 'expired_token':
      return { kind: 'expired' };
  }
  if (response.status === 429) return { kind: 'slow_down' };
  if (response.status >= 500 || value === null) return { kind: 'unavailable' };
  return { kind: 'failed' };
}

/** The user a session token signs in, or `null` when the instance does not
 * take it as a sign-in session. */
export async function sessionUser(
  origin: string,
  token: string,
): Promise<HostUser | null> {
  const response = await request(rpcUrl(origin, 'AuthService/GetStatus'), {
    method: 'POST',
    headers: { ...CONNECT_JSON, authorization: `Bearer ${token}` },
    body: '{}',
  });
  if (!response.ok) return null;
  const body = await json(response);
  const session = body.session as Record<string, unknown> | undefined;
  const user = session?.user as Record<string, unknown> | undefined;
  if (!user || typeof user.id !== 'string' || !user.id) return null;
  return {
    id: user.id,
    name: typeof user.name === 'string' ? user.name : '',
    email: typeof user.email === 'string' ? user.email : null,
  };
}

/** One Connect envelope: a flag byte, a big-endian length, the message. */
function envelope(message: string): Uint8Array {
  const bytes = new TextEncoder().encode(message);
  const framed = new Uint8Array(5 + bytes.length);
  new DataView(framed.buffer).setUint32(1, bytes.length);
  framed.set(bytes, 5);
  return framed;
}

/**
 * The host contract major the instance's platform UI package is built
 * for (`ServerService.GetPlatformUiPackage`, description only), or `null`
 * when the instance serves none or did not say: an instance older than
 * the method, one without a built package, a failure on the way. The
 * host then runs its built-in copy, as for any instance without a package.
 */
export async function platformUiMajor(
  origin: string,
  token: string,
): Promise<number | null> {
  try {
    const response = await request(
      rpcUrl(origin, 'ServerService/GetPlatformUiPackage'),
      {
        method: 'POST',
        headers: {
          'content-type': 'application/connect+json',
          'connect-protocol-version': '1',
          authorization: `Bearer ${token}`,
        },
        body: envelope(JSON.stringify({ descriptionOnly: true })),
      },
    );
    if (!response.ok) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    for (let at = 0; at + 5 <= bytes.length;) {
      const flags = bytes[at];
      const length = view.getUint32(at + 1);
      const message = bytes.subarray(at + 5, at + 5 + length);
      at += 5 + length;
      if (flags !== 0) continue;
      const part = JSON.parse(new TextDecoder().decode(message)) as {
        package?: { hostApi?: { major?: unknown } };
      };
      const major = part.package?.hostApi?.major;
      return typeof major === 'number' && Number.isSafeInteger(major)
        ? major
        : null;
    }
    return null;
  } catch {
    return null;
  }
}

/** Revokes a session on the instance; whether the instance took it. */
export async function revokeSession(
  origin: string,
  token: string,
  timeout?: number,
): Promise<boolean> {
  try {
    const response = await request(`${origin}/api/auth/sign-out`, {
      method: 'POST',
      timeout,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        origin,
      },
      body: '{}',
    });
    return response.ok || response.status === 401;
  } catch {
    return false;
  }
}
