/**
 * The per-App part of a native App's generated NSH configuration, shared by
 * the platform build and the `hatch` CLI. The platform generates everything
 * else (grant, SDK aliases, theme, Tailwind extension, the entry tsconfig)
 * and delivers it with the SDK, so a checkout and a deploy check the App
 * against the same bytes; the CLI only adds the App's name, id and entry.
 */

import {
  nativeCapabilityHostPattern,
  type NativeCapabilityId,
} from '../packages/hatch-manifest/src/native-capabilities';

/** Where the SDK delivers the generated configuration, below `.hatch/`. */
export const NATIVE_NSH_BASE_FILE = 'native/nsh.json';
export const NATIVE_ENTRY_TSCONFIG_FILE = 'native/app-tsconfig.json';

/** Written at the App root and beside the entry; never authored. */
export const NATIVE_GENERATED_FILES = ['nsh.json', 'app/tsconfig.json'];

/**
 * The NSH app id of a Hatch App: NSH scopes an App's storage by it, so the
 * mapping is reversible. Hatch ids are `[a-z0-9-]`; `x` and `-` are escaped
 * as `x` plus two hex digits (`habit-tracker` -> `habitx2dtracker`), so
 * `habit-tracker` and `habittracker` never share a namespace.
 */
export function nshAppId(appId: string): string {
  const encoded = appId.replace(
    /[^a-wyz0-9]/g,
    (char) => `x${char.charCodeAt(0).toString(16).padStart(2, '0')}`,
  );
  return `dev.hatch.app.${encoded}`;
}

/**
 * What a widget engine tells its host, as `host.post`s: whether it handles
 * refreshes (`{ supported }`) and that one finished (`{ requestId, ok }`).
 * Only the packages of Apps with native widgets declare them; the host's
 * events (`hatch.widget.units`, `hatch.widget.refresh`) need no capability.
 */
export const NATIVE_WIDGET_HOST_CALLS = [
  'hatch.widget.refreshable',
  'hatch.widget.refreshed',
] as const;

/**
 * The host calls a native App's package declares: the platform's host calls
 * every App gets (`base`), then the widget calls when the App has native
 * widgets, then the prefix of each native capability the App declares
 * (`hatch.native.<id>.*`), in declaration order. The signed package
 * declares exactly these; a shell grants the base calls (and the widget
 * calls where it hosts widgets) and only the prefixes of granted
 * capabilities, and NSH allows what both name.
 */
export function nativePackageHostCalls(
  base: readonly string[],
  native: readonly { id: NativeCapabilityId }[] | undefined,
  widgets = false,
): string[] {
  return [
    ...base,
    ...(widgets ? NATIVE_WIDGET_HOST_CALLS : []),
    ...(native ?? []).map((entry) => nativeCapabilityHostPattern(entry.id)),
  ];
}

/**
 * What NSH itself guards that a native capability brings: `media` lets the
 * App's own clips sound (`Sound`, `ClipPlayer`). The package declares it and
 * a shell grants it to an App that holds the capability; NSH allows what both
 * name.
 */
export const NATIVE_CAPABILITY_NSH_PERMISSIONS = {
  media: 'audio',
} as const satisfies Partial<Record<NativeCapabilityId, string>>;

/** NSH's own permissions for the native capabilities `native`. */
export function nativeNshPermissions(
  native: readonly { id: NativeCapabilityId }[] | undefined,
): Record<string, true> {
  return Object.fromEntries(
    Object.entries(NATIVE_CAPABILITY_NSH_PERMISSIONS)
      .filter(([id]) => native?.some((entry) => entry.id === id))
      .map(([, permission]) => [permission, true]),
  );
}

/**
 * The root `nsh.json` of an App: its name, entry and id, then `base`, with
 * what the native capabilities it declares need added to `base`'s
 * `capabilities`.
 */
export function composeNativeNshJson(
  app: {
    id: string;
    name: string;
    entry: string;
    native?: readonly { id: NativeCapabilityId }[];
    /** Whether the App has native widgets (`widgets[].runtime`). */
    widgets?: boolean;
  },
  base: Record<string, unknown>,
): string {
  const capabilities = base.capabilities as { host?: string[] } | undefined;
  return `${JSON.stringify(
    {
      name: app.name,
      // Names the App root as NSH's app directory for this entry. Without
      // it, an `App.tsx` beside the entry would make `app/` the app
      // directory, where the SDK aliases under `.hatch/` cannot be reached.
      entry: app.entry,
      id: nshAppId(app.id),
      ...base,
      ...(app.native?.length || app.widgets
        ? {
            capabilities: {
              ...capabilities,
              ...nativeNshPermissions(app.native),
              host: nativePackageHostCalls(
                capabilities?.host ?? [],
                app.native,
                app.widgets,
              ),
            },
          }
        : {}),
    },
    null,
    2,
  )}\n`;
}
