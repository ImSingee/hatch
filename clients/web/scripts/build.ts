/**
 * Builds the platform UI's host for browsers: `src/host.ts` as the one ES
 * module NSH's page loads (`web.host` of `nsh.json`).
 *
 *   pnpm exec tsx clients/web/scripts/build.ts [out]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const web = fileURLToPath(new URL('..', import.meta.url));

/** The release version every product version is kept at. */
function productVersion(): string {
  const file = path.join(web, '../../packages/hatch-cli/package.json');
  return (JSON.parse(fs.readFileSync(file, 'utf8')) as { version: string })
    .version;
}

export async function buildWebHost(out: string): Promise<void> {
  await build({
    entryPoints: [path.join(web, 'src/host.ts')],
    outfile: out,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['chrome120', 'firefox128', 'safari17'],
    minify: true,
    define: { __HATCH_VERSION__: JSON.stringify(productVersion()) },
    logLevel: 'warning',
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = path.resolve(process.argv[2] ?? path.join(web, 'dist/host.js'));
  await buildWebHost(out);
  console.log(`web host -> ${out} (${fs.statSync(out).size} bytes)`);
}
