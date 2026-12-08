/**
 * Server-only: the signed platform UI package this instance serves to the
 * native hosts (`docs/platform-ui-host.md`, "The instance's package").
 *
 * The instance's build leaves the platform UI's unsigned package input in
 * `dist/platform-ui/` (`pnpm build:platform-ui`). It is packed and signed
 * exactly as an App's live package is (`signedPackage`): with the active
 * release key, whose certificate covers its id, on request, kept under
 * `<HATCH_DATA_DIR>/platform-ui-packages/` by build, input and key. A
 * rotation therefore signs it with the new key on the next request, and a
 * revoked key's package is pruned.
 *
 * Its build number is this instance's counter (`platformUi.package` in
 * `platform_config`), raised whenever the served input changes, so an
 * instance rolled back to an older release serves its older UI as a newer
 * build, which hosts accept (they refuse a build older than one they
 * accepted), as a rolled-back App does. During a rolling upgrade the two
 * revisions take turns; a request whose build the other revision overtook
 * while it was signing fails with `platformUi.changed` and the next request
 * takes a newer build, so no request answers an overtaken build.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, WORKSPACE_ROOT } from '~agent/paths';
import { AppError } from '~server/errors';
import {
  NATIVE_PACKAGE_INPUT_DIR,
  NshpkgRefusedError,
} from '~server/apps/native/nshpkg';
import {
  signedPackage,
  type SignedPackageFacts,
} from '~server/apps/native/packages';
import {
  getPlatformConfig,
  withPlatformConfigLock,
  writeLockedPlatformConfig,
} from '~server/platform-config';
import {
  PLATFORM_UI_DESCRIPTION_FILE,
  platformUiDescriptionSchema,
  type PlatformUiDescription,
} from './description';
import { PLATFORM_UI_NSH_APP_ID } from '../../../packages/hatch-platform-ui/scripts/identity';

/**
 * Where the instance's build put the package input: `dist/platform-ui`, or
 * `HATCH_PLATFORM_UI_DIR` for a platform run from elsewhere.
 */
export function platformUiBuildDir(): string {
  const configured = process.env.HATCH_PLATFORM_UI_DIR?.trim();
  return configured
    ? path.resolve(REPO_ROOT, configured)
    : path.join(REPO_ROOT, 'dist', 'platform-ui');
}

export function platformUiPackagesDir(): string {
  return path.join(WORKSPACE_ROOT, 'platform-ui-packages');
}

export type PlatformUiPackage = PlatformUiDescription &
  SignedPackageFacts & { build: number; bytes?: Buffer };

function unavailable(detail: string): AppError {
  return new AppError(
    `This instance has no usable platform UI package: ${detail}. ` +
      'Its image builds it; from source, run `pnpm build:platform-ui`.',
    409,
    { code: 'platformUi.unavailable' },
  );
}

/**
 * Another platform revision (a rolling upgrade) started serving its own UI
 * as a newer build while this request was signing this one. A host that
 * took the newer build refuses an older one, so this request answers
 * nothing; the next takes a newer build.
 */
function changed(): AppError {
  return new AppError(
    'The instance started serving another platform UI build while this one was being signed. Try again.',
    409,
    { code: 'platformUi.changed' },
  );
}

async function readDescription(dir: string): Promise<PlatformUiDescription> {
  const text = await fs
    .readFile(path.join(dir, PLATFORM_UI_DESCRIPTION_FILE), 'utf8')
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
  if (text === null) throw unavailable(`no ${PLATFORM_UI_DESCRIPTION_FILE}`);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw unavailable(`${PLATFORM_UI_DESCRIPTION_FILE} is not JSON`);
  }
  const parsed = platformUiDescriptionSchema.safeParse(json);
  if (!parsed.success)
    throw unavailable(`${PLATFORM_UI_DESCRIPTION_FILE} is not readable`);
  // The release key signs every `dev.hatch.app.*` id: sign this one only.
  if (parsed.data.nshAppId !== PLATFORM_UI_NSH_APP_ID)
    throw unavailable(
      `${PLATFORM_UI_DESCRIPTION_FILE} names ${parsed.data.nshAppId}, not ${PLATFORM_UI_NSH_APP_ID}`,
    );
  return parsed.data;
}

/**
 * The build number of `inputDigest`: the stored one while it is the input
 * last served, else the next one. Every platform process reads and raises
 * it under the setting's lock, so they agree.
 */
async function buildNumber(inputDigest: string): Promise<number> {
  const stored = await getPlatformConfig('platformUi.package');
  if (stored.inputDigest === inputDigest && stored.build > 0)
    return stored.build;
  return withPlatformConfigLock('platformUi.package', async (current, tx) => {
    if (current.inputDigest === inputDigest && current.build > 0)
      return current.build;
    const next = { build: current.build + 1, inputDigest };
    await writeLockedPlatformConfig(tx, 'platformUi.package', next);
    console.log(
      `[platform-ui] serving a new platform UI package as build ${next.build}`,
    );
    return next.build;
  });
}

/**
 * The signed platform UI package, made now if missing, with its bytes
 * unless `bytes` is false (a description alone, read from what this
 * process knows of the file). Creates the instance's signing keys if no
 * native deployment created them yet.
 */
export async function platformUiPackage(
  options: { bytes: boolean } = { bytes: true },
): Promise<PlatformUiPackage> {
  const dir = platformUiBuildDir();
  const description = await readDescription(dir);
  const inputDir = path.join(dir, NATIVE_PACKAGE_INPUT_DIR);
  if (
    !(await fs
      .stat(path.join(inputDir, 'package-input.json'))
      .then((stat) => stat.isFile())
      .catch(() => false))
  )
    throw unavailable(`no ${NATIVE_PACKAGE_INPUT_DIR}`);
  // Taken once: a retry while signing (a key change, a pruned file) keeps
  // it, and a build another revision took meanwhile ends this request.
  const build = await buildNumber(description.inputDigest);
  const stillCurrent = async () => {
    const current = await getPlatformConfig('platformUi.package');
    if (current.build !== build) throw changed();
  };
  const target = async () => {
    await stillCurrent();
    return {
      dir: platformUiPackagesDir(),
      stem: `${build}-${description.inputDigest.slice(0, 16)}`,
      inputDir,
      nshAppId: description.nshAppId,
      appVersion: description.version,
      build,
      // The input the description names: a rebuild while this request
      // packs is never signed under it.
      inputSha256: description.inputDigest,
    };
  };
  const { signed } = await (
    options.bytes
      ? signedPackage(target)
      : signedPackage(target, { bytes: false })
  ).catch(async (error: unknown) => {
    // Another revision took a newer build, or the build directory was
    // rebuilt, while this request packed: the next request signs the new
    // input.
    await stillCurrent();
    const now = await readDescription(dir).catch(() => null);
    if (now?.inputDigest !== description.inputDigest) throw changed();
    // An input that cannot be packed, that is not the one its description
    // names, or that needs a newer NSH than this platform's: asking again
    // changes nothing.
    if (
      error instanceof NshpkgRefusedError &&
      ['invalid_input', 'mismatch', 'input_too_new'].includes(error.code)
    )
      throw unavailable(
        `its ${NATIVE_PACKAGE_INPUT_DIR} cannot be packed (${error.message})`,
      );
    throw error;
  });
  await stillCurrent();
  return { ...description, ...signed, build };
}
