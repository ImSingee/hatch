/**
 * Build the platform UI package this instance serves
 * (`docs/platform-ui-host.md`, "The instance's package"):
 * `packages/hatch-platform-ui`'s built-in entry, as an unsigned package
 * input in `dist/platform-ui/`, which the platform packs and signs with its
 * release key when a host asks for it (`src/server/platform-ui/package.ts`).
 *
 * As an App build does, it runs `nsh publish` with a key it makes for itself
 * and throws away, then `hatch-nshpkg extract` checks the package is exactly
 * the platform UI (id, name, version, minimum runtime, the declared
 * capabilities) and keeps its files. Needs the pinned nsh and hatch-nshpkg;
 * the Docker image's build stage and CI have both.
 *
 *   pnpm build:platform-ui
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PLATFORM_UI_HOST_API,
  PLATFORM_UI_NAME,
  PLATFORM_UI_NSH_APP_ID,
  platformUiVersion,
} from '../packages/hatch-platform-ui/scripts/identity.ts';
import {
  PLATFORM_UI_ROOT,
  platformUiCapabilities,
  preparePlatformUi,
} from '../packages/hatch-platform-ui/scripts/prepare.ts';
import {
  NATIVE_PACKAGE_INPUT_DIR,
  runNshpkg,
} from '../src/server/apps/native/nshpkg.ts';
import {
  NSH_VERSION,
  nshBinary,
  nshEnv,
} from '../src/server/apps/native/nsh-toolchain.ts';
import {
  PLATFORM_UI_DESCRIPTION_FILE,
  type PlatformUiDescription,
} from '../src/server/platform-ui/description.ts';
import { resolveBuildInfo } from './build-info.ts';

const repo = fileURLToPath(new URL('..', import.meta.url));

/** The release version every product version is kept at. */
function productVersion(): string {
  const file = path.join(repo, 'packages/hatch-cli/package.json');
  return (JSON.parse(fs.readFileSync(file, 'utf8')) as { version: string })
    .version;
}

function nsh(args: string[], cwd: string, cache: string): void {
  const result = spawnSync(nshBinary(), args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...nshEnv(), NSH_CACHE: cache },
    timeout: 600_000,
  });
  if (result.status !== 0)
    throw new Error(
      `nsh ${args[0]} failed (${result.error?.message ?? `exit ${result.status}`}):\n` +
        `${result.stdout ?? ''}${result.stderr ?? ''}`,
    );
}

/** Copy the committed sources only: no prepared files, no dev sign-in. */
function copySources(root: string): void {
  for (const entry of ['app', 'locales', 'package.json'])
    fs.cpSync(path.join(PLATFORM_UI_ROOT, entry), path.join(root, entry), {
      recursive: true,
      filter: (source) =>
        !/(^|[/\\])(\.nsh|tsconfig\.json|instance\.gen\.ts)$/.test(source),
    });
}

/** Grants nothing: absent, `false`, or empty all the way down. */
function grantsNothing(value: unknown): boolean {
  if (value === undefined || value === null || value === false) return true;
  if (Array.isArray(value)) return value.length === 0;
  return (
    typeof value === 'object' &&
    Object.values(value as object).every(grantsNothing)
  );
}

/** Whether two capability grants allow the same, whatever their spelling. */
function sameGrant(a: unknown, b: unknown): boolean {
  if (grantsNothing(a) && grantsNothing(b)) return true;
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => sameGrant(item, b[i]))
    );
  if (
    a !== null &&
    b !== null &&
    typeof a === 'object' &&
    typeof b === 'object'
  )
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) =>
      sameGrant(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
      ),
    );
  return a === b;
}

