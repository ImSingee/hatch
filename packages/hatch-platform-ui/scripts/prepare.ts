/**
 * Lays the platform UI's root out for NSH, as `prepareAppRoot` does for an
 * App: `@hatch/ui` from `sdk-internal/ui/src`, the generated `nsh.json`
 * (the grant below) and `app/tsconfig.json`, with the Desk's design on phones
 * and its fonts. It also writes the dev
 * harness's `app/dev/instance.gen.ts` as signed out, and
 * `app/dev/push-opened.gen.ts`, `app/dev/link-open.gen.ts`,
 * `app/dev/fold.gen.ts` and `app/dev/announcements.gen.ts` empty, where there
 * are none, so
 * `nsh check app/dev.tsx` runs before anyone signs in. None of these are
 * committed.
 *
 *   pnpm platform-ui:prepare
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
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
 * at run time. `webview`: the Desk's web widgets, each in a web view of
 * that instance (`allowOrigin`, also known only at run time). `picker`:
 * photos and files for attachments. `openUrl`: links where the host has no
 * `url.open`. The instance's build declares exactly this in `nsh.json` and
 * checks the package grants the same, in whatever form `nsh publish` writes
 * it (`scripts/build-platform-ui.ts`), so a grant added here reaches the
 * signed package with no other edit.
 */
export function platformUiCapabilities(): Record<string, unknown> {
  return {
    network: { hosts: ['*'], http: [] },
    webview: { runtimeOrigin: true },
    process: { execute: [], exit: false, env: [] },
    fs: { read: [], write: [] },
    statusBar: false,
    clipboard: false,
    picker: true,
    host: [...GRANTED_HOST_CALLS],
    openUrl: { schemes: ['https', 'http', 'mailto'] },
  };
}

/** The dev harness's opened push while none was named
 * (`pnpm platform-ui:push-opened`). */
export const NO_PUSH_OPENED = `// Written by scripts/prepare.ts; \`pnpm platform-ui:push-opened\` fills it in.
export const DEV_PUSH_OPENED: unknown = null;
`;

/** The dev harness's opened link while none was named
 * (`pnpm platform-ui:link-open`). */
export const NO_LINK_OPEN = `// Written by scripts/prepare.ts; \`pnpm platform-ui:link-open\` fills it in.
export const DEV_LINK_OPEN: unknown = null;
`;

/** The dev harness's display while no fold was named
 * (`pnpm platform-ui:fold`): one that does not fold. */
export const NO_FOLD = `// Written by scripts/prepare.ts; \`pnpm platform-ui:fold\` fills it in.
export const DEV_FOLD: unknown = null;
`;

/** The dev harness while there is nothing to announce
 * (`pnpm platform-ui:announcements`). */
export const NO_ANNOUNCEMENTS = `// Written by scripts/prepare.ts; \`pnpm platform-ui:announcements\` fills it in.
export const DEV_ANNOUNCEMENTS: unknown = null;
`;

/** `@hatch/ui` draws in the Desk's design on iOS and Android here, and only
 * here: an App keeps the platform's habits (`core/desk-phone.ts`). */
export const DESK_ON_PHONES = `// Written by packages/hatch-platform-ui/scripts/prepare.ts.
export const DESK_ON_PHONES: boolean = true;
`;

/** The faces of the Desk's type the phones load (`app/phone-fonts.ts`): one
 * file a weight, since the systems' text engines name a variable font's
 * weights each their own way. */
const PHONE_FACES = {
  '500Medium': 'nunito-500.ttf',
  '600SemiBold': 'nunito-600.ttf',
  '700Bold': 'nunito-700.ttf',
  '800ExtraBold': 'nunito-800.ttf',
};

function copyPhoneFonts(root: string): void {
  const source = path.dirname(
    createRequire(import.meta.url).resolve(
      '@expo-google-fonts/nunito/package.json',
    ),
  );
  const target = path.join(root, 'app/fonts');
  fs.mkdirSync(target, { recursive: true });
  for (const [face, file] of Object.entries(PHONE_FACES))
    fs.copyFileSync(
      path.join(source, face, `Nunito_${face}.ttf`),
      path.join(target, file),
    );
}

/** The dev harness's instance while nobody signed in. */
export const SIGNED_OUT_INSTANCE = `// Written by scripts/prepare.ts; \`pnpm platform-ui:sign-in\` fills it in.
export const DEV_INSTANCE: unknown = null;
`;

/**
 * `capabilities` is the grant `nsh.json` declares; the instance's build
 * passes the one it also checks the package against, so both are the same
 * value.
 */
export function preparePlatformUi(
  root: string,
  capabilities: Record<string, unknown> = platformUiCapabilities(),
): void {
  prepareAppRoot(root, {
    id: PLATFORM_UI_NSH_APP_ID,
    name: PLATFORM_UI_NAME,
    capabilities,
  });
  fs.writeFileSync(
    path.join(root, '.hatch/sdk/@hatch/ui/dist/core/desk-phone.ts'),
    DESK_ON_PHONES,
  );
  copyPhoneFonts(root);
  const instance = path.join(root, 'app/dev/instance.gen.ts');
  if (!fs.existsSync(instance))
    fs.writeFileSync(instance, SIGNED_OUT_INSTANCE, { mode: 0o600 });
  const pushOpened = path.join(root, 'app/dev/push-opened.gen.ts');
  if (!fs.existsSync(pushOpened)) fs.writeFileSync(pushOpened, NO_PUSH_OPENED);
  const linkOpen = path.join(root, 'app/dev/link-open.gen.ts');
  if (!fs.existsSync(linkOpen)) fs.writeFileSync(linkOpen, NO_LINK_OPEN);
  const fold = path.join(root, 'app/dev/fold.gen.ts');
  if (!fs.existsSync(fold)) fs.writeFileSync(fold, NO_FOLD);
  const announcements = path.join(root, 'app/dev/announcements.gen.ts');
  if (!fs.existsSync(announcements))
    fs.writeFileSync(announcements, NO_ANNOUNCEMENTS);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  preparePlatformUi(PLATFORM_UI_ROOT);
  console.log('platform UI prepared');
}
