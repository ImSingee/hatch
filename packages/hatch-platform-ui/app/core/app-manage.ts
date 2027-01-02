/**
 * An App as its management page shows it (`GetApp`'s inspection), and what
 * that page changes (`AppService`).
 */
import { readAppParts } from './app-parts';
import type { AppParts } from './app-parts';
import { readReleases } from './app-releases';
import type { Release } from './app-releases';
import { readAppDetail } from './apps';
import type { AppSummary } from './apps';
import { UiError, mayBeDone } from './errors';
import { uploadDeadlineMs } from './instance';
import type { Instance } from './instance';
import { record } from './types';

/** Which contract of the platform the live deployment was built for. */
export type Compatibility = {
  version: number;
  latest: number;
  minimum: number;
  /** The platform still runs it. */
  supported: boolean;
  isLatest: boolean;
};

/** What the live deployment's backend may reach. */
export type NetworkAccess = {
  mode: 'blocked' | 'restricted' | 'unrestricted';
  destinations: string[];
  /** Deployed before Apps declared it. */
  undeclared: boolean;
};

export type AppManage = AppSummary & {
  /** What a test App tests and when it is deleted; `null` for any other. */
  test: { name: string; expiresAt: string } | null;
  /** `null` without a live deployment. */
  compatibility: Compatibility | null;
  /** Something was deployed once: there is source to download. */
  hasSource: boolean;
  /** `null`: the App has no backend. */
  backend: {
    mode: 'serverless' | 'long-running';
    /** `null` before the first deployment. */
    network: NetworkAccess | null;
    /** `null` as `network`. `hostAccess`: they reach what the platform's own
     * user does. */
    permissions: { flags: string[]; hostAccess: boolean } | null;
  } | null;
  /** `name`: a database is there. One without `on` was kept from before. */
  database: { on: boolean; name: string | null };
  /** The same for the database of its Data Tables; `schema`: the hash of the
   * tables it has now. */
  dataTables: { on: boolean; name: string | null; schema: string | null };
  storage: boolean;
  /** Its versions, the newest first. */
  releases: Release[];
  parts: AppParts;
};

const string = (value: unknown): string | null =>
  typeof value === 'string' && value ? value : null;
const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((one): one is string => typeof one === 'string')
    : [];
const number = (value: unknown): number =>
  typeof value === 'number' ? value : 0;

function readCompatibility(value: unknown): Compatibility | null {
  if (!record(value)) return null;
  return {
    version: number(value.version),
    latest: number(value.latestVersion),
    minimum: number(value.minimumSupportedVersion),
    supported: value.isSupported === true,
    isLatest: value.isLatest === true,
  };
}

function readTest(value: unknown): AppManage['test'] {
  if (!record(value) || !record(value.source)) return null;
  const name = string(value.source.name);
  const expiresAt = string(value.expiresAt);
  return name && expiresAt ? { name, expiresAt } : null;
}

function readNetwork(value: unknown): NetworkAccess | null {
  if (!record(value)) return null;
  const { mode } = value;
  return {
    mode: mode === 'blocked' || mode === 'restricted' ? mode : 'unrestricted',
    destinations: strings(value.destinations),
    undeclared: value.legacy === true,
  };
}

export function readAppManage(value: unknown): AppManage {
  const app = readAppDetail(value);
  const resource =
    record(value) && record(value.resource) ? value.resource : {};
  const view = record(resource.view) ? resource.view : {};
  const ops = record(view.ops) ? view.ops : {};
  const can = strings(view.capabilities);
  const backend = record(ops.backend) ? ops.backend : {};
  const permissions = backend.extraPermissions;
  return {
    ...app,
    test: readTest(view.test),
    compatibility: readCompatibility(view.compatibility),
    hasSource: string(view.currentSourceCommit) !== null,
    backend: can.includes('backend')
      ? {
          mode:
            view.backendMode === 'long-running' ? 'long-running' : 'serverless',
          network: readNetwork(backend.network),
          permissions: record(permissions)
            ? {
                flags: strings(permissions.flags),
                hostAccess: permissions.hostAccess === true,
              }
            : null,
        }
      : null,
    database: { on: can.includes('database'), name: string(view.dbName) },
    dataTables: {
      on: can.includes('dataTable'),
      name: string(view.dataDbName),
      schema: string(
        record(ops.dataTable) ? ops.dataTable.schemaHash : undefined,
      ),
    },
    storage: can.includes('storage'),
    releases: readReleases(view),
    parts: readAppParts(view),
  };
}

