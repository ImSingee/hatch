/**
 * Lays the platform UI's root out for NSH, as `prepareAppRoot` does for an
 * App: `@hatch/ui` from `sdk-internal/ui/src`, the generated `nsh.json`
 * (the grant below) and `app/tsconfig.json`. It also writes the dev
 * harness's `app/dev/instance.gen.ts` as signed out where there is none, so
 * `nsh check app/dev.tsx` runs before anyone signs in. None of these are
 * committed.
 *
 *   pnpm platform-ui:prepare
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareAppRoot } from '../../../sdk-internal/ui/gallery/prepare.ts';
import { GRANTED_HOST_CALLS } from '../app/host/contract.ts';
import { PLATFORM_UI_NAME, PLATFORM_UI_NSH_APP_ID } from './identity.ts';

export const PLATFORM_UI_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

/**
 * What the platform UI may do. Declared capabilities deny the rest.
 * `network`: any instance a user signs in to, whose origin is known only
 * at run time. `picker`: photos and files for attachments. `openUrl`: links
 * where the host has no `url.open`. Every field is written out, as `nsh
 * publish` writes them into the package, so the instance's build can check
 * the package declares exactly these (`scripts/build-platform-ui.ts`).
 */
export function platformUiCapabilities(): Record<string, unknown> {
  return {
    network: { hosts: ['*'], http: [] },
    process: { execute: [], exit: false, env: [] },
    fs: { read: [], write: [] },
    statusBar: false,
    clipboard: false,
    picker: true,
    host: [...GRANTED_HOST_CALLS],
    openUrl: { schemes: ['https', 'http', 'mailto'] },
  };
}

/** The dev harness's instance while nobody signed in. */
export const SIGNED_OUT_INSTANCE = `// Written by scripts/prepare.ts; \`pnpm platform-ui:sign-in\` fills it in.
export const DEV_INSTANCE: unknown = null;
`;

export function preparePlatformUi(root: string): void {
  prepareAppRoot(root, {
    id: PLATFORM_UI_NSH_APP_ID,
    name: PLATFORM_UI_NAME,
    capabilities: platformUiCapabilities(),
  });
  const instance = path.join(root, 'app/dev/instance.gen.ts');
  if (!fs.existsSync(instance))
    fs.writeFileSync(instance, SIGNED_OUT_INSTANCE, { mode: 0o600 });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  preparePlatformUi(PLATFORM_UI_ROOT);
  console.log('platform UI prepared');
}
