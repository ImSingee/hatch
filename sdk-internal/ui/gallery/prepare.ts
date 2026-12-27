/**
 * Lays an App root out as the platform lays out a native-runtime App (see
 * `s1-contract.md`): `@hatch/ui` materialised as an SDK package in
 * `.hatch/sdk/@hatch/ui/` (its `package.json` and `src/` as `dist/`), a
 * generated `nsh.json` with the exact host grant, the library's theme and
 * Tailwind extension inline and one alias per entry, and the
 * `app/tsconfig.json` that `nsh check` needs next to the entry. None of these
 * are committed.
 *
 *   node_modules/.bin/tsx sdk-internal/ui/gallery/prepare.ts
 *
 * prepares the gallery; tests call `prepareAppRoot` for their fixtures.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const UI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = path.join(UI, 'src');

/** The host calls the platform grants a native App (plan section 9). */
const HOST_GRANT = [
  'hatch.rpc',
  'hatch.data.query',
  'hatch.data.mutate',
  'hatch.data.events',
  'hatch.theme.get',
  'hatch.nav.setTitle',
  'hatch.nav.setRoute',
  'hatch.nav.open',
  'hatch.native.supports',
  'hatch.files.pick',
  'hatch.files.read',
  'hatch.files.upload',
  'hatch.files.save',
  'hatch.files.cancel',
  'hatch.files.release',
  'hatch.links.open',
  'hatch.clipboard.write',
  'hatch.share.open',
];

/** What an App with native widgets is granted besides (the platform's
 * `NATIVE_WIDGET_HOST_CALLS`). */
const WIDGET_GRANT = ['hatch.widget.refreshable', 'hatch.widget.refreshed'];

/**
 * `widgets`: the App has native widgets, so its root also gets
 * `@hatch/app/widget` (from `sdk-internal/app/src/widget.ts`) and the
 * widget grant, as a deploy gives such an App. `capabilities`: the whole
 * `nsh.json` grant instead of an App's, for a root that is not an App (the
 * platform UI).
 */
export function prepareAppRoot(
  root: string,
  app: {
    id: string;
    name: string;
    widgets?: boolean;
    capabilities?: Record<string, unknown>;
  },
): void {
  const target = path.join(root, '.hatch/sdk/@hatch/ui');
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  fs.copyFileSync(
    path.join(UI, 'package.json'),
    path.join(target, 'package.json'),
  );
  fs.cpSync(SOURCE, path.join(target, 'dist'), { recursive: true });
  const widgetHooks = path.join(root, '.hatch/sdk/@hatch/app/dist/widget.ts');
  if (app.widgets) {
    fs.mkdirSync(path.dirname(widgetHooks), { recursive: true });
    fs.copyFileSync(
      path.join(UI, '..', 'app', 'src', 'widget.ts'),
      widgetHooks,
    );
  }

  const read = (file: string) =>
    JSON.parse(fs.readFileSync(path.join(SOURCE, file), 'utf8')) as unknown;
  const nshJson = {
    name: app.name,
    entry: 'app/main.tsx',
    id: app.id,
    version: '1.0.0',
    build: 1,
    appearance: 'light',
    capabilities: app.capabilities ?? {
      host: [...HOST_GRANT, ...(app.widgets ? WIDGET_GRANT : [])],
    },
    theme: read('theme.json'),
    tailwind: read('tailwind.json'),
    resolve: {
      alias: {
        '@hatch/ui': './.hatch/sdk/@hatch/ui/dist/index.ts',
        '@hatch/ui/card': './.hatch/sdk/@hatch/ui/dist/card/index.ts',
        '@hatch/ui/surfaces': './.hatch/sdk/@hatch/ui/dist/surfaces.ts',
        ...(app.widgets
          ? { '@hatch/app/widget': './.hatch/sdk/@hatch/app/dist/widget.ts' }
          : {}),
      },
    },
  };
  fs.writeFileSync(
    path.join(root, 'nsh.json'),
    `${JSON.stringify(nshJson, null, 2)}\n`,
  );

  const tsconfig = {
    extends: './.nsh/tsconfig.json',
    compilerOptions: {
      allowImportingTsExtensions: true,
      resolveJsonModule: true,
      paths: {
        nsh: ['./.nsh/types/nsh/index.d.ts'],
        'nsh/*': ['./.nsh/types/nsh/*.d.ts'],
        // The other modules NSH has (`fs/promises`).
        '*': ['./.nsh/types/*.d.ts'],
        '@hatch/ui': ['../.hatch/sdk/@hatch/ui/dist/index.ts'],
        '@hatch/ui/card': ['../.hatch/sdk/@hatch/ui/dist/card/index.ts'],
        '@hatch/ui/surfaces': ['../.hatch/sdk/@hatch/ui/dist/surfaces.ts'],
        ...(app.widgets
          ? { '@hatch/app/widget': ['../.hatch/sdk/@hatch/app/dist/widget.ts'] }
          : {}),
      },
    },
    include: [
      '**/*.ts',
      '**/*.tsx',
      '../.hatch/sdk/**/*.ts',
      '../.hatch/sdk/**/*.tsx',
    ],
  };
  fs.mkdirSync(path.join(root, 'app'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'app/tsconfig.json'),
    `${JSON.stringify(tsconfig, null, 2)}\n`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  prepareAppRoot(path.dirname(fileURLToPath(import.meta.url)), {
    id: 'dev.hatch.app.ui-gallery',
    name: 'Hatch UI gallery',
  });
  console.log('gallery prepared');
}
