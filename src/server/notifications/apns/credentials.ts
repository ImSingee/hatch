/**
 * The instance's default APNs credential: the shared key built into Hatch, or
 * the operator's own from `HATCH_APNS_*`. Keys for other iOS apps are stored
 * in the database (`./store.ts`).
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  type KeyObject,
} from 'node:crypto';
import type { NotificationApnsEnvironment } from '~/db/schema';
import { SHARED_APNS_CREDENTIALS } from './shared-credentials';

export type ApnsKey = {
  keyId: string;
  key: KeyObject;
  /** Tells apart two keys entered under the same key id. */
  fingerprint: string;
};

export type ApnsCredentials = {
  source: 'builtin' | 'environment';
  teamId: string | null;
  topic: string;
  keys: Record<NotificationApnsEnvironment, ApnsKey | null>;
};

const ENV_PREFIX = 'HATCH_APNS_';

/** Apple's team ids and key ids. */
export const APPLE_ID_RE = /^[A-Z0-9]{10}$/;

/** Parse a .p8 key; null when it is not a P-256 private key. */
export function parseApnsKey(keyId: string, pem: string): ApnsKey | null {
  let key: KeyObject;
  try {
    key = createPrivateKey(pem);
  } catch {
    return null;
  }
  // APNs takes ES256 only, which is defined for this curve.
  if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null;
  const fingerprint = createHash('sha256')
    .update(createPublicKey(key).export({ type: 'spki', format: 'der' }))
    .digest('base64url');
  return { keyId, key, fingerprint };
}

function readKey(
  keyId: string | undefined,
  privateKey: string | undefined,
  label: string,
): ApnsKey | null {
  const id = keyId?.trim();
  const pem = privateKey?.trim().replaceAll('\\n', '\n');
  if (!id && !pem) return null;
  if (!id || !pem) {
    throw new Error(
      `${label} needs both a key id and a private key to sign APNs requests.`,
    );
  }
  if (!APPLE_ID_RE.test(id)) {
    throw new Error(`${label} key id must be the 10-character Apple key id.`);
  }
  const key = parseApnsKey(id, pem);
  if (!key) {
    throw new Error(`${label} private key is not an APNs (.p8) key.`);
  }
  return key;
}

function hasEnvironmentOverride(env: NodeJS.ProcessEnv): boolean {
  return Object.keys(env).some(
    (name) => name.startsWith(ENV_PREFIX) && env[name]?.trim(),
  );
}

/**
 * Environment variables replace the built-in shared credentials as a whole
 * (for instances that ship their own iOS build), so a partial override can
 * never mix two Apple teams.
 */
export function resolveApnsCredentials(
  env: NodeJS.ProcessEnv = process.env,
): ApnsCredentials {
  if (hasEnvironmentOverride(env)) {
    const teamId = env.HATCH_APNS_TEAM_ID?.trim();
    const topic = env.HATCH_APNS_TOPIC?.trim();
    if (!teamId || !APPLE_ID_RE.test(teamId)) {
      throw new Error('HATCH_APNS_TEAM_ID must be the 10-character team id.');
    }
    if (!topic) throw new Error('HATCH_APNS_TOPIC must be the app bundle id.');
    const production = readKey(
      env.HATCH_APNS_PRODUCTION_KEY_ID,
      env.HATCH_APNS_PRODUCTION_PRIVATE_KEY,
      'HATCH_APNS_PRODUCTION',
    );
    const sandbox = readKey(
      env.HATCH_APNS_SANDBOX_KEY_ID,
      env.HATCH_APNS_SANDBOX_PRIVATE_KEY,
      'HATCH_APNS_SANDBOX',
    );
    if (!production && !sandbox) {
      throw new Error(
        'Configure HATCH_APNS_PRODUCTION_* and/or HATCH_APNS_SANDBOX_* keys.',
      );
    }
    return {
      source: 'environment',
      teamId,
      topic,
      keys: { production, sandbox },
    };
  }
  const shared = SHARED_APNS_CREDENTIALS;
  return {
    source: 'builtin',
    teamId: shared.teamId,
    topic: shared.topic,
    keys: {
      production: shared.production
        ? readKey(
            shared.production.keyId,
            shared.production.privateKey,
            'Built-in production APNs',
          )
        : null,
      sandbox: shared.sandbox
        ? readKey(
            shared.sandbox.keyId,
            shared.sandbox.privateKey,
            'Built-in sandbox APNs',
          )
        : null,
    },
  };
}

let cached: { value: ApnsCredentials } | { error: string } | undefined;

/** Resolve once per process; configuration errors surface on every use. */
export function getApnsCredentials(): ApnsCredentials {
  if (!cached) {
    try {
      cached = { value: resolveApnsCredentials() };
    } catch (error) {
      cached = {
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
  if ('error' in cached) throw new Error(cached.error);
  return cached.value;
}

/** Non-secret summary for the settings page. */
export function describeApnsCredentials(): {
  source: 'builtin' | 'environment';
  topic: string | null;
  teamId: string | null;
  production: boolean;
  sandbox: boolean;
  error: string | null;
} {
  try {
    const credentials = getApnsCredentials();
    const usable = Boolean(credentials.teamId);
    return {
      source: credentials.source,
      topic: credentials.topic,
      teamId: credentials.teamId,
      production: usable && Boolean(credentials.keys.production),
      sandbox: usable && Boolean(credentials.keys.sandbox),
      error: null,
    };
  } catch (error) {
    return {
      source: 'environment',
      topic: null,
      teamId: null,
      production: false,
      sandbox: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
