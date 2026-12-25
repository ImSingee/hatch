/**
 * Build the App with a native widget that the Windows tests show
 * (`sdk-internal/ui/test/fixtures/widget`), as a deploy builds one, into
 * `clients/desktop/target/test-widget`:
 *
 *   node_modules/.bin/tsx clients/desktop/scripts/build-test-widget.ts
 *
 * It takes the NSH CLI `build-platform-ui.ts` takes.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareAppRoot } from '../../../sdk-internal/ui/gallery/prepare.ts';
import { nshBinary, run } from './build-platform-ui.ts';

const out = fileURLToPath(new URL('../target/test-widget', import.meta.url));
const fixture = fileURLToPath(
  new URL('../../../sdk-internal/ui/test/fixtures/widget', import.meta.url),
);
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'hatch-test-widget-'));
try {
  const root = path.join(work, 'root');
  fs.cpSync(fixture, root, { recursive: true });
  prepareAppRoot(root, {
    id: 'dev.hatch.test.widget',
    name: 'widget',
    widgets: true,
  });
  fs.rmSync(out, { recursive: true, force: true });
  run(
    nshBinary(),
    ['build', 'app/__hatch_entry.tsx', '-o', out],
    root,
    path.join(work, 'cache'),
  );
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
console.log(`the test widget built into ${out}`);
