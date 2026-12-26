/** What both builds of the platform UI start from
 * (`build-platform-ui.ts`, `build-platform-ui-web.ts`). */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLATFORM_UI_ROOT } from '../packages/hatch-platform-ui/scripts/prepare.ts';
import { nshBinary, nshEnv } from '../src/server/apps/native/nsh-toolchain.ts';

export const repo = fileURLToPath(new URL('..', import.meta.url));

/** The release version every product version is kept at. */
export function productVersion(): string {
  const file = path.join(repo, 'packages/hatch-cli/package.json');
  return (JSON.parse(fs.readFileSync(file, 'utf8')) as { version: string })
    .version;
}

export function nsh(args: string[], cwd: string, cache: string): void {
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
export function copySources(root: string): void {
  for (const entry of ['app', 'locales', 'package.json'])
    fs.cpSync(path.join(PLATFORM_UI_ROOT, entry), path.join(root, entry), {
      recursive: true,
      filter: (source) =>
        !/(^|[/\\])(\.nsh|tsconfig\.json|instance\.gen\.ts|push-opened\.gen\.ts|link-open\.gen\.ts)$/.test(
          source,
        ),
    });
}