/** The page behind the App's icon on a phone's home screen. */
export type AppShortcut = {
  on: boolean;
  /** Where the page is; `null` while it is off. */
  url: string | null;
  /** It has a picture of its own, not the App's. */
  ownPicture: boolean;
  /** For `shortcutPicture`; `null` while it is off. */
  picture: string | null;
};

const SHORTCUT_PICTURE =
  /^\/s\/[A-Za-z0-9_-]+\/icon\.png(\?v=[A-Za-z0-9_-]+)?$/;

export function readShortcut(value: unknown): AppShortcut {
  const shortcut = record(value) ? value.shortcut : null;
  if (!record(shortcut))
    throw new UiError('invalid_response', 'The instance sent no shortcut.');
  const url = string(shortcut.url);
  const picture = string(shortcut.iconPath);
  return {
    on: shortcut.enabled === true,
    url: url && /^https?:\/\//.test(url) ? url : null,
    ownPicture: shortcut.iconSource === 'shortcut',
    picture: picture && SHORTCUT_PICTURE.test(picture) ? picture : null,
  };
}

/** `AppService`'s methods for the page of the home screen. */
const SHORTCUT_CHANGES = {
  enable: 'EnableAppShortcut',
  disable: 'DisableAppShortcut',
  rotate: 'RotateAppShortcut',
  clearPicture: 'ClearAppShortcutIcon',
} as const;
export type ShortcutChange = keyof typeof SHORTCUT_CHANGES;

/** The largest picture the instance takes. */
export const MAX_APP_PICTURE_BYTES = 4 * 1024 * 1024;

export const SLUG_MAX_LENGTH = 64;
/** What an App's address can be, as the instance checks it. */
export const isSlug = (value: string): boolean =>
  value.length <= SLUG_MAX_LENGTH && /^[a-z0-9][a-z0-9-]*$/.test(value);

/** Archiving and deleting end what runs of the App and delete its data and
 * files first, and restoring a version waits for a release under way and
 * starts what runs: the answer may take minutes. */
const LONG_CHANGE_MS = 5 * 60_000;

/** The answer of a change was lost, and the App does not show it yet: it may
 * still be under way. */
export class UnsettledError extends Error {
  constructor(cause: unknown) {
    super('The change may still be under way.', { cause });
    this.name = 'UnsettledError';
  }
}

/** Does `work`. When its answer is lost, `done` looks whether it is so.
 * `false`: it is so, though the instance failed at it, and what follows the
 * change may be missing. */
export async function settle(
  work: () => Promise<void>,
  done: () => Promise<boolean>,
): Promise<boolean> {
  try {
    await work();
    return true;
  } catch (error) {
    if (!mayBeDone(error)) throw error;
    // The instance's own failure is its last word: nothing is under way.
    const own = error instanceof UiError && error.own;
    if (await done().catch(() => false)) return !own;
    throw own ? error : new UnsettledError(error);
  }
}

