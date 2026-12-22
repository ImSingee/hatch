/**
 * Lays out one of the clients' device test pages (`app/dev/<page>.tsx`) as
 * the entry of a package root of its own, for their scripts to publish with
 * a test key: with the host calls it reports to its test through, which the
 * platform UI's own grant does not have.
 *
 *   tsx packages/hatch-platform-ui/scripts/prepare-device-page.ts <page> <root>
 */
import fs from 'node:fs';
import path from 'node:path';
import { prepareAppRoot } from '../../../sdk-internal/ui/gallery/prepare.ts';
import { PLATFORM_UI_ROOT } from './prepare.ts';

/** The pages, each with the host calls it makes. */
const PAGES: Record<string, { name: string; host: string[] }> = {
  'first-frame': { name: 'First frame', host: ['test.layout', 'test.done'] },
  'a11y-tree': { name: 'Accessibility tree', host: [] },
};

const [name, root] = process.argv.slice(2);
const page = PAGES[name ?? ''];
if (!name || !page || !root) {
  throw new Error(
    `usage: prepare-device-page.ts <${Object.keys(PAGES).join('|')}> <root>`,
  );
}

fs.mkdirSync(path.join(root, 'app'), { recursive: true });
fs.copyFileSync(
  path.join(PLATFORM_UI_ROOT, `app/dev/${name}.tsx`),
  path.join(root, 'app/main.tsx'),
);
prepareAppRoot(root, {
  id: `dev.hatch.test.${name}`,
  name: page.name,
  ...(page.host.length > 0 ? { capabilities: { host: page.host } } : {}),
});
