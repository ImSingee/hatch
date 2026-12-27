/**
 * The catalog of native capabilities a `native` App may declare
 * (`app.native`): device features a shell provides once, generically, and
 * an App uses only after its declaration is granted on the platform.
 *
 * This is the one definition. The manifest validates declarations against
 * it, the platform checks grants against it, and the shells carry its
 * version (`NATIVE_CAPABILITY_CATALOG_VERSION`) and ids. Shells grant NSH
 * the host calls of a capability by its prefix, `hatch.native.<id>.*`, so a
 * shell never needs a list of each capability's calls.
 *
 * Changing the catalog: add ids and param values, never rename or remove
 * them (stored grants and deployed manifests name them), and increment the
 * version with every change. Keep the shells' copies equal (a repository
 * test compares them). The rule holds from the first release that has the
 * catalog; `shortcut` and `siri` were removed before it (see
 * `DROPPED_NATIVE_CAPABILITY_IDS`).
 */

export const NATIVE_CAPABILITY_CATALOG_VERSION = 1;

/** One capability: what it may declare and whether it is sensitive. */
export type NativeCapabilityDefinition = {
  /**
   * Its static params: each a list of values from a fixed set (the App
   * declares the subset it uses). An undeclared param is an empty list.
   */
  params: Readonly<Record<string, readonly string[]>>;
  /**
   * Sensitive capabilities also need the device user's consent on each
   * device (a second gate the shell keeps). `true` for the whole
   * capability; a param name when only declaring a value of that param makes
   * it sensitive (`media` capturing the camera or microphone).
   */
  sensitive: boolean | { param: string };
  /** Declaring it without any param value asks for nothing: an error. */
  needsParam?: boolean;
  /**
   * Without any of its param values the capability is a lesser access, not an
   * empty one. A grant of values stays in effect without them when a
   * deployment declares none of them any more; that of another capability
   * lapses.
   */
  lessWithoutValues?: true;
};

/**
 * Health data types an App may read (`health` `read`). Each is one kind of
 * record with one unit, the same on every device (`docs/health.md`).
 */
export const HEALTH_DATA_TYPES = [
  'steps',
  'distance',
  'cycling-distance',
  'floors',
  'active-energy',
  'resting-energy',
  'exercise-minutes',
  'wheelchair-pushes',
  'workouts',
  'heart-rate',
  'resting-heart-rate',
  'walking-heart-rate',
  'heart-rate-variability',
  'blood-oxygen',
  'respiratory-rate',
  'vo2-max',
  'blood-pressure',
  'blood-glucose',
  'body-temperature',
  'sleep',
  'mindfulness',
  'weight',
  'height',
  'body-fat',
  'lean-body-mass',
  'water',
  'energy-eaten',
  'caffeine',
  'menstruation',
] as const;

/** Those only the device itself computes: an App never writes them. */
const READ_ONLY_HEALTH_DATA_TYPES: readonly string[] = [
  'exercise-minutes',
  'walking-heart-rate',
  'heart-rate-variability',
];

/** Health data types an App may write (`health` `write`). */
export const WRITABLE_HEALTH_DATA_TYPES = HEALTH_DATA_TYPES.filter(
  (type) => !READ_ONLY_HEALTH_DATA_TYPES.includes(type),
);

export const NATIVE_CAPABILITIES = {
  /** Work the device runs while the App is not open. */
  'background-task': { params: {}, sensitive: false },
  /** An item in the macOS menu bar. */
  'menu-bar': { params: {}, sensitive: false },
  /** A Live Activity on the lock screen and Dynamic Island. */
  'live-activity': { params: {}, sensitive: false },
  /** Native audio and video playback; `capture` records from the device. */
  media: {
    params: { capture: ['camera', 'microphone'] },
    sensitive: { param: 'capture' },
  },
  /** The App fills the screen without the shell's chrome. */
  fullscreen: { params: {}, sensitive: false },
  /** Home-screen and desktop widgets. */
  widget: { params: {}, sensitive: false },
  /**
   * HTTP requests other devices on the network make to this device: from
   * those that have the server's link, or with `access: open` from anyone.
   */
  'device-http': {
    params: { access: ['open'] },
    sensitive: true,
    lessWithoutValues: true,
  },
  /** Actions in Siri, Shortcuts and behind the client's icon (`app.actions`). */
  actions: { params: {}, sensitive: false },
  /** Alarms that ring even when the device is silenced. */
  alarm: { params: {}, sensitive: true },
  /** Health data: the types it reads, and those it writes. Neither implies the other. */
  health: {
    params: { read: HEALTH_DATA_TYPES, write: WRITABLE_HEALTH_DATA_TYPES },
    sensitive: true,
    needsParam: true,
  },
} as const satisfies Record<string, NativeCapabilityDefinition>;

