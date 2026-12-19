/**
 * Server-only: the signed packages (`.nshpkg`) native shells load.
 *
 * A native deployment's artifact keeps the unsigned package input its build
 * produced (`native-package/`, extracted by finalize). Each time a
 * deployment becomes live, deploy or rollback, `apps.activation_seq` grows in
 * the same transaction, and the live package is that input packed with the
 * new value as its build number and signed with the release key. A rollback
 * therefore ships the older code, byte for byte, under a newer build, which
 * shells accept (they refuse builds older than one they accepted).
 *
 * A signed package is derived data: it is made right after an activation
 * commits and again on request whenever it is missing (a crash, another
 * platform process, a new release key). It is keyed by build, deployment and
 * key, and the first one written for a key wins, so every process serves the
 * same bytes for it. Nothing else reads these files, so after a release key
 * rotation every package is signed with the new key when it is next asked
 * for, at the same build number (shells accept a build equal to the one they
 * have); none is re-signed in bulk.
 */
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { db } from '~/db';
import { WORKSPACE_ROOT, deploymentArtifactDir } from '~agent/paths';
import { AppError } from '~server/errors';
import { NATIVE_PACKAGE_APP_VERSION } from '../../../app-build/format';
import { nshAppId } from './nsh-config';
import { NSH_VERSION } from './nsh-toolchain';
import {
  NATIVE_PACKAGE_INPUT_DIR,
  NshpkgRefusedError,
  runNshpkg,
} from './nshpkg';
import {
  activeReleaseKeyFiles,
  ensureSigningKeys,
  readSigningKeys,
} from './signing-keys';

const INPUT_FILE = 'package-input.json';

export function appNativePackagesDir(appId: string): string {
  return path.join(WORKSPACE_ROOT, 'native-packages', appId);
}

export type LiveNativePackage = {
  appId: string;
  deploymentId: string;
  /** The deployment's version (`hatch app rollback --version`). */
  version: number;
  /** The package's build number: the App's activation counter. */
  build: number;
  nshVersion: string | null;
  sha256: string;
  size: number;
  /** Id of the release key that signed it. */
  keyId: string;
  /** Whether it carries bytecode (only a Builder's build does). */
  bytecode: boolean;
  bytes: Buffer;
};

function packageError(code: string, message: string): AppError {
  return new AppError(message, 409, { code });
}

/** What is live for `appId` and the stored input to pack it from. */
async function liveInput(appId: string) {
  const app = await db.query.apps.findFirst({
    where: { id: appId },
    // One read: the build number belongs to this live deployment.
    columns: { id: true, currentDeploymentId: true, activationSeq: true },
  });
  if (!app) throw new AppError(`App "${appId}" not found.`, 404);
  if (!app.currentDeploymentId) {
    throw packageError(
      'nativePackages.appNotDeployed',
      `App "${appId}" has no live deployment.`,
    );
  }
  const deployment = await db.query.deployments.findFirst({
    where: { id: app.currentDeploymentId, appId },
    columns: { id: true, version: true, manifestNormalized: true },
  });
  const manifest = deployment?.manifestNormalized as
    | { app?: { runtime?: string; nshVersion?: string } }
    | null
    | undefined;
  if (!deployment || manifest?.app?.runtime !== 'native') {
    throw packageError(
      'nativePackages.appNotNative',
      `The live deployment of App "${appId}" has no native frontend.`,
    );
  }
  const inputDir = path.join(
    deploymentArtifactDir(appId, deployment.id),
    NATIVE_PACKAGE_INPUT_DIR,
  );
  const input = await fs
    .readFile(path.join(inputDir, INPUT_FILE), 'utf8')
    .then((text) => JSON.parse(text) as unknown)
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
  // Deployed before packages were signed: its artifact has no input, and
  // the platform does not build App code to make one.
  if (!input || app.activationSeq < 1) {
    throw packageError(
      'nativePackages.unavailable',
      `Version ${deployment.version} of App "${appId}" was deployed before ` +
        'the platform signed native packages. Deploy the App again (or roll ' +
        'back to a version deployed since) to make its package.',
    );
  }
  return {
    deploymentId: deployment.id,
    version: deployment.version,
    build: app.activationSeq,
    nshVersion: manifest.app.nshVersion ?? null,
    inputDir,
  };
}

/**
 * Whether a signed package carries bytecode, from its header (`NSHP`, a
 * version, the header's length and the header as JSON). `hatch-nshpkg pack`
 * keeps an input's bytecode only for the runtime it signs for, and the header
 * names no bytecode format otherwise; reading it means a package already
 * signed is served without the tool.
 */
