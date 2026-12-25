/** HMAC-SHA256 request signing shared by App backend clients. */

type DenoRuntime = typeof globalThis & {
  Deno?: { env?: { get(name: string): string | undefined } };
};

/** Read a platform-injected backend environment variable, if any. */
export function runtimeEnv(name: string): string | undefined {
  try {
    return (globalThis as DenoRuntime).Deno?.env?.get(name) || undefined;
  } catch {
    return undefined;
  }
}

async function hmacKey(secret: string, usage: 'sign' | 'verify') {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [usage],
  );
}

/** Headers proving `<timestamp>.<body>` was signed with the App secret. */
export async function hmacHeaders(
  secret: string,
  body: string,
): Promise<Record<string, string>> {
  const timestamp = String(Date.now());
  const signature = await crypto.subtle.sign(
    'HMAC',
    await hmacKey(secret, 'sign'),
    new TextEncoder().encode(`${timestamp}.${body}`),
  );
  const hex = [...new Uint8Array(signature)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  return {
    'x-hatch-timestamp': timestamp,
    'x-hatch-signature': `sha256=${hex}`,
  };
}

/** `<timestamp>.` followed by the exact payload bytes. */
function signedBytes(
  timestamp: string,
  body: string | Uint8Array,
): Uint8Array<ArrayBuffer> {
  const prefix = new TextEncoder().encode(`${timestamp}.`);
  const payload =
    typeof body === 'string' ? new TextEncoder().encode(body) : body;
  const bytes = new Uint8Array(prefix.byteLength + payload.byteLength);
  bytes.set(prefix);
  bytes.set(payload, prefix.byteLength);
  return bytes;
}

type Verification = {
  secret: string;
  timestamp: string | null;
  signature: string | null;
  maxSkewMs: number;
};

/** Constant-time check of a platform `x-hatch-signature` over raw bytes. */
export function verifyHmac(
  args: Verification & { body: string | Uint8Array },
): Promise<boolean> {
  return verifyMessage(args, (timestamp) => signedBytes(timestamp, args.body));
}

/**
 * Constant-time check of a platform `x-hatch-upload-signature`. Its message
 * starts with a tag, never with a timestamp, so neither kind of signature can
 * pass as the other whatever the body of a webhook says.
 */
export function verifyUploadHmac(
  args: Verification & { method: string; path: string },
): Promise<boolean> {
  return verifyMessage(args, (timestamp) =>
    new TextEncoder().encode(
      `hatch-upload-v1\n${timestamp}\n${args.method.toUpperCase()}\n${args.path}`,
    ),
  );
}

async function verifyMessage(
  { secret, timestamp, signature, maxSkewMs }: Verification,
  message: (timestamp: string) => Uint8Array<ArrayBuffer>,
): Promise<boolean> {
  if (!timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > maxSkewMs) {
    return false;
  }
  const match = /^sha256=([0-9a-f]{64})$/.exec(signature);
  if (!match) return false;
  const bytes = new Uint8Array(
    match[1].match(/../g)!.map((pair) => Number.parseInt(pair, 16)),
  );
  return crypto.subtle.verify(
    'HMAC',
    await hmacKey(secret, 'verify'),
    bytes,
    message(timestamp),
  );
}
