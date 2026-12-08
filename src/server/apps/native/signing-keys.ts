/**
 * Server-only: the instance's package signing keys, in `HATCH_DATA_DIR/keys`.
 *
 * A root key certifies release keys and signs revocation lists; the active
 * release key signs every native App package and the platform UI package
 * (`~server/platform-ui/package`). Native shells trust the root
 * (`GetAppRuntimeTrust`), so release keys can rotate under it. The set is
 * created when the first package is signed (a native deployment goes live,
 * or a host asks for the platform UI), once per instance:
 * concurrent first creations, also on other platform processes sharing the
 * data directory, end with one set. Secret keys never leave this directory;
 * nothing here reads them except to hand their paths to `hatch-nshpkg`.
 *
 * Layout (written by `hatch-nshpkg keygen`, private to the platform user):
 *   state.json            the root, the active release key and every release key
 *   root.secret, root.pub
 *   release/<id>.secret, release/<id>.pub, release/<id>.cert
 *   revocations.json      the newest revocation list the root signed
 *
 * The release key rotates under the same root (`rotateReleaseKey`): the root
 * certifies a new one, which signs every package from then on, while the
 * packages the old one signed keep verifying. A release key that leaked is
 * revoked (`revokeReleaseKey`): the root signs the next revocation list with
 * it added, its secret is deleted, and shells that apply the list refuse its
 * packages. Every change runs under the creation's advisory lock and replaces
 * each file in one rename, so readers always see a whole set. The root key
 * itself does not rotate.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '~/db';
import { WORKSPACE_ROOT } from '~agent/paths';
import { AppError } from '~server/errors';
import { runNshpkg } from './nshpkg';

export function signingKeysDir(): string {
  return path.join(WORKSPACE_ROOT, 'keys');
}

/** App ids the release key may sign for: every native App's `nshAppId`. */
export const NATIVE_APP_ID_PATTERN = 'dev.hatch.app.*';
/**
 * How long a release key may sign. A package stays valid after that (shells
 * check the signing time); a release key is rotated before it.
 */
const RELEASE_KEY_DAYS = 3650;
/** Advisory-lock namespace of the key set's creation and every change. */
const SIGNING_KEYS_LOCK_NS = 11;

const releaseKeySchema = z.object({
  id: z.string().regex(/^[0-9a-f]{16}$/),
  apps: z.array(z.string().min(1)).min(1),
  notBefore: z.number().int(),
  notAfter: z.number().int(),
  createdAt: z.number().int(),
});

const stateSchema = z.object({
  format: z.literal(1),
  rootKeyId: z.string().regex(/^[0-9a-f]{16}$/),
  activeReleaseKeyId: z.string().regex(/^[0-9a-f]{16}$/),
  releaseKeys: z.array(releaseKeySchema).min(1),
  revocationSequence: z.number().int().min(1),
  /**
   * Keys being revoked: recorded before the revocation list changes (with
   * the swap of the active key for `rotate --revoke-previous`) and cleared
   * once the list names them and their secrets are gone, so a change that
   * stops halfway is finished by the next change or trust read.
   */
  pendingRevocations: z.array(z.string().regex(/^[0-9a-f]{16}$/)).optional(),
});
export type SigningKeyState = z.infer<typeof stateSchema>;

async function readState(): Promise<SigningKeyState | null> {
  const text = await fs
    .readFile(path.join(signingKeysDir(), 'state.json'), 'utf8')
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
  if (text === null) return null;
  const state = stateSchema.parse(JSON.parse(text));
  if (!state.releaseKeys.some((key) => key.id === state.activeReleaseKeyId)) {
    throw new Error('The signing key state names no active release key.');
  }
  return state;
}

/** The key set, or null before the first package was signed. */
export function readSigningKeys(): Promise<SigningKeyState | null> {
  return readState();
}

let creating: Promise<SigningKeyState> | undefined;

