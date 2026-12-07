/**
 * Plays a host whose user opened a notification's push: writes the
 * notification to `app/dev/push-opened.gen.ts` (gitignored), and the dev
 * harness started (or reloaded by `nsh run`) within the next minute sends
 * `push.opened` for it, as a host does for the push that launched it.
 *
 *   pnpm platform-ui:push-opened <notification id>
 *   pnpm platform-ui:push-opened --clear
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { NO_PUSH_OPENED, PLATFORM_UI_ROOT } from './prepare.ts';

const target = path.join(PLATFORM_UI_ROOT, 'app/dev/push-opened.gen.ts');

const { values, positionals } = parseArgs({
  options: { clear: { type: 'boolean' } },
  allowPositionals: true,
});

if (values.clear) {
  fs.writeFileSync(target, NO_PUSH_OPENED);
  console.log('cleared');
  process.exit(0);
}
const [notificationId] = positionals;
if (positionals.length !== 1 || !/^[A-Za-z0-9_-]{1,64}$/.test(notificationId)) {
  console.error('Supply one notification id, or --clear.');
  process.exit(2);
}
fs.writeFileSync(
  target,
  `// Written by scripts/dev-push-opened.ts.
export const DEV_PUSH_OPENED: unknown = ${JSON.stringify({ notificationId, at: Date.now() })};
`,
);
console.log(
  `the dev harness opens ${notificationId} if it starts within a minute`,
);
