/**
 * Lays out the clients' first-frame test page (`app/dev/first-frame.tsx`) as
 * the entry of a package root of its own, for their scripts to publish with
 * a test key: it reports to the test through host calls that the platform
 * UI's own grant does not have.
 *
 *   tsx packages/hatch-platform-ui/scripts/prepare-first-frame.ts <root>
 */
import fs from 'node:fs';
import path from 'node:path';
import { prepareAppRoot } from '../../../sdk-internal/ui/gallery/prepare.ts';
import { PLATFORM_UI_ROOT } from './prepare.ts';

const root = process.argv[2];
if (!root) throw new Error('usage: prepare-first-frame.ts <root>');

fs.mkdirSync(path.join(root, 'app'), { recursive: true });
fs.copyFileSync(
  path.join(PLATFORM_UI_ROOT, 'app/dev/first-frame.tsx'),
  path.join(root, 'app/main.tsx'),
);
prepareAppRoot(root, {
  id: 'dev.hatch.test.first-frame',
  name: 'First frame',
  capabilities: { host: ['test.layout', 'test.done'] },
});