function carriesBytecode(bytes: Buffer): boolean {
  if (bytes.length < 12 || bytes.toString('latin1', 0, 4) !== 'NSHP') {
    return false;
  }
  const length = bytes.readUInt32LE(8);
  try {
    const header = JSON.parse(bytes.toString('utf8', 12, 12 + length)) as {
      bytecodeVersion?: unknown;
    };
    return (
      typeof header.bytecodeVersion === 'string' &&
      header.bytecodeVersion !== ''
    );
  } catch {
    return false;
  }
}

const packing = new Map<string, Promise<void>>();

/**
 * A package input to sign: `stem` names its build and source (a deployment,
 * an input digest), and the release key's id completes the file name in
 * `dir`, so each key signs its own file.
 */
export type PackTarget = {
  dir: string;
  stem: string;
  inputDir: string;
  nshAppId: string;
  appVersion: string;
  build: number;
  /**
   * The SHA-256 of the `package-input.json` the package must be packed
   * from, when the caller described the input by it: a package of any other
   * input is refused (`mismatch`) and never kept.
   */
  inputSha256?: string;
};

/** What describes a signed package, without its bytes. */
export type SignedPackageFacts = {
  sha256: string;
  size: number;
  /** Id of the release key that signed it. */
  keyId: string;
  /** Whether it carries bytecode. */
  bytecode: boolean;
};

/** A signed package, as `signedPackage` read it. */
export type SignedPackage = SignedPackageFacts & { bytes: Buffer };

/**
 * The digest and bytecode of each package file this process read, by path,
 * with the file's identity then, so a description alone does not read and
 * hash the whole package again. A file packed again under the same name is
 * a new file (another inode or time), so it is read again.
 */
const facts = new Map<
  string,
  { stamp: string; sha256: string; size: number; bytecode: boolean }
>();