/** Everything by the App's id: its slug may change meanwhile. */
export function manageRequests(instance: Pick<Instance, 'rpc' | 'image'>) {
  const call = (
    method: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs?: number,
  ) => instance.rpc('AppService', method, body, signal, timeoutMs);
  const read = async (id: string, signal?: AbortSignal): Promise<AppManage> =>
    readAppManage(await call('GetApp', { id, byAddress: true }, signal));
  /** `base64`: a PNG, JPEG or WebP picture, which the instance crops. */
  const upload = (method: string, id: string, base64: string) =>
    instance.rpc(
      'AppService',
      method,
      { id, image: base64 },
      undefined,
      uploadDeadlineMs(base64.length),
    );
  return {
    /** Makes `release` the live version. `tablesDiffer`: the App's tables stay
     * as they are now. */
    async restore(
      id: string,
      release: Release,
    ): Promise<{ tablesDiffer: boolean }> {
      let { tablesDiffer } = release;
      await settle(
        async () => {
          const answer = await call(
            'RollbackApp',
            { id, version: release.version },
            undefined,
            LONG_CHANGE_MS,
          );
          const restored = record(answer) ? answer.restored : null;
          tablesDiffer =
            record(restored) && restored.dataSchemaMismatch === true;
        },
        async () =>
          (await read(id)).releases.some(
            (one) => one.id === release.id && one.isCurrent,
          ),
      );
      return { tablesDiffer };
    },
    /** `id`: its slug too, also one it had before. */
    read,
    /** How many pins each App has, archived ones too. */
    async pinned(signal?: AbortSignal): Promise<ReadonlyMap<string, number>> {
      const answer = await instance.rpc('PinService', 'ListPins', {}, signal);
      const pins = record(answer) ? answer.appPins : null;
      const counts = new Map<string, number>();
      for (const pin of Array.isArray(pins) ? pins : []) {
        const id = record(pin) ? string(pin.appId) : null;
        if (id !== null) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      return counts;
    },
    /** At its home; nothing when it has a pin. */
    async pin(id: string): Promise<void> {
      await instance.rpc('PinService', 'PinApp', { app: id, ifAbsent: true });
    },
    /** Every pin of the App. */
    async unpin(id: string): Promise<void> {
      await instance.rpc('PinService', 'UnpinApp', { app: id });
    },
    async rename(id: string, slug: string): Promise<void> {
      await settle(
        async () => void (await call('RenameApp', { id, slug })),
        async () => (await read(id)).slug === slug,
      );
    },
    /** `false`: it shows so, but may not be complete. */
    async archive(id: string, archived: boolean): Promise<boolean> {
      const method = archived ? 'ArchiveApp' : 'UnarchiveApp';
      return settle(
        async () =>
          void (await call(method, { id }, undefined, LONG_CHANGE_MS)),
        async () => ((await read(id)).status === 'archived') === archived,
      );
    },
    /** With all its data. One that is gone already counts as deleted.
     * `false`: it is gone, but its files may not all be. */
    async remove(id: string): Promise<boolean> {
      const gone = (error: unknown) => {
        if (error instanceof UiError && error.code === 'not_found') return true;
        throw error;
      };
      return settle(
        () =>
          call('DeleteApp', { id }, undefined, LONG_CHANGE_MS).then(
            () => undefined,
            (error: unknown) => void gone(error),
          ),
        () => read(id).then(() => false, gone),
      );
    },
    /** Only one the live deployment does not use. */
    async removeDatabase(id: string): Promise<void> {
      await settle(
        async () =>
          void (await call(
            'DeleteAppSqlDatabase',
            { id },
            undefined,
            LONG_CHANGE_MS,
          )),
        async () => (await read(id)).database.name === null,
      );
    },
    /** The same for its Data Tables. */
    async removeDataTables(id: string): Promise<void> {
      await settle(
        async () =>
          void (await call(
            'DeleteAppDataTableDatabase',
            { id },
            undefined,
            LONG_CHANGE_MS,
          )),
        async () => (await read(id)).dataTables.name === null,
      );
    },
    async setIcon(id: string, base64: string): Promise<void> {
      await upload('SetAppIcon', id, base64);
    },
    async clearIcon(id: string): Promise<void> {
      await call('ClearAppIcon', { id });
    },
    async shortcut(id: string, signal?: AbortSignal): Promise<AppShortcut> {
      return readShortcut(await call('GetAppShortcut', { id }, signal));
    },
    async changeShortcut(
      id: string,
      change: ShortcutChange,
    ): Promise<AppShortcut> {
      return readShortcut(await call(SHORTCUT_CHANGES[change], { id }));
    },
    async setShortcutPicture(id: string, base64: string): Promise<AppShortcut> {
      return readShortcut(await upload('SetAppShortcutIcon', id, base64));
    },
    async shortcutPicture(
      path: string,
      signal?: AbortSignal,
    ): Promise<string | null> {
      return SHORTCUT_PICTURE.test(path) ? instance.image(path, signal) : null;
    },
  };
}
