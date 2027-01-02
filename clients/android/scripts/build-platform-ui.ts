/**
 * Build the copy of the platform UI the Android client carries
 * (`packages/hatch-platform-ui`'s `app/main.tsx`): the picker, and the
 * fallback when an instance serves no package the app can run.
 *
 * It compiles the committed sources, prepared in a scratch root as the
 * instance's build does, with the NSH command line of the release the app
 * links (`clients/phone-core/nsh-sdk.json`, fetched by `fetch-nsh-sdk.mjs cli`):
 * bytecode is only valid for the runtime that compiled it, and NSH loads it
 * only from the APK's assets. Writes `bundle.nshc`, `capabilities.json` (the
 * grant the host narrows), `app.json` and the fonts (`assets/`) to the
 * directory given, an asset folder of the app (`loadAssetBundle`), with
 * `nsh-version` beside them.
 *
 *   tsx clients/android/scripts/build-platform-ui.ts <out>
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

const native = fileURLToPath(
  new URL('../../../clients/phone-core/', import.meta.url),
);
const pinned = (
  JSON.parse(fs.readFileSync(path.join(native, 'nsh-sdk.json'), 'utf8')) as {
    version: string;
  }
).version;

function run(nsh: string, args: string[], cwd: string, cache: string) {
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

export function buildAndroidPlatformUi(out: string): void {
  const nsh = path.join(native, 'cli', 'nsh', 'bin', 'nsh');
  const version = run(nsh, ['--version'], native, os.tmpdir()).trim();
  if (!new RegExp(`^nsh ${pinned.replaceAll('.', '\\.')}\\b`).test(version))
    throw new Error(
      `${nsh} is "${version}"; nsh-sdk.json pins ${pinned}: run fetch-nsh-sdk.mjs cli.`,
    );
  const work = fs.mkdtempSync(
    path.join(os.tmpdir(), 'hatch-android-platform-ui-'),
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
    fs.cpSync(path.join(built, 'assets'), path.join(staged, 'assets'), {
      recursive: true,
    });
    fs.writeFileSync(path.join(staged, 'nsh-version'), pinned);
    fs.rmSync(out, { recursive: true, force: true });
    fs.renameSync(staged, out);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    fs.rmSync(staged, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = process.argv[2];
  if (!out) throw new Error('usage: build-platform-ui.ts <out>');
  buildAndroidPlatformUi(path.resolve(out));
  console.log(`platform UI built into ${path.resolve(out)}`);
}
