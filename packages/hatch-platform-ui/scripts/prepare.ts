/**
 * Lays the platform UI's root out for NSH, as `prepareAppRoot` does for an
 * App: `@hatch/ui` from `sdk-internal/ui/src`, the generated `nsh.json`
 * (the grant below) and `app/tsconfig.json`. It also writes the dev
 * harness's `app/dev/instance.gen.ts` as signed out and
 * `app/dev/push-opened.gen.ts` empty where there are none, so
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

export const PLATFORM_UI_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

/**
 * What the platform UI may do. Declared capabilities deny the rest.
 * `network`: any instance a user signs in to, whose origin is known only
 * at run time. `webview`: the Desk's web widgets, each in a web view of
 * that instance (`allowOrigin`, also known only at run time). `picker`:
 * photos and files for attachments. `openUrl`: links where the host has no
 * `url.open`.
 */
export function platformUiCapabilities(): Record<string, unknown> {
  return {
    host: [...GRANTED_HOST_CALLS],
    network: { hosts: ['*'] },
    webview: { runtimeOrigin: true },
    picker: true,
    openUrl: { schemes: ['https', 'http', 'mailto'] },
  };
}

/** The dev harness's opened push while none was named
 * (`pnpm platform-ui:push-opened`). */
export const NO_PUSH_OPENED = `// Written by scripts/prepare.ts; \`pnpm platform-ui:push-opened\` fills it in.
export const DEV_PUSH_OPENED: unknown = null;
`;

/** The dev harness's instance while nobody signed in. */
export const SIGNED_OUT_INSTANCE = `// Written by scripts/prepare.ts; \`pnpm platform-ui:sign-in\` fills it in.
export const DEV_INSTANCE: unknown = null;
`;

export function preparePlatformUi(root: string): void {
  prepareAppRoot(root, {
    id: 'dev.hatch.platform-ui',
    name: 'Hatch',
    capabilities: platformUiCapabilities(),
  });
  const instance = path.join(root, 'app/dev/instance.gen.ts');
  if (!fs.existsSync(instance))
    fs.writeFileSync(instance, SIGNED_OUT_INSTANCE, { mode: 0o600 });
  const pushOpened = path.join(root, 'app/dev/push-opened.gen.ts');
  if (!fs.existsSync(pushOpened)) fs.writeFileSync(pushOpened, NO_PUSH_OPENED);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  preparePlatformUi(PLATFORM_UI_ROOT);
  console.log('platform UI prepared');
}