export type NativeCapabilityId = keyof typeof NATIVE_CAPABILITIES;

export const NATIVE_CAPABILITY_IDS = Object.keys(
  NATIVE_CAPABILITIES,
) as NativeCapabilityId[];

/**
 * Ids that left the catalog before its first release. An App still declaring
 * one deploys as if it did not: `shortcut` became a page of the platform
 * (`hatch app shortcut`), which needs nothing from the App; `siri` became
 * `actions`, which an App declares and the user grants anew.
 */
export const DROPPED_NATIVE_CAPABILITY_IDS: ReadonlySet<string> = new Set([
  'shortcut',
  'siri',
]);

/** Static params: param name to a sorted list of distinct values. */
export type NativeCapabilityParams = Record<string, string[]>;

/** A declared or granted capability, normalized. */
export type NativeCapabilityEntry = {
  id: NativeCapabilityId;
  params: NativeCapabilityParams;
};

export function isNativeCapabilityId(id: string): id is NativeCapabilityId {
  return Object.hasOwn(NATIVE_CAPABILITIES, id);
}

/** The host-call pattern that grants every call of capability `id`. */
export function nativeCapabilityHostPattern(id: NativeCapabilityId): string {
  return `hatch.native.${id}.*`;
}

/**
 * Check `params` against capability `id`: every name a param of it, every
 * value one of that param's values. Returns the normalized params (sorted
 * distinct values, empty lists dropped) or the reasons they are wrong.
 */
export function normalizeNativeCapabilityParams(
  id: NativeCapabilityId,
  params: Record<string, readonly string[]> | undefined,
):
  | { ok: true; params: NativeCapabilityParams }
  | { ok: false; errors: string[] } {
  const definition: NativeCapabilityDefinition = NATIVE_CAPABILITIES[id];
  const errors: string[] = [];
  const out: NativeCapabilityParams = {};
  for (const [name, values] of Object.entries(params ?? {})) {
    // Own names only: `toString` and the like are not params.
    const allowed = Object.hasOwn(definition.params, name)
      ? definition.params[name]
      : undefined;
    if (!allowed) {
      const names = Object.keys(definition.params);
      errors.push(
        names.length > 0
          ? `${id} has no param "${name}"; its params are: ${names.join(', ')}`
          : `${id} takes no params`,
      );
      continue;
    }
    for (const value of values) {
      if (!allowed.includes(value)) {
        errors.push(
          `${id} ${name} has no value "${value}"; use: ${allowed.join(', ')}`,
        );
      }
    }
    const distinct = [...new Set(values)].sort();
    if (distinct.length > 0) out[name] = distinct;
  }
  if (
    definition.needsParam &&
    errors.length === 0 &&
    Object.keys(out).length === 0
  ) {
    const names = Object.keys(definition.params);
    errors.push(`${id} needs at least one value of: ${names.join(', ')}`);
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, params: out };
}

/** Whether `params` names only values `declared` names too. */
export function nativeParamsWithin(
  params: NativeCapabilityParams,
  declared: NativeCapabilityParams,
): boolean {
  return Object.entries(params).every(([name, values]) =>
    values.every((value) => declared[name]?.includes(value)),
  );
}

/** The values both `a` and `b` name, per param. */
export function intersectNativeParams(
  a: NativeCapabilityParams,
  b: NativeCapabilityParams,
): NativeCapabilityParams {
  const out: NativeCapabilityParams = {};
  for (const [name, values] of Object.entries(a)) {
    const shared = values.filter((value) => b[name]?.includes(value));
    if (shared.length > 0) out[name] = shared;
  }
  return out;
}

/** Whether capability `id` with `params` needs the device user's consent. */
export function isNativeCapabilitySensitive(
  id: NativeCapabilityId,
  params: NativeCapabilityParams,
): boolean {
  const { sensitive } = NATIVE_CAPABILITIES[id] as NativeCapabilityDefinition;
  if (typeof sensitive === 'boolean') return sensitive;
  return (params[sensitive.param]?.length ?? 0) > 0;
}