/** The key set, created now if this instance has none yet. */
export async function ensureSigningKeys(): Promise<SigningKeyState> {
  const existing = await readState();
  if (existing) return existing;
  creating ??= (async () => {
    try {
      return await db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(${SIGNING_KEYS_LOCK_NS}, 0)`,
        );
        const created = await readState();
        if (created) return created;
        const dir = signingKeysDir();
        await fs.mkdir(path.dirname(dir), { recursive: true });
        // The whole set is generated beside its place and moved there in
        // one rename, so no reader ever sees half of a set, and a set that
        // exists is never replaced.
        const staging = `${dir}.new-${randomUUID()}`;
        try {
          await runNshpkg([
            'keygen',
            '--out',
            staging,
            '--apps',
            NATIVE_APP_ID_PATTERN,
            '--days',
            String(RELEASE_KEY_DAYS),
          ]);
          await fs
            .rename(staging, dir)
            .catch((error: NodeJS.ErrnoException) => {
              if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') {
                throw error;
              }
            });
        } finally {
          await fs.rm(staging, { recursive: true, force: true });
        }
        const state = await readState();
        if (!state) {
          throw new Error(
            `${dir} exists without a complete key set; it was left as it is.`,
          );
        }
        console.log(
          `[apps] created the package signing keys (root ${state.rootKeyId}, ` +
            `release ${state.activeReleaseKeyId})`,
        );
        return state;
      });
    } finally {
      creating = undefined;
    }
  })();
  return creating;
}

/** Run `change` holding the key set's lock (every platform process). */
function withKeysLocked<T>(change: () => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(${SIGNING_KEYS_LOCK_NS}, 0)`,
    );
    return change();
  });
}

/** Flush `dir`'s entries (created, renamed or removed files) to disk. */
async function syncDir(dir: string): Promise<void> {
  const handle = await fs.open(dir, 'r');
  try {
    await handle.sync();
  } catch (error) {
    // Some file systems cannot sync a directory; nothing more can be done.
    if ((error as NodeJS.ErrnoException).code !== 'EINVAL') throw error;
  } finally {
    await handle.close();
  }
}

/**
 * Replace `file` in one rename, so a reader sees the old or the new file,
 * and on disk before it returns: a change is acknowledged only once it
 * survives a power loss.
 */
