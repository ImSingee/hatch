/**
 * Minimal APNs provider client over HTTP/2 with token (JWT) authentication.
 * Uses only Node built-ins; one session per APNs origin and signing key is
 * reused.
 */
import { randomUUID, sign } from 'node:crypto';
import http2, { type ClientHttp2Session } from 'node:http2';
import type { NotificationApnsEnvironment } from '~/db/schema';
import type { ApnsKey } from './credentials';

export const APNS_ORIGINS: Record<NotificationApnsEnvironment, string> = {
  production: 'https://api.push.apple.com',
  sandbox: 'https://api.sandbox.push.apple.com',
};

/** Apple accepts provider tokens for 60 minutes; refresh well before that. */
const TOKEN_TTL_MS = 50 * 60_000;
const REQUEST_TIMEOUT_MS = 15_000;

export type ApnsSendResult = {
  status: number;
  /** Apple's `reason` for a rejected request. */
  reason: string | null;
};

export type ApnsSendRequest = {
  origin: string;
  teamId: string;
  key: ApnsKey;
  topic: string;
  deviceToken: string;
  payload: string;
  /** `alert` (the default) or `liveactivity`. */
  pushType?: 'alert' | 'liveactivity';
  /** Omitted for pushes that replace nothing (Live Activity pushes). */
  collapseId?: string;
  expiresAt: Date;
  /** Extra TLS options, used by tests that run a local HTTP/2 server. */
  connectOptions?: http2.SecureClientSessionOptions;
};

/** APNs rejections meaning this token will never work again. */
const DEAD_TOKEN_REASONS = new Set([
  'BadDeviceToken',
  'Unregistered',
  'DeviceTokenNotForTopic',
]);

/** Whether APNs said the device token is gone for good. */
export function apnsTokenIsDead(result: ApnsSendResult): boolean {
  return result.status === 410 || DEAD_TOKEN_REASONS.has(result.reason ?? '');
}

/** A signing key as APNs knows it, whatever a replaced key had for an id. */
function signerId(teamId: string, key: ApnsKey): string {
  return `${teamId}:${key.keyId}:${key.fingerprint}`;
}

const tokenCache = new Map<string, { token: string; issuedAt: number }>();

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url');
}

/** ES256 provider token: header `{alg, kid}`, claims `{iss: teamId, iat}`. */
export function providerToken(teamId: string, key: ApnsKey, now = Date.now()) {
  const cacheKey = signerId(teamId, key);
  const cached = tokenCache.get(cacheKey);
  if (cached && now - cached.issuedAt < TOKEN_TTL_MS) return cached.token;
  const header = base64url(JSON.stringify({ alg: 'ES256', kid: key.keyId }));
  const claims = base64url(
    JSON.stringify({ iss: teamId, iat: Math.floor(now / 1000) }),
  );
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), {
    key: key.key,
    dsaEncoding: 'ieee-p1363',
  });
  const token = `${header}.${claims}.${base64url(signature)}`;
  tokenCache.set(cacheKey, { token, issuedAt: now });
  return token;
}

/** Drop a token Apple reported as expired so the next attempt re-signs. */
export function invalidateProviderToken(teamId: string, key: ApnsKey) {
  tokenCache.delete(signerId(teamId, key));
}

/**
 * APNs ties a connection to the team and key of its first push and refuses
 * any other on it (`UnrelatedKeyIdInToken`), so each key has its own.
 */
type Connection = {
  client: ClientHttp2Session;
  /** Requests without an outcome yet. */
  pending: number;
  /** Takes no new requests, and closes after its last one. */
  retired: boolean;
};
const connections = new Map<string, Connection>();

function connection({
  origin,
  teamId,
  key,
  connectOptions,
}: ApnsSendRequest): Connection {
  const id = `${origin} ${signerId(teamId, key)}`;
  const existing = connections.get(id);
  if (existing && !existing.client.closed && !existing.client.destroyed)
    return existing;
  const client = http2.connect(origin, connectOptions);
  const created: Connection = { client, pending: 0, retired: false };
  const forget = () => {
    if (connections.get(id) === created) connections.delete(id);
  };
  client.on('close', forget);
  client.on('error', forget);
  client.on('goaway', forget);
  client.unref();
  connections.set(id, created);
  return created;
}

/** A request has its outcome; the last one lets go of the connection. */
function release(current: Connection) {
  current.pending -= 1;
  if (current.pending > 0) return;
  current.client.unref();
  if (current.retired) current.client.close();
}

/**
 * Close cached sessions once their requests finish. Apple asks for this when
 * a key is replaced or revoked, or an app is added to a team or moves to
 * another: an open connection keeps the topics it started with.
 *
 * `close()` on a session that is still connecting fails the requests waiting
 * on it, so a session with requests is closed by the last of them.
 */
export function closeApnsSessions() {
  for (const current of connections.values()) {
    current.retired = true;
    if (current.pending === 0) current.client.close();
  }
  connections.clear();
}

export function sendApnsRequest(
  request: ApnsSendRequest,
): Promise<ApnsSendResult> {
  return new Promise((resolve, reject) => {
    const current = connection(request);
    const stream = current.client.request({
      ':method': 'POST',
      ':path': `/3/device/${request.deviceToken}`,
      authorization: `bearer ${providerToken(request.teamId, request.key)}`,
      'apns-topic': request.topic,
      'apns-push-type': request.pushType ?? 'alert',
      'apns-priority': '10',
      'apns-id': randomUUID(),
      ...(request.collapseId ? { 'apns-collapse-id': request.collapseId } : {}),
      'apns-expiration': String(Math.floor(request.expiresAt.getTime() / 1000)),
      'content-type': 'application/json',
    });
    current.pending += 1;
    current.client.ref();
    let status = 0;
    let settled = false;
    const chunks: Buffer[] = [];
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      release(current);
      reject(error);
    };
    stream.setTimeout(REQUEST_TIMEOUT_MS, () => {
      stream.close(http2.constants.NGHTTP2_CANCEL);
      fail(new Error('APNs request timed out.'));
    });
    stream.on('response', (headers) => {
      status = Number(headers[':status'] ?? 0);
    });
    stream.on('data', (chunk: Buffer) => {
      if (chunks.length < 16) chunks.push(chunk);
    });
    stream.on('error', fail);
    // A stream reset before response headers ends without an error event;
    // treat it as a transport failure so the delivery is retried.
    stream.on('close', () =>
      fail(new Error('APNs closed the stream without a response.')),
    );
    stream.on('end', () => {
      if (settled) return;
      if (status < 100) {
        fail(new Error('APNs closed the stream without a response.'));
        return;
      }
      settled = true;
      let reason: string | null = null;
      const text = Buffer.concat(chunks).toString('utf8');
      if (text) {
        try {
          const parsed = JSON.parse(text) as { reason?: unknown };
          if (typeof parsed.reason === 'string') reason = parsed.reason;
        } catch {
          reason = text.slice(0, 200);
        }
      }
      release(current);
      resolve({ status, reason });
    });
    stream.end(request.payload);
  });
}
