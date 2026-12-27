/**
 * The NSH configuration the platform generates for a native App: the root
 * `nsh.json` and `app/tsconfig.json`. Deploys write both into the build
 * copy; the SDK delivers the App-independent part (`nativeNshBase`,
 * `nativeEntryTsconfig`) so the `hatch` CLI writes the same files into a
 * checkout, where the Agent runs `nsh check`, `nsh test` and `nsh build`.
 */
import {
  NATIVE_APP_SDK_DEFINITIONS,
  sdkImports,
} from '../../../../sdk-internal/definitions';
import {
  composeNativeNshJson,
  nativeNshPermissions,
  nativePackageHostCalls,
} from '../../../app-native-config';
import type { NativeCapabilityId } from '../../../../packages/hatch-manifest/src/native-capabilities';
import { NATIVE_PACKAGE_APP_VERSION } from '../../../app-build/format';
import { DEFAULT_ACCENT } from '../../../ui/theme/accents';
import { nshTailwind, nshTheme } from './nsh-theme';

export { nshAppId } from '../../../app-native-config';

/**
 * Host calls a native App is granted on every shell, and nothing else: no
 * network, and none of NSH's own file, clipboard or URL access
 * (`NATIVE_DEVICE_CALLS` below is what Apps have instead). A native capability
 * the App declares adds its prefix (`hatch.native.<id>.*`) to the package,
 * and `media` also NSH's `audio` (`NATIVE_CAPABILITY_NSH_PERMISSIONS`); a
 * shell grants them only while the capability is granted.
 */
export const NATIVE_HOST_CALLS = [
  'hatch.rpc',
  'hatch.data.query',
  'hatch.data.mutate',
  'hatch.data.events',
  'hatch.theme.get',
  'hatch.nav.setTitle',
  'hatch.nav.setRoute',
  'hatch.nav.open',
  'hatch.native.supports',
] as const;

/**
 * Files the user picks or saves, links, writing the clipboard and the
 * system's share sheet: every
 * native App declares them and no grant is asked for. A shell gives them only
 * to a session of the App itself, never to a widget or an engine without a
 * window, and does the work: an App sees no path, no address of its own
 * choosing and never what is on the clipboard (`docs/app-native-runtime.md`,
 * "Files, links, the clipboard and sharing").
 */
export const NATIVE_DEVICE_CALLS = [
  'hatch.files.pick',
  'hatch.files.read',
  'hatch.files.upload',
  'hatch.files.save',
  'hatch.files.cancel',
  'hatch.files.release',
  'hatch.links.open',
  'hatch.clipboard.write',
  'hatch.share.open',
] as const;

/** What every native App's package declares. */
const PACKAGE_HOST_CALLS = [...NATIVE_HOST_CALLS, ...NATIVE_DEVICE_CALLS];

/**
 * The grant a shell hands NSH for an App, as the JSON text NSH reads: the
 * host calls, plus the prefix of each native capability granted to it and
 * what NSH itself guards for it.
 */
export function nativeGrant(
  granted: readonly { id: NativeCapabilityId }[] = [],
  widgets = false,
): string {
  return JSON.stringify({
    host: nativePackageHostCalls(PACKAGE_HOST_CALLS, granted, widgets),
    ...nativeNshPermissions(granted),
  });
}

/** Whether a manifest has widgets that run from its native package. */
export function hasNativeWidgets(manifest: {
  capabilities?: { widgets?: boolean };
  widgets?: readonly { runtime?: string }[];
}): boolean {
  return (
    manifest.capabilities?.widgets === true &&
    (manifest.widgets ?? []).some((widget) => widget.runtime === 'native')
  );
}

/**
 * The capabilities a native App's signed package declares, in the form NSH
 * writes them into a package (`nsh.json` `capabilities` with every other
 * capability denied). The platform derives them from the manifest it
 * evaluated from the committed source, never from a build: a build whose
 * package declares anything else is refused. Every native App declares the
 * same host calls, plus what each native capability it declares needs: its
 * prefix, and NSH's permission for it when there is one.
 */
export function nativePackageCapabilities(manifest: {
  app?: {
    runtime?: 'native' | 'web';
    native?: readonly { id: NativeCapabilityId }[];
  };
  capabilities?: { widgets?: boolean };
  widgets?: readonly { runtime?: string }[];
}): Record<string, unknown> {
  if (manifest.app?.runtime !== 'native') {
    throw new Error('Only a native frontend has package capabilities.');
  }
  return {
    network: { hosts: [], http: [] },
    process: { execute: [], exit: false, env: [] },
    fs: { read: [], write: [] },
    statusBar: false,
    clipboard: false,
    picker: false,
    ...nativeNshPermissions(manifest.app.native),
    host: nativePackageHostCalls(
      PACKAGE_HOST_CALLS,
      manifest.app.native,
      hasNativeWidgets(manifest),
    ),
    openUrl: false,
  };
}

/** Exact `nsh.json` aliases: one per entry of every native SDK, App-root relative. */
export function nativeSdkAliases(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(sdkImports(NATIVE_APP_SDK_DEFINITIONS, 'native')).map(
      ([specifier, target]) => [specifier, `./.hatch/${target.slice(2)}`],
    ),
  );
}

/** Every key of the root `nsh.json` that is the same for all Apps. */
export function nativeNshBase(): Record<string, unknown> {
  return {
    version: NATIVE_PACKAGE_APP_VERSION,
    build: 1,
    // Declared capabilities deny everything not listed.
    capabilities: { host: PACKAGE_HOST_CALLS },
    resolve: { alias: nativeSdkAliases() },
    // Hatch is light-only until the theme-data phase adds dark presets.
    appearance: 'light',
    theme: nshTheme(DEFAULT_ACCENT),
    ...(nshTailwind() ? { tailwind: nshTailwind() } : {}),
  };
}

/** The platform-generated `nsh.json` at the App root. */
export function nativeNshJson(app: {
  id: string;
  name: string;
  entry: string;
  native?: readonly { id: NativeCapabilityId }[];
  widgets?: boolean;
}): string {
  return composeNativeNshJson(app, nativeNshBase());
}

/** The platform-generated `app/tsconfig.json` next to the entry. */
export function nativeEntryTsconfig(): string {
  const paths: Record<string, string[]> = {
    nsh: ['./.nsh/types/nsh/index.d.ts'],
    'nsh/*': ['./.nsh/types/nsh/*.d.ts'],
  };
  for (const [specifier, target] of Object.entries(nativeSdkAliases())) {
    // `.js` targets resolve to their sibling declarations; source entries
    // (`.ts`/`.tsx` libraries) are checked as they are.
    paths[specifier] = [`.${target.replace(/\.js$/, '')}`];
  }
  return `${JSON.stringify(
    {
      extends: './.nsh/tsconfig.json',
      // `resolveJsonModule`: `@hatch/ui` imports its built-in theme JSON.
      compilerOptions: {
        allowImportingTsExtensions: true,
        resolveJsonModule: true,
        paths,
      },
      include: ['**/*.ts', '**/*.tsx', '../gen/**/*.ts'],
      exclude: ['./.nsh'],
    },
    null,
    2,
  )}\n`;
}
