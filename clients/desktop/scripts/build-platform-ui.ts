/**
 * Build the copy of the platform UI the desktop host carries
 * (`packages/hatch-platform-ui`'s `app/main.tsx`): the picker, and the
 * fallback when an instance serves no package the host can run.
 *
 * It compiles the committed sources, prepared in a scratch root as the
 * instance's build does (`scripts/build-platform-ui.ts`), with the NSH CLI
 * of the release the desktop crates pin, and writes `bundle.nshc` (the
 * bytecode the host loads), `capabilities.json` (the grant it declares) and
 * `nsh-version` to `clients/desktop/target/platform-ui`, or the directory
 * given as the first argument. `app/build.rs` embeds that directory and
 * refuses one a different release built: bytecode is only valid for the
 * runtime that compiled it.
 *
 *   pnpm desktop:platform-ui [out]
 *
 * The CLI is `HATCH_DESKTOP_NSH_BIN`, else `~/.nsh-0.11.0/bin/nsh`, else
 * `nsh` on the path; it must report the pinned release.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PLATFORM_UI_ROOT,
  platformUiCapabilities,
  preparePlatformUi,
} from '../../../packages/hatch-platform-ui/scripts/prepare.ts';

/** The NSH release `clients/desktop/app/Cargo.toml` pins. */
export const DESKTOP_NSH_VERSION = '0.11.0';

const desktop = fileURLToPath(new URL('..', import.meta.url));

export function nshBinary(): string {
  const exe = process.platform === 'win32' ? 'nsh.exe' : 'nsh';
  const configured = process.env.HATCH_DESKTOP_NSH_BIN;
  if (configured) return configured;
  const pinned = path.join(
    os.homedir(),
    `.nsh-${DESKTOP_NSH_VERSION}`,
    'bin',
    exe,
  );
  return fs.existsSync(pinned) ? pinned : exe;
}

export function run(
  nsh: string,
  args: string[],
  cwd: string,
  cache: string,
): string {
  const result = spawnSync(nsh, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NSH_CACHE: cache },
    timeout: 600_000,
  });
  if (result.status !== 0)
    throw new Error(
      `${nsh} ${args.join(' ')} failed (${result.error?.message ?? `exit ${result.status}`}):\n` +
        `${result.stdout ?? ''}${result.stderr ?? ''}`,
    );
  return result.stdout;
}

/**
 * The committed sources only: no prepared files, and none of the dev
 * harness's sign-in, push or link, which `preparePlatformUi` writes empty.
 */
function copySources(root: string): void {
  for (const entry of ['app', 'locales', 'package.json'])
    fs.cpSync(path.join(PLATFORM_UI_ROOT, entry), path.join(root, entry), {
      recursive: true,
      filter: (source) =>
        !/(^|[/\\])(\.nsh|tsconfig\.json|instance\.gen\.ts|push-opened\.gen\.ts|link-open\.gen\.ts)$/.test(
          source,
        ),
    });
}

export function buildDesktopPlatformUi(out: string): void {
  const nsh = nshBinary();
  const version = run(nsh, ['--version'], desktop, os.tmpdir()).trim();
  if (
    !new RegExp(`^nsh ${DESKTOP_NSH_VERSION.replaceAll('.', '\\.')}\\b`).test(
      version,
    )
  )
    throw new Error(
      `${nsh} is "${version}"; the desktop host needs nsh ${DESKTOP_NSH_VERSION} (set HATCH_DESKTOP_NSH_BIN).`,
    );
  const work = fs.mkdtempSync(
    path.join(os.tmpdir(), 'hatch-desktop-platform-ui-'),
  );
  const staged = `${out}.new-${process.pid}`;
  try {
    const root = path.join(work, 'root');
    fs.mkdirSync(root);
    copySources(root);
    preparePlatformUi(root, platformUiCapabilities());
    const built = path.join(work, 'out');
    run(
      nsh,
      ['build', 'app/main.tsx', '--release', '-o', built],
      root,
      path.join(work, 'cache'),
    );
    fs.rmSync(staged, { recursive: true, force: true });
    fs.mkdirSync(staged, { recursive: true });
    for (const file of ['bundle.nshc', 'capabilities.json', 'app.json'])
      fs.copyFileSync(path.join(built, file), path.join(staged, file));
    fs.writeFileSync(path.join(staged, 'nsh-version'), DESKTOP_NSH_VERSION);
    fs.rmSync(out, { recursive: true, force: true });
    fs.renameSync(staged, out);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    fs.rmSync(staged, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = path.resolve(
    process.argv[2] ?? path.join(desktop, 'target', 'platform-ui'),
  );
  buildDesktopPlatformUi(out);
  console.log(`platform UI built into ${out}`);
}