function stampOf(stat: { ino: number; size: number; mtimeMs: number }) {
  return `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
}

/** Pack and sign `file` unless it exists; the first one written wins. */
async function ensurePackage(
  file: string,
  target: PackTarget,
  key: ReturnType<typeof activeReleaseKeyFiles>,
): Promise<void> {
  const exists = await fs
    .access(file)
    .then(() => true)
    .catch(() => false);
  if (exists) return;
  let pending = packing.get(file);
  if (!pending) {
    pending = (async () => {
      const staged = path.join(path.dirname(file), `.pack-${randomUUID()}`);
      try {
        await fs.mkdir(path.dirname(file), { recursive: true });
        const packed = await runNshpkg<{ inputSha256?: unknown }>([
          'pack',
          '--input',
          target.inputDir,
          '--id',
          target.nshAppId,
          '--app-version',
          target.appVersion,
          '--build',
          String(target.build),
          '--key',
          key.secret,
          '--cert',
          key.certificate,
          '--root',
          key.root,
          '--out',
          staged,
        ]);
        // `pack` read the input's files against that description, so its
        // hash names what it packed.
        if (
          target.inputSha256 !== undefined &&
          packed.inputSha256 !== target.inputSha256
        )
          throw new NshpkgRefusedError(
            'mismatch',
            typeof packed.inputSha256 === 'string'
              ? `the input packed is ${packed.inputSha256}, the platform described ${target.inputSha256}`
              : 'hatch-nshpkg did not name the input it packed: rebuild it with `pnpm nshpkg:build`',
          );
        await fs.link(staged, file).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'EEXIST') throw error;
        });
      } finally {
        // A failure is never cached: the next request tries again.
        packing.delete(file);
        await fs.rm(staged, { force: true }).catch(() => {});
      }
    })();
    packing.set(file, pending);
  }
  await pending;
}

/**
 * Remove the packages of builds older than `build`, and the packages of
 * `build` signed by `olderKeys`, the release keys this one replaced (best
 * effort). A newer build is another process's newer activation, and `build`
 * signed by a key this request does not know as older may be another
 * process's package for a newer key: both stay.
 */
async function pruneOthers(
  dir: string,
  build: number,
  current: string,
  olderKeys: ReadonlySet<string>,
): Promise<void> {
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  await Promise.all(
    names
      .filter((name) => {
        const match = /^(\d+)-.*-([0-9a-f]{16})\.nshpkg$/.exec(name);
        if (!match || name === current) return false;
        const named = Number(match[1]);
        return named < build || (named === build && olderKeys.has(match[2]));
      })
      .map((name) => {
        facts.delete(path.join(dir, name));
        return fs.rm(path.join(dir, name), { force: true }).catch(() => {});
      }),
  );
}

/**
 * The package `resolve` names, packed and signed with the active release
 * key now if it was not yet. Creates the instance's signing keys the first
 * time. `resolve` runs again when what it names changed while packing.
 * The file is named for the NSH release whose `hatch-nshpkg` packs it, so an
 * upgrade packs the input again: a package an older release packed keeps
 * bytecode only that release's runtime reads. Its file stays until a newer
 * build prunes it.
 * With `{ bytes: false }` it describes the package without reading it,
 * when this process read the same file before.
 */
export async function signedPackage<T extends PackTarget>(
  resolve: () => Promise<T>,
  options: { bytes: false },
): Promise<{ target: T; signed: SignedPackageFacts & { bytes?: Buffer } }>;
export async function signedPackage<T extends PackTarget>(
  resolve: () => Promise<T>,
  options?: { bytes: true },
): Promise<{ target: T; signed: SignedPackage }>;
export async function signedPackage<T extends PackTarget>(
  resolve: () => Promise<T>,
  options: { bytes: boolean } = { bytes: true },
): Promise<{ target: T; signed: SignedPackageFacts & { bytes?: Buffer } }> {
  for (let attempt = 1; ; attempt++) {
    const target = await resolve();
    const state = await ensureSigningKeys();
    const key = activeReleaseKeyFiles(state);
    const file = path.join(
      target.dir,
      `${target.stem}-nsh${NSH_VERSION}-${key.id}.nshpkg`,
    );
    try {
      await ensurePackage(file, target, key);
    } catch (error) {
      // A rotation that revoked this key deleted its secret while the
      // package was being signed with it: sign with the key active now. A
      // state that cannot be read confirms nothing; the pack error stands.
      const now = await readSigningKeys().catch(() => null);
      if (now && now.activeReleaseKeyId !== key.id && attempt < 5) continue;
      throw error;
    }
    let read: { facts: SignedPackageFacts; bytes?: Buffer };
    try {
      read = await readPackage(file, key.id, options.bytes);
    } catch (error) {
      // A newer build (here or on another process) pruned this one between
      // packing and reading: serve what is current now.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && attempt < 5)
        continue;
      throw error;
    }
    const keys = state.releaseKeys.map((release) => release.id);
    await pruneOthers(
      target.dir,
      target.build,
      path.basename(file),
      new Set(keys.slice(0, keys.indexOf(key.id))),
    );
    return {
      target,
      signed: read.bytes
        ? { ...read.facts, bytes: read.bytes }
        : { ...read.facts },
    };
  }
}

/** A package file's facts, and its bytes when `withBytes` or not known. */
async function readPackage(
  file: string,
  keyId: string,
  withBytes: boolean,
): Promise<{ facts: SignedPackageFacts; bytes?: Buffer }> {
  if (!withBytes) {
    const known = facts.get(file);
    const stat = await fs.stat(file);
    if (known && known.stamp === stampOf(stat)) {
      const { sha256, size, bytecode } = known;
      return { facts: { sha256, size, bytecode, keyId } };
    }
  }
  const handle = await fs.open(file, 'r');
  try {
    const stat = await handle.stat();
    const bytes = await handle.readFile();
    const read = {
      sha256: createHash('sha256').update(bytes).digest('hex'),
      size: bytes.length,
      bytecode: carriesBytecode(bytes),
    };
    facts.set(file, { stamp: stampOf(stat), ...read });
    return { facts: { ...read, keyId }, bytes };
  } finally {
    await handle.close();
  }
}

/**
 * The signed package of `appId`'s live deployment, made now if missing.
 * Creates the instance's signing keys the first time.
 */
export async function liveNativePackage(
  appId: string,
): Promise<LiveNativePackage> {
  const { target: live, signed } = await signedPackage(async () => {
    const live = await liveInput(appId);
    return {
      ...live,
      dir: appNativePackagesDir(appId),
      stem: `${live.build}-${live.deploymentId}`,
      nshAppId: nshAppId(appId),
      appVersion: NATIVE_PACKAGE_APP_VERSION,
    };
  });
  return {
    appId,
    deploymentId: live.deploymentId,
    version: live.version,
    build: live.build,
    nshVersion: live.nshVersion,
    ...signed,
  };
}

/**
 * Sign the package of a deployment that just became live. Never fails the
 * activation: a package that could not be made now is made on request.
 */
export async function signActivatedPackage(
  appId: string,
  manifest: { app?: { runtime?: string } } | null | undefined,
): Promise<void> {
  if (manifest?.app?.runtime !== 'native') return;
  try {
    const signed = await liveNativePackage(appId);
    console.log(
      `[apps] signed the native package of ${appId} (build ${signed.build}, ` +
        `version ${signed.version})`,
    );
  } catch (error) {
    if (
      error instanceof AppError &&
      error.code === 'nativePackages.unavailable'
    )
      return;
    console.error(
      `[apps] could not sign the native package of ${appId}; it is made on request:`,
      error,
    );
  }
}
