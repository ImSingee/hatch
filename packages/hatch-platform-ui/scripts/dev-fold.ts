/**
 * Plays a display that folds, as an iPhone Duo's inner display does: writes
 * the fold to `app/dev/fold.gen.ts` (gitignored), and the dev harness
 * (started, or reloaded by `nsh run`) reports it with `window.changed` until
 * it is cleared. The fold runs top to bottom at `x` points from the left of
 * the window, `width` points wide (default 20); `--state` is `flat` (the
 * default) or `halfOpened`, and `--horizontal` makes it run left to right at
 * `x` points from the top.
 *
 *   pnpm platform-ui:fold 435
 *   pnpm platform-ui:fold 435 20 --state halfOpened
 *   pnpm platform-ui:fold --clear
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { readWindowChanged } from '../app/host/contract.ts';
import { NO_FOLD, PLATFORM_UI_ROOT } from './prepare.ts';

const target = path.join(PLATFORM_UI_ROOT, 'app/dev/fold.gen.ts');

const { values, positionals } = parseArgs({
  options: {
    clear: { type: 'boolean' },
    state: { type: 'string', default: 'flat' },
    horizontal: { type: 'boolean' },
  },
  allowPositionals: true,
});

if (values.clear) {
  fs.writeFileSync(target, NO_FOLD);
  console.log('cleared: the harness reports no fold');
  process.exit(0);
}
const [at, wide = '20'] = positionals;
const x = Number(at);
const width = Number(wide);
if (
  positionals.length < 1 ||
  positionals.length > 2 ||
  !Number.isFinite(x) ||
  !Number.isFinite(width) ||
  width < 0
) {
  console.error(
    'Supply where the fold is (points) and optionally its width, or --clear.',
  );
  process.exit(2);
}
// A host that folds lengthwise reports a fold as tall as the window; the
// harness takes 10,000 points for "the whole window".
const LENGTH = 10_000;
const event = {
  folds: [
    {
      bounds: values.horizontal
        ? { x: 0, y: x, width: LENGTH, height: width }
        : { x, y: 0, width, height: LENGTH },
      orientation: values.horizontal ? 'horizontal' : 'vertical',
      state: values.state,
      occludes: false,
    },
  ],
};
// The contract reads a state it does not know as `flat`; the harness
// writes only the two it knows.
if (values.state !== 'flat' && values.state !== 'halfOpened') {
  console.error('--state is flat or halfOpened.');
  process.exit(2);
}
// What the UI will read, so a fold it would reject is not written.
readWindowChanged(event);
fs.writeFileSync(
  target,
  `// Written by scripts/dev-fold.ts.
export const DEV_FOLD: unknown = ${JSON.stringify(event)};
`,
);
console.log(
  `the dev harness reports a ${event.folds[0].orientation} fold at ${x} points`,
);
