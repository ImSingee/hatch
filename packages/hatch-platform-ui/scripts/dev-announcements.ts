/**
 * Plays the central server's announcements: writes them to
 * `app/dev/announcements.gen.ts` (gitignored), and the dev harness (started,
 * or reloaded by `nsh run`) reports them with `announcements.changed`, in
 * the picker and signed in, until they are cleared. Without a file it writes
 * an example; a file (or `-`) holds the event's payload
 * (`docs/platform-ui-host.md`, "Announcements").
 *
 *   pnpm platform-ui:announcements
 *   pnpm platform-ui:announcements ./announcements.json
 *   pnpm platform-ui:announcements --clear
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { readAnnouncementsChanged } from '../app/host/contract.ts';
import { NO_ANNOUNCEMENTS, PLATFORM_UI_ROOT } from './prepare.ts';

const target = path.join(PLATFORM_UI_ROOT, 'app/dev/announcements.gen.ts');

const EXAMPLE = {
  announcements: [
    {
      id: 'example',
      severity: 'critical',
      title: { en: 'Update Hatch now', 'zh-CN': '请立即更新 Hatch' },
      body: {
        en: 'This version has **a security problem**. Update to 0.2.0.\n\n- Your data is safe.\n- [What happened](https://example.com/what)',
        'zh-CN':
          '这个版本有**安全问题**，请更新到 0.2.0。\n\n- 你的数据是安全的。\n- [详细说明](https://example.com/what)',
      },
      actions: [
        {
          label: { en: 'Get the update', 'zh-CN': '获取更新' },
          url: 'https://example.com/update',
        },
      ],
    },
  ],
};

const { values, positionals } = parseArgs({
  options: { clear: { type: 'boolean' } },
  allowPositionals: true,
});

if (values.clear) {
  fs.writeFileSync(target, NO_ANNOUNCEMENTS);
  console.log('cleared: the harness announces nothing');
  process.exit(0);
}
if (positionals.length > 1) {
  console.error('Supply one file, or none for the example.');
  process.exit(2);
}
const [file] = positionals;
const given: unknown = file
  ? JSON.parse(fs.readFileSync(file === '-' ? 0 : file, 'utf8'))
  : EXAMPLE;
// What the UI will show of it.
const event = readAnnouncementsChanged(given);
if (event.announcements.length === 0) {
  console.error('The UI can show none of these; nothing was written.');
  process.exit(2);
}
fs.writeFileSync(
  target,
  `// Written by scripts/dev-announcements.ts.
export const DEV_ANNOUNCEMENTS: unknown = ${JSON.stringify(event)};
`,
);
console.log(
  `the dev harness announces: ${event.announcements.map(({ id }) => id).join(', ')}`,
);