export async function buildPlatformUi(
  out: string,
): Promise<PlatformUiDescription> {
  // Taken once: `nsh.json` declares it and the package is checked against
  // it, so a grant added to `platformUiCapabilities` reaches the signed
  // package with no other edit.
  const capabilities = platformUiCapabilities();
  const info = resolveBuildInfo();
  const version = platformUiVersion(productVersion(), info.commit);
  const work = fs.mkdtempSync(
    path.join(os.tmpdir(), 'hatch-platform-ui-build-'),
  );
  const staged = `${out}.new-${randomUUID()}`;
  try {
    const root = path.join(work, 'root');
    const keys = path.join(work, 'keys');
    const cache = path.join(work, 'cache');
    fs.mkdirSync(root);
    fs.mkdirSync(keys);
    copySources(root);
    preparePlatformUi(root, capabilities);
    // Signed with a key made here and thrown away: it only proves to
    // `extract` that the files arrived as `nsh publish` wrote them.
    nsh(['keygen', path.join(keys, 'root')], work, cache);
    nsh(['keygen', path.join(keys, 'release')], work, cache);
    nsh(
      [
        'certify',
        '--root',
        path.join(keys, 'root.secret'),
        '--key',
        path.join(keys, 'release.pub'),
        '--apps',
        PLATFORM_UI_NSH_APP_ID,
        '--days',
        '1',
        '-o',
        path.join(keys, 'release.cert'),
      ],
      work,
      cache,
    );
    const published = path.join(work, 'platform-ui.nshpkg');
    nsh(
      [
        'publish',
        '--key',
        path.join(keys, 'release.secret'),
        '--cert',
        path.join(keys, 'release.cert'),
        '--id',
        PLATFORM_UI_NSH_APP_ID,
        '--app-version',
        version,
        '--build',
        '1',
        '--min-runtime',
        NSH_VERSION,
        '-o',
        published,
        'app/main.tsx',
      ],
      root,
      cache,
    );
    // `nsh publish` writes the grant in its own form: it fills in empty
    // lists and leaves out `false` (`{ runtimeOrigin: true }` becomes
    // `{ hosts: [], runtimeOrigin: true }`). Read what it declared, require
    // it to grant exactly what `nsh.json` asked, and check the package
    // against that, so any spelling of a grant reaches the signed package.
    const [declared] = (
      await runNshpkg<{
        results: { ok: boolean; capabilities?: unknown; error?: string }[];
      }>(['verify', '--root', path.join(keys, 'root.pub'), published])
    ).results;
    if (!declared?.ok)
      throw new Error(
        `nsh publish wrote a package that does not verify: ${declared?.error}`,
      );
    if (!sameGrant(capabilities, declared.capabilities))
      throw new Error(
        `nsh.json grants ${JSON.stringify(capabilities)}, but nsh publish declared ${JSON.stringify(declared.capabilities)}.`,
      );
    const expected = path.join(work, 'capabilities.json');
    fs.writeFileSync(expected, JSON.stringify(declared.capabilities));
    fs.mkdirSync(staged, { recursive: true });
    const input = await runNshpkg<{
      bytecodeVersion: string | null;
      files: unknown[];
    }>([
      'extract',
      '--package',
      published,
      '--root',
      path.join(keys, 'root.pub'),
      '--out',
      path.join(staged, NATIVE_PACKAGE_INPUT_DIR),
      '--id',
      PLATFORM_UI_NSH_APP_ID,
      '--name',
      PLATFORM_UI_NAME,
      '--app-version',
      version,
      '--min-runtime',
      NSH_VERSION,
      '--capabilities',
      expected,
    ]);
    const description: PlatformUiDescription = {
      format: 1,
      nshAppId: PLATFORM_UI_NSH_APP_ID,
      version,
      hostApi: PLATFORM_UI_HOST_API,
      commit: info.commit,
      commitTime: info.commitTime,
      nshVersion: NSH_VERSION,
      bytecode: Boolean(input.bytecodeVersion),
      // Every file's hash is in the input's description, so this names the
      // whole input: the platform signs a new build when it changes.
      inputDigest: createHash('sha256')
        .update(
          fs.readFileSync(
            path.join(staged, NATIVE_PACKAGE_INPUT_DIR, 'package-input.json'),
          ),
        )
        .digest('hex'),
    };
    fs.writeFileSync(
      path.join(staged, PLATFORM_UI_DESCRIPTION_FILE),
      `${JSON.stringify(description, null, 2)}\n`,
    );
    fs.rmSync(out, { recursive: true, force: true });
    fs.renameSync(staged, out);
    return description;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    fs.rmSync(staged, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = path.join(repo, 'dist', 'platform-ui');
  const description = await buildPlatformUi(out);
  console.log(
    `platform UI ${description.version} (${description.bytecode ? 'with bytecode' : 'source only'}) -> ${path.relative(repo, out)}`,
  );
}
