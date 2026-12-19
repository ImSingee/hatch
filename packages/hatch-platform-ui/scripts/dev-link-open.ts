/**
 * Plays a host whose user opened a `hatch:` link to a page of the signed-in
 * instance: writes the page's path to `app/dev/link-open.gen.ts`
 * (gitignored), and the dev harness started (or reloaded by `nsh run`)
 * within the next minute sends `link.open` for it, as a host does for the
 * link that launched it.
 *
 *   pnpm platform-ui:link-open /agent/<chat id>
 *   pnpm platform-ui:link-open --clear
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { NO_LINK_OPEN, PLATFORM_UI_ROOT } from './prepare.ts';

const target = path.join(PLATFORM_UI_ROOT, 'app/dev/link-open.gen.ts');

const { values, positionals } = parseArgs({
  options: { clear: { type: 'boolean' } },
  allowPositionals: true,
});

if (values.clear) {
  fs.writeFileSync(target, NO_LINK_OPEN);
  console.log('cleared');
  process.exit(0);
}
const [linkPath] = positionals;
// The UI reads the path by the link grammar; this only keeps it a path.
if (positionals.length !== 1 || !linkPath.startsWith('/')) {
  console.error('Supply one path on the instance (`/agent/c1`), or --clear.');
  process.exit(2);
}
fs.writeFileSync(
  target,
  `// Written by scripts/dev-link-open.ts.
export const DEV_LINK_OPEN: unknown = ${JSON.stringify({ path: linkPath, at: Date.now() })};
`,
);
console.log(`the dev harness opens ${linkPath} if it starts within a minute`);