async function replaceFile(file: string, text: string): Promise<void> {
  const staged = `${file}.${randomUUID()}.tmp`;
  try {
    const handle = await fs.open(staged, 'wx', 0o644);
    try {
      await handle.writeFile(text);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(staged, file);
    await syncDir(path.dirname(file));
  } finally {
    await fs.rm(staged, { force: true });
  }
}

function writeState(state: SigningKeyState): Promise<void> {
  return replaceFile(
    path.join(signingKeysDir(), 'state.json'),
    `${JSON.stringify(stateSchema.parse(state), null, 2)}\n`,
  );
}

function keysError(code: string, message: string, status = 409): AppError {
  return new AppError(message, status, { code });
}

/** The key set under the lock, with any pending revocation finished. */
async function lockedState(): Promise<SigningKeyState> {
  const state = await readState();
  if (!state) {
    throw keysError(
      'signingKeys.uninitialized',
      'This instance has no package signing keys yet; they are created when ' +
        'the first package is signed (a native deployment goes live, or a ' +
        'host asks for the platform UI package).',
    );
  }
  return finishPending(state);
}

/**
 * Revoke the keys `state` names as pending: the ones the revocation list
 * lacks get a new list, and every one is finished (secret, then state).
 */
async function finishPending(state: SigningKeyState): Promise<SigningKeyState> {
  const pending = state.pendingRevocations ?? [];
  if (!pending.length) return state;
  const listed = await revokedKeyIds();
  const missing = pending.filter((id) => !listed.has(id));
  if (missing.length) await writeRevocations(missing);
  // A list that already names them may have been renamed into place by a
  // change that stopped before syncing it: make it durable before the
  // pending entries that would redo it are cleared.
  else await syncDir(signingKeysDir());
  await finishRevocation(state, pending);
  console.log(`[apps] revoked the package release key ${pending.join(', ')}`);
  return (await readState())!;
}

async function revokedKeyIds(): Promise<Set<string>> {
  const text = await fs.readFile(
    path.join(signingKeysDir(), 'revocations.json'),
    'utf8',
  );
  return new Set(revocationsBodySchema.parse(signedBody(text)).keys);
}

/**
 * Add `keyIds` to the revocation list: the root signs the next list, which
 * keeps every earlier entry, and it replaces `revocations.json`. Runs under
 * the lock; `finishRevocation` completes the change.
 */
async function writeRevocations(keyIds: string[]): Promise<void> {
  const dir = signingKeysDir();
  const file = path.join(dir, 'revocations.json');
  const staged = `${file}.${randomUUID()}.tmp`;
  try {
    await runNshpkg([
      'revoke',
      '--root-key',
      path.join(dir, 'root.secret'),
      '--previous',
      file,
      '--out',
      staged,
      ...keyIds,
    ]);
    // The tool synced the new list; the rename is synced with its directory.
    await fs.rename(staged, file);
    await syncDir(dir);
  } finally {
    await fs.rm(staged, { force: true });
  }
}

/**
 * What follows a new revocation list: the revoked keys' secrets are deleted
 * (a revoked key never signs again), then the state records the list's
 * sequence and drops them from the pending keys. Run again for a key the
 * list already names, it finishes a revocation that stopped after the list
 * was written.
 */
async function finishRevocation(
  state: SigningKeyState,
  keyIds: string[],
): Promise<void> {
  const dir = signingKeysDir();
  for (const id of keyIds) {
    await fs.rm(path.join(dir, 'release', `${id}.secret`), { force: true });
  }
  await syncDir(path.join(dir, 'release'));
  const text = await fs.readFile(path.join(dir, 'revocations.json'), 'utf8');
  const { sequence } = revocationsBodySchema.parse(signedBody(text));
  const pending = (state.pendingRevocations ?? []).filter(
    (id) => !keyIds.includes(id),
  );
  if (
    state.revocationSequence !== sequence ||
    pending.length !== (state.pendingRevocations ?? []).length
  ) {
    await writeState({
      ...state,
      revocationSequence: sequence,
      pendingRevocations: pending.length ? pending : undefined,
    });
  }
}

export type ReleaseKeyRotation = {
  /** The new active release key. */
  keyId: string;
  /** The key it replaced, which still verifies unless it was revoked. */
  previousKeyId: string;
  /** Whether `previousKeyId` was revoked with the rotation. */
  previousRevoked: boolean;
  /**
   * The rotation took effect but revoking `previousKeyId` failed: it stays
   * pending, and the next change or trust read retries it. Do not rotate
   * again to retry (that would replace the new key).
   */
  previousRevocationPending: boolean;
  trust: RuntimeTrust;
};

/**
 * Certify a new release key under the instance's root and make it the one
 * every package is signed with from now on. Live packages are signed with it
 * when they are next asked for or activated (they are derived data keyed by
 * release key). The previous key stays certified, so the packages it signed
 * keep verifying, unless `revokePrevious` revokes it in the same change (a
 * key that leaked).
 */
export async function rotateReleaseKey(options: {
  revokePrevious: boolean;
  /**
   * Rotate only while this key is active (compare and swap), so a caller can
   * retry a failed call without replacing a key its rotation already made.
   */
  expectedActiveKeyId?: string;
}): Promise<ReleaseKeyRotation> {
  const rotation = await withKeysLocked(async () => {
    const state = await lockedState();
    if (
      options.expectedActiveKeyId &&
      options.expectedActiveKeyId !== state.activeReleaseKeyId
    ) {
      throw keysError(
        'signingKeys.activeKeyChanged',
        `The active release key is ${state.activeReleaseKeyId}, not ` +
          `${options.expectedActiveKeyId}: it was rotated already (perhaps by ` +
          'an earlier attempt of this call), so no rotation was made.',
      );
    }
    const dir = signingKeysDir();
    const created = await runNshpkg<z.infer<typeof releaseKeySchema>>([
      'certify',
      '--root-key',
      path.join(dir, 'root.secret'),
      '--apps',
      NATIVE_APP_ID_PATTERN,
      '--days',
      String(RELEASE_KEY_DAYS),
      '--out-dir',
      path.join(dir, 'release'),
    ]);
    const key = releaseKeySchema.parse(created);
    // The key's files are on disk before the state names it. The state names
    // the new active key and the key to revoke in one write, before the
    // revocation: a crash leaves a usable set whose pending revocation the
    // next change or trust read finishes.
    await syncDir(path.join(dir, 'release'));
    const previousKeyId = state.activeReleaseKeyId;
    const rotated: SigningKeyState = {
      ...state,
      activeReleaseKeyId: key.id,
      releaseKeys: [...state.releaseKeys, key],
      pendingRevocations: options.revokePrevious ? [previousKeyId] : undefined,
    };
    await writeState(rotated);
    // From here the rotation has taken effect: a failure to revoke reports
    // it pending instead of failing, so nobody rotates again to retry.
    let previousRevocationPending = false;
    if (options.revokePrevious) {
      try {
        await finishPending(rotated);
      } catch (error) {
        console.error(
          `[apps] could not revoke the package release key ${previousKeyId}; ` +
            'it stays pending and the next change or trust read retries it:',
          error,
        );
        previousRevocationPending = true;
      }
    }
    return { keyId: key.id, previousKeyId, previousRevocationPending };
  });
  console.log(
    `[apps] rotated the package release key to ${rotation.keyId}` +
      (options.revokePrevious && !rotation.previousRevocationPending
        ? ` and revoked ${rotation.previousKeyId}`
        : ''),
  );
  return {
    ...rotation,
    previousRevoked:
      options.revokePrevious && !rotation.previousRevocationPending,
    trust: rotation.previousRevocationPending
      ? await trustSnapshot()
      : await runtimeTrust(),
  };
}

export type ReleaseKeyRevocation = {
  keyId: string;
  /**
   * True when the revocation list already named the key: no new list was
   * signed, and what an interrupted revocation left undone was finished.
   */
  alreadyRevoked: boolean;
  trust: RuntimeTrust;
};

/**
 * Revoke a release key that is no longer active: shells that apply the new
 * revocation list refuse every package it signed. The active key cannot be
 * revoked; rotate first (or rotate with `revokePrevious`).
 */
export async function revokeReleaseKey(
  keyId: string,
): Promise<ReleaseKeyRevocation> {
  const alreadyRevoked = await withKeysLocked(async () => {
    const state = await lockedState();
    if (!state.releaseKeys.some((key) => key.id === keyId)) {
      throw keysError(
        'signingKeys.releaseKeyNotFound',
        `This instance has no release key ${keyId}.`,
        404,
      );
    }
    if (keyId === state.activeReleaseKeyId) {
      throw keysError(
        'signingKeys.releaseKeyActive',
        `Release key ${keyId} is the active key. Rotate to a new key first; ` +
          'rotating with the previous key revoked does both in one step.',
      );
    }
    if ((await revokedKeyIds()).has(keyId)) {
      await finishRevocation(state, [keyId]);
      return true;
    }
    // Recorded before the list changes, so a revocation that stops halfway
    // is finished by the next change or trust read.
    const pending: SigningKeyState = { ...state, pendingRevocations: [keyId] };
    await writeState(pending);
    await finishPending(pending);
    return false;
  });
  if (!alreadyRevoked)
    console.log(`[apps] revoked the package release key ${keyId}`);
  return { keyId, alreadyRevoked, trust: await runtimeTrust() };
}

/** Paths of the active release key's files, for `hatch-nshpkg pack`. */
export function activeReleaseKeyFiles(state: SigningKeyState): {
  id: string;
  secret: string;
  certificate: string;
  root: string;
} {
  const dir = signingKeysDir();
  const id = state.activeReleaseKeyId;
  return {
    id,
    secret: path.join(dir, 'release', `${id}.secret`),
    certificate: path.join(dir, 'release', `${id}.cert`),
    root: path.join(dir, 'root.pub'),
  };
}

/** A signed JSON blob of `nsh-package`: a certificate or a revocation list. */
const signedSchema = z.object({
  body: z.string(),
  signer: z.string(),
  signature: z.string(),
});

function signedBody(text: string): unknown {
  const signed = signedSchema.parse(JSON.parse(text));
  return JSON.parse(Buffer.from(signed.body, 'base64').toString('utf8'));
}

const certificateBodySchema = z.object({
  key: z.string(),
  notBefore: z.number(),
  notAfter: z.number(),
  apps: z.array(z.string()),
});

const revocationsBodySchema = z.object({
  sequence: z.number(),
  issuedAt: z.number(),
  keys: z.array(z.string()),
  packages: z.array(z.string()),
});

export type RuntimeTrust = {
  /** False until the first package was signed. */
  initialized: boolean;
  appIdPattern: string;
  roots: { keyId: string; publicKey: string }[];
  releaseKeys: {
    keyId: string;
    publicKey: string;
    /** The root's certificate, as `nsh-package` writes it (JSON). */
    certificate: string;
    apps: string[];
    notBefore: Date;
    notAfter: Date;
    active: boolean;
    revoked: boolean;
  }[];
  revocations: {
    sequence: number;
    issuedAt: Date;
    keyIds: string[];
    packageSha256s: string[];
    /** The signed list, as `nsh-package` writes it (JSON). */
    signed: string;
  } | null;
};

const seconds = (value: number) => new Date(value * 1000);

/**
 * What a native shell needs to verify packages: public keys, certificates
 * and the revocation list. Reads only public files of the key set. A
 * revocation a stopped or failed change left pending is finished first;
 * when that fails again, the key set is served as it stands (the next change
 * or trust read retries what is left), because shells read this before they
 * open any package.
 */
export async function runtimeTrust(): Promise<RuntimeTrust> {
  const pending = (await readState())?.pendingRevocations;
  if (pending?.length) {
    try {
      await withKeysLocked(() => lockedState());
    } catch (error) {
      console.error(
        `[apps] could not finish revoking the package release key ${pending.join(', ')}; ` +
          'the next change or trust read retries it:',
        error,
      );
    }
  }
  return trustSnapshot();
}

/**
 * The trust material as one key set: read under the key lock, shared with
 * other readers, so a change cannot land between reading the state and the
 * revocation list.
 */
function trustSnapshot(): Promise<RuntimeTrust> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock_shared(${SIGNING_KEYS_LOCK_NS}, 0)`,
    );
    return readTrust();
  });
}

async function readTrust(): Promise<RuntimeTrust> {
  const state = await readState();
  if (!state) {
    return {
      initialized: false,
      appIdPattern: NATIVE_APP_ID_PATTERN,
      roots: [],
      releaseKeys: [],
      revocations: null,
    };
  }
  const dir = signingKeysDir();
  const read = (file: string) =>
    fs.readFile(path.join(dir, file), 'utf8').then((text) => text.trim());
  const signedList = await read('revocations.json');
  const revocations = revocationsBodySchema.parse(signedBody(signedList));
  const revoked = new Set(revocations.keys);
  const releaseKeys = await Promise.all(
    state.releaseKeys.map(async (key) => {
      const certificate = await read(`release/${key.id}.cert`);
      const body = certificateBodySchema.parse(signedBody(certificate));
      return {
        keyId: key.id,
        publicKey: await read(`release/${key.id}.pub`),
        certificate,
        apps: body.apps,
        notBefore: seconds(body.notBefore),
        notAfter: seconds(body.notAfter),
        active: key.id === state.activeReleaseKeyId,
        revoked: revoked.has(key.id),
      };
    }),
  );
  return {
    initialized: true,
    appIdPattern: NATIVE_APP_ID_PATTERN,
    roots: [{ keyId: state.rootKeyId, publicKey: await read('root.pub') }],
    releaseKeys,
    revocations: {
      sequence: revocations.sequence,
      issuedAt: seconds(revocations.issuedAt),
      keyIds: revocations.keys,
      packageSha256s: revocations.packages,
      signed: signedList,
    },
  };
}
