/**
 * `hatch-app.json`: the one input of an app of its own made for one App. It
 * holds no secret. `hatch app standalone` writes it, `prepare-app.ts` builds
 * from it and the app reads it (`StandaloneApp.swift`, `StandaloneApp.kt`).
 * Imports nothing, so Node runs it as it is on a build machine without the
 * repository's CLI.
 */

export const APP_CONFIG_FILE = 'hatch-app.json';

export type AppConfig = {
  version: 1;
  /** The App on its instance, as the platform UI's `hello.app`. */
  app: { origin: string; id: string; slug: string; name: string };
  /** What the Home Screen shows. */
  name: string;
  /** A square PNG beside this file. */
  icon: string;
  /** Each kind of app the folder is for; at least one. */
  ios?: {
    bundleId: string;
    /** The App uses health data: the app asks for HealthKit, which its App
     * ID then needs. */
    health?: true;
  };
  android?: { applicationId: string };
};

export class AppConfigError extends Error {}

/** Leaves room for `.dev.NotificationService` in the 155 an App ID may have. */
const ID_MAX = 128;

/** What is wrong with `value` for either system, once its shape is right. */
const ownIdProblem = (value: string) =>
  /^app\.hatch(\.|$)/i.test(value)
    ? 'must be your own: ids under app.hatch belong to Hatch'
    : null;

/** What is wrong with `value` as the bundle id of such an app, or null. */
export function bundleIdProblem(value: string): string | null {
  // It is the app's URL scheme too, which starts with a letter.
  if (
    value.length > ID_MAX ||
    !/^[A-Za-z][A-Za-z0-9-]*(\.[A-Za-z0-9-]+)+$/.test(value)
  )
    return `must be a reverse-DNS id of at most ${ID_MAX} characters, such as com.example.todo (letters, digits, hyphens and dots, starting with a letter)`;
  return ownIdProblem(value);
}

/**
 * What is wrong with `value` as the application id of such an app, or null.
 * Android takes no hyphen and no part that starts with a digit. It is the
 * URL scheme too, which has no `_`, and which Android compares by case while
 * browsers write it in lower case. Any such id is a valid bundle id.
 */
export function applicationIdProblem(value: string): string | null {
  if (
    value.length > ID_MAX ||
    !/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/.test(value)
  )
    return `must be a reverse-DNS id of at most ${ID_MAX} characters, such as com.example.todo (lower-case letters, digits and dots, each part starting with a letter)`;
  return ownIdProblem(value);
}

/** What is wrong with `value` as the name under the icon, or null. */
export function appNameProblem(value: string): string | null {
  return value.trim() !== value ||
    !value ||
    value.length > 100 ||
    /\p{Cc}/u.test(value)
    ? 'must be 1 to 100 characters on one line, without spaces around them'
    : null;
}

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

/** Whether only a development build can reach `origin` (plain http). */
export const isDevelopmentOrigin = (origin: string) =>
  origin.startsWith('http://');

/**
 * An instance's origin as every client writes it, or null for anything else.
 * `packages/hatch-platform-ui/origin-vectors.json` holds the cases: the app
 * stops at launch on an address the build took and its host does not.
 */
export function instanceOrigin(value: string): string | null {
  const shape =
    /^https?:\/\/([a-z0-9.-]+|\[[0-9a-f:.]+\])(:\d{1,5})?\/?$/i.test(value);
  if (!shape || value.length > 300 || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol === 'http:' && !LOOPBACK.includes(url.hostname)) return null;
  return url.origin;
}

/** A PNG's size from its header, or null when `bytes` is no PNG. */
export function pngSize(
  bytes: Uint8Array,
): { width: number; height: number } | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || signature.some((byte, i) => bytes[i] !== byte))
    return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

type Fields = Record<string, unknown>;

/** Reads the file's text; throws an `AppConfigError` that names the field. */
export function parseAppConfig(text: string): AppConfig {
  const fail = (field: string, problem: string): never => {
    throw new AppConfigError(`${APP_CONFIG_FILE}: ${field} ${problem}.`);
  };
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    fail('it', 'is not valid JSON');
  }
  const object = (value: unknown, field: string): Fields =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Fields)
      : fail(field, 'must be an object');
  const string = (value: unknown, field: string): string =>
    typeof value === 'string' ? value : fail(field, 'must be a string');
  const checked = (field: string, value: string, problem: string | null) =>
    problem === null ? value : fail(field, problem);

  const file = object(root, 'it');
  if (file.version !== 1) fail('version', 'must be 1');
  const app = object(file.app, 'app');
  if (file.ios === undefined && file.android === undefined)
    fail('it', 'must have ios, android or both');
  const systemId = <Key extends string>(
    system: 'ios' | 'android',
    key: Key,
    problem: (value: string) => string | null,
  ) => {
    const field = `${system}.${key}`;
    const value = string(object(file[system], system)[key], field);
    return { [key]: checked(field, value, problem(value)) } as Record<
      Key,
      string
    >;
  };
  const health = (value: unknown): { health?: true } => {
    if (value === undefined || value === false) return {};
    return value === true
      ? { health: true }
      : fail('ios.health', 'must be true or false');
  };
  const id = (field: 'id' | 'slug') => {
    const value = string(app[field], `app.${field}`);
    return checked(
      `app.${field}`,
      value,
      /^[A-Za-z0-9_-]{1,191}$/.test(value)
        ? null
        : `must be the App's ${field}`,
    );
  };
  const origin = string(app.origin, 'app.origin');
  const name = string(file.name, 'name');
  const icon = string(file.icon, 'icon');
  const appName = string(app.name, 'app.name');
  return {
    version: 1,
    app: {
      origin: checked(
        'app.origin',
        origin,
        instanceOrigin(origin) === origin
          ? null
          : 'must be the instance as https://host[:port], or http:// on localhost for a development build',
      ),
      id: id('id'),
      slug: id('slug'),
      name: checked(
        'app.name',
        appName,
        appName.trim() ? null : 'must not be empty',
      ),
    },
    name: checked('name', name, appNameProblem(name)),
    icon: checked(
      'icon',
      icon,
      /^[^/\\]+\.png$/i.test(icon) ? null : 'must name a PNG beside the file',
    ),
    ...(file.ios === undefined
      ? {}
      : {
          ios: {
            ...systemId('ios', 'bundleId', bundleIdProblem),
            ...health(object(file.ios, 'ios').health),
          },
        }),
    ...(file.android === undefined
      ? {}
      : {
          android: systemId('android', 'applicationId', applicationIdProblem),
        }),
  };
}
