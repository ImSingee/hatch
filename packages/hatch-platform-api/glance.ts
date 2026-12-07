/**
 * Glance layouts: the small view trees an App shows outside its own window,
 * in a home-screen widget and in a Live Activity (lock screen and Dynamic
 * Island). Types, the fixed vocabularies, limits and the validator shared by
 * the platform (which checks every tree an App sends), the App SDK (which
 * builds trees from TSX) and the tests that keep the shells' interpreters
 * (`mobile/native/ios/HatchGlance`, `mobile/native/android/glance`) in step.
 * No dependencies.
 *
 * A glance document carries one layout per family the App draws, plus the
 * data its nodes bind to:
 *
 * ```json
 * { "v": 1,
 *   "layouts": { "small": { "type": "text", "bind": "eta" } },
 *   "data": { "eta": "5 min" } }
 * ```
 *
 * The platform refuses what it does not know (an App learns at once that a
 * field is wrong); interpreters skip node types and fields they do not know
 * (a newer platform never breaks an older shell). Changing the format: add
 * node types, fields and values, never rename or remove them, and increment
 * `GLANCE_VERSION` only for a change an older interpreter would draw wrong.
 */

export const GLANCE_VERSION = 1;

/** Home-screen widget sizes. */
export const GLANCE_WIDGET_FAMILIES = ['small', 'medium', 'large'] as const;
/**
 * Live Activity presentations: `lock` (lock screen and banner, required),
 * the Dynamic Island's `compactLeading`, `compactTrailing` and `minimal`,
 * and `expanded` (the island held open; falls back to `lock`).
 */
export const GLANCE_ACTIVITY_FAMILIES = [
  'lock',
  'compactLeading',
  'compactTrailing',
  'minimal',
  'expanded',
] as const;
export const GLANCE_FAMILIES = [
  ...GLANCE_WIDGET_FAMILIES,
  ...GLANCE_ACTIVITY_FAMILIES,
] as const;
export type GlanceWidgetFamily = (typeof GLANCE_WIDGET_FAMILIES)[number];
export type GlanceActivityFamily = (typeof GLANCE_ACTIVITY_FAMILIES)[number];
export type GlanceFamily = (typeof GLANCE_FAMILIES)[number];

/** Where a document is shown: it decides which families it may carry. */
export type GlanceSurface = 'widget' | 'live-activity';

/**
 * Colors: the theme's roles and its hues (`packages/hatch-design-tokens`).
 * `muted` is the theme's `muted-foreground`. Shells resolve them from the
 * device's current Hatch theme, light or dark.
 */
export const GLANCE_COLORS = [
  'foreground',
  'muted',
  'primary',
  'destructive',
  'red',
  'orange',
  'amber',
  'green',
  'teal',
  'blue',
  'violet',
  'pink',
] as const;
export type GlanceColor = (typeof GLANCE_COLORS)[number];

/** Text styles, mapped to each platform's type ramp. */
export const GLANCE_TEXT_STYLES = [
  'caption',
  'footnote',
  'body',
  'headline',
  'title',
  'largeTitle',
] as const;
export type GlanceTextStyle = (typeof GLANCE_TEXT_STYLES)[number];

export const GLANCE_WEIGHTS = [
  'regular',
  'medium',
  'semibold',
  'bold',
] as const;
export type GlanceWeight = (typeof GLANCE_WEIGHTS)[number];

/** Spacing in points: none 0, xs 2, sm 4, md 8, lg 12, xl 16. */
export const GLANCE_SPACES = ['none', 'xs', 'sm', 'md', 'lg', 'xl'] as const;
export type GlanceSpace = (typeof GLANCE_SPACES)[number];
export const GLANCE_SPACE_POINTS: Record<GlanceSpace, number> = {
  none: 0,
  xs: 2,
  sm: 4,
  md: 8,
  lg: 12,
  xl: 16,
};

export const GLANCE_ALIGNS = ['start', 'center', 'end'] as const;
export type GlanceAlign = (typeof GLANCE_ALIGNS)[number];

export const GLANCE_ICON_SIZES = ['sm', 'md', 'lg'] as const;
export type GlanceIconSize = (typeof GLANCE_ICON_SIZES)[number];
/** Icon sizes in points. */
export const GLANCE_ICON_POINTS: Record<GlanceIconSize, number> = {
  sm: 14,
  md: 20,
  lg: 28,
};

/**
 * Icons a glance may draw: a fixed subset of `@hatch/ui`'s Tabler outline
 * icons, whose path data the shells' interpreters carry (generated from
 * `sdk-internal/ui/src/icons/icons.gen.ts`).
 */
export const GLANCE_ICONS = [
  'alarm',
  'alert-circle',
  'alert-triangle',
  'arrow-down',
  'arrow-right',
  'arrow-up',
  'barbell',
  'bed',
  'bell',
  'bolt',
  'calendar',
  'calendar-event',
  'camera',
  'car',
  'chart-bar',
  'chart-line',
  'check',
  'checklist',
  'circle-check',
  'circle-x',
  'clock',
  'cloud',
  'cloud-rain',
  'coffee',
  'currency-dollar',
  'device-mobile',
  'droplet',
  'flag',
  'flame',
  'gift',
  'heart',
  'heartbeat',
  'home',
  'hourglass',
  'info-circle',
  'leaf',
  'list-check',
  'lock',
  'lock-open',
  'mail',
  'map',
  'map-pin',
  'message',
  'minus',
  'moon',
  'music',
  'package',
  'phone',
  'pill',
  'plane',
  'plant',
  'player-pause',
  'player-play',
  'player-stop',
  'plus',
  'refresh',
  'rocket',
  'run',
  'shopping-cart',
  'snowflake',
  'star',
  'sun',
  'target',
  'temperature',
  'trending-down',
  'trending-up',
  'trophy',
  'truck',
  'umbrella',
  'user',
  'users',
  'wallet',
  'wifi',
  'x',
] as const;
export type GlanceIcon = (typeof GLANCE_ICONS)[number];

/** A value a node can bind to: `data[key]`. */
export type GlanceValue = string | number | boolean | null;

export type GlanceText = {
  type: 'text';
  /** Shown when `bind` is absent or its key has no value. */
  text?: string;
  /** A `data` key; its value, as text, replaces `text`. */
  bind?: string;
  style?: GlanceTextStyle;
  weight?: GlanceWeight;
  color?: GlanceColor;
  /** Most lines shown, 1-4 (default 2). */
  lines?: number;
  align?: GlanceAlign;
  /** Digits of equal width, for values that change. */
  monospacedDigits?: boolean;
};

export type GlanceImage = {
  type: 'image';
  icon: GlanceIcon;
  size?: GlanceIconSize;
  color?: GlanceColor;
};

export type GlanceStack = {
  type: 'stack';
  /** `h` a row, `v` a column, `z` layers (first child at the back). */
  axis: 'h' | 'v' | 'z';
  spacing?: GlanceSpace;
  /** Cross-axis alignment (both axes for `z`); default `start` (`center` for `z`). */
  align?: GlanceAlign;
  padding?: GlanceSpace;
  children: GlanceNode[];
};

export type GlanceSpacer = {
  type: 'spacer';
  /** A fixed gap; without it the spacer takes the free space. */
  size?: GlanceSpace;
};

export type GlanceProgress = {
  type: 'progress';
  /** 0-1. */
  value?: number;
  /** A `data` key holding the value. */
  bind?: string;
  label?: string;
  color?: GlanceColor;
};

export type GlanceGauge = {
  type: 'gauge';
  value?: number;
  bind?: string;
  /** Default 0. */
  min?: number;
  /** Default 1; greater than `min`. */
  max?: number;
  /** Short text in the gauge's center. */
  label?: string;
  color?: GlanceColor;
};

export type GlanceButton = {
  type: 'button';
  label: string;
  /**
   * The id the App's tap handler receives. A tap runs the App on the
   * device, without opening it.
   */
  action: string;
  icon?: GlanceIcon;
  color?: GlanceColor;
};

export type GlanceNode =
  | GlanceText
  | GlanceImage
  | GlanceStack
  | GlanceSpacer
  | GlanceProgress
  | GlanceGauge
  | GlanceButton;

export type GlanceNodeType = GlanceNode['type'];
export const GLANCE_NODE_TYPES = [
  'text',
  'image',
  'stack',
  'spacer',
  'progress',
  'gauge',
  'button',
] as const satisfies readonly GlanceNodeType[];

export type GlanceDocument = {
  v: typeof GLANCE_VERSION;
  layouts: Partial<Record<GlanceFamily, GlanceNode>>;
  data?: Record<string, GlanceValue>;
  /** A route in the App that a tap outside the buttons opens. */
  route?: string;
};

/** Limits the platform enforces on every document. */
export const GLANCE_LIMITS = {
  /** Nodes in one layout. */
  nodesPerLayout: 64,
  /** Nodes in all layouts together. */
  nodes: 200,
  /** Nesting of one layout (its root is depth 1). */
  depth: 8,
  /** Characters of a `text` or a data string. */
  textLength: 200,
  /** Characters of a label (button, progress, gauge). */
  labelLength: 64,
  /** Keys of `data`. */
  dataKeys: 32,
  /** Characters of `route`. */
  routeLength: 512,
  /** UTF-8 bytes of a widget document as JSON. */
  widgetBytes: 16 * 1024,
} as const;

/**
 * Bytes Apple accepts in one Live Activity push (the whole APNs payload);
 * the platform checks the payload it would send, not just the document.
 */
export const GLANCE_ACTIVITY_PUSH_BYTES = 4096;

/** `data` keys and `bind`: a letter, then letters, digits and `_`. */
export const GLANCE_DATA_KEY = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
/** Button actions: lowercase letters, digits, `.`, `_` and `-`. */
export const GLANCE_ACTION_ID = /^[a-z][a-z0-9._-]{0,63}$/;
/** Widget ids: what `widgets.update(id, ...)` names. */
export const GLANCE_WIDGET_ID = /^[a-z][a-z0-9-]{0,39}$/;
/** Live Activity keys an App chooses (`liveActivities.start({ key })`). */
export const GLANCE_ACTIVITY_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export type GlanceIssue = { path: string; message: string };

export type GlanceValidation =
  | { ok: true; document: GlanceDocument }
  | { ok: false; issues: GlanceIssue[] };

const NODE_FIELDS: Record<GlanceNodeType, readonly string[]> = {
  text: [
    'type',
    'text',
    'bind',
    'style',
    'weight',
    'color',
    'lines',
    'align',
    'monospacedDigits',
  ],
  image: ['type', 'icon', 'size', 'color'],
  stack: ['type', 'axis', 'spacing', 'align', 'padding', 'children'],
  spacer: ['type', 'size'],
  progress: ['type', 'value', 'bind', 'label', 'color'],
  gauge: ['type', 'value', 'bind', 'min', 'max', 'label', 'color'],
  button: ['type', 'label', 'action', 'icon', 'color'],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

function oneOf<T extends string>(
  values: readonly T[],
  value: unknown,
): value is T {
  return (
    typeof value === 'string' && (values as readonly string[]).includes(value)
  );
}

class Checker {
  readonly issues: GlanceIssue[] = [];
  nodes = 0;

  fail(path: string, message: string) {
    if (this.issues.length < 20) this.issues.push({ path, message });
  }

  enumField<T extends string>(
    node: Record<string, unknown>,
    path: string,
    field: string,
    values: readonly T[],
  ) {
    const value = node[field];
    if (value !== undefined && !oneOf(values, value)) {
      this.fail(`${path}.${field}`, `must be one of: ${values.join(', ')}`);
    }
  }

  stringField(
    node: Record<string, unknown>,
    path: string,
    field: string,
    max: number,
    required = false,
  ) {
    const value = node[field];
    if (value === undefined) {
      if (required) this.fail(`${path}.${field}`, 'is required');
      return;
    }
    if (typeof value !== 'string' || (required && value.length === 0)) {
      this.fail(`${path}.${field}`, 'must be a non-empty string');
    } else if (value.length > max) {
      this.fail(`${path}.${field}`, `must be at most ${max} characters`);
    }
  }

  numberField(
    node: Record<string, unknown>,
    path: string,
    field: string,
    min = -Number.MAX_VALUE,
    max = Number.MAX_VALUE,
  ) {
    const value = node[field];
    if (value === undefined) return;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      this.fail(`${path}.${field}`, 'must be a finite number');
    } else if (value < min || value > max) {
      this.fail(`${path}.${field}`, `must be between ${min} and ${max}`);
    }
  }

  bindField(node: Record<string, unknown>, path: string) {
    const bind = node.bind;
    if (
      bind !== undefined &&
      (typeof bind !== 'string' || !GLANCE_DATA_KEY.test(bind))
    ) {
      this.fail(
        `${path}.bind`,
        'must be a data key (a letter, then letters, digits or _)',
      );
    }
  }

  node(value: unknown, path: string, depth: number): void {
    if (!isRecord(value)) {
      this.fail(path, 'must be a node object');
      return;
    }
    this.nodes += 1;
    if (depth > GLANCE_LIMITS.depth) {
      this.fail(path, `nests deeper than ${GLANCE_LIMITS.depth}`);
      return;
    }
    const type = value.type;
    if (!oneOf(GLANCE_NODE_TYPES, type)) {
      this.fail(
        `${path}.type`,
        `must be one of: ${GLANCE_NODE_TYPES.join(', ')}`,
      );
      return;
    }
    for (const key of Object.keys(value)) {
      if (!NODE_FIELDS[type].includes(key)) {
        this.fail(`${path}.${key}`, `is not a field of ${type}`);
      }
    }
    this.enumField(value, path, 'color', GLANCE_COLORS);
    switch (type) {
      case 'text':
        this.stringField(value, path, 'text', GLANCE_LIMITS.textLength);
        this.bindField(value, path);
        if (value.text === undefined && value.bind === undefined) {
          this.fail(path, 'text needs text or bind');
        }
        this.enumField(value, path, 'style', GLANCE_TEXT_STYLES);
        this.enumField(value, path, 'weight', GLANCE_WEIGHTS);
        this.enumField(value, path, 'align', GLANCE_ALIGNS);
        if (
          value.lines !== undefined &&
          !(
            Number.isInteger(value.lines) &&
            (value.lines as number) >= 1 &&
            (value.lines as number) <= 4
          )
        ) {
          this.fail(`${path}.lines`, 'must be an integer from 1 to 4');
        }
        if (
          value.monospacedDigits !== undefined &&
          typeof value.monospacedDigits !== 'boolean'
        ) {
          this.fail(`${path}.monospacedDigits`, 'must be a boolean');
        }
        break;
      case 'image':
        if (!oneOf(GLANCE_ICONS, value.icon)) {
          this.fail(
            `${path}.icon`,
            'must be one of the glance icons (GLANCE_ICONS)',
          );
        }
        this.enumField(value, path, 'size', GLANCE_ICON_SIZES);
        break;
      case 'stack': {
        if (!oneOf(['h', 'v', 'z'] as const, value.axis)) {
          this.fail(`${path}.axis`, 'must be one of: h, v, z');
        }
        this.enumField(value, path, 'spacing', GLANCE_SPACES);
        this.enumField(value, path, 'padding', GLANCE_SPACES);
        this.enumField(value, path, 'align', GLANCE_ALIGNS);
        const children = value.children;
        if (!Array.isArray(children)) {
          this.fail(`${path}.children`, 'must be an array of nodes');
          break;
        }
        children.forEach((child, index) =>
          this.node(child, `${path}.children[${index}]`, depth + 1),
        );
        break;
      }
      case 'spacer':
        this.enumField(value, path, 'size', GLANCE_SPACES);
        break;
      case 'progress':
      case 'gauge':
        this.bindField(value, path);
        this.stringField(value, path, 'label', GLANCE_LIMITS.labelLength);
        if (type === 'progress') {
          this.numberField(value, path, 'value', 0, 1);
        } else {
          this.numberField(value, path, 'value');
          this.numberField(value, path, 'min');
          this.numberField(value, path, 'max');
          const min = typeof value.min === 'number' ? value.min : 0;
          const max = typeof value.max === 'number' ? value.max : 1;
          if (!(max > min))
            this.fail(`${path}.max`, 'must be greater than min');
          // Interpreters normalize by max - min, which must stay finite.
          else if (!Number.isFinite(max - min))
            this.fail(`${path}.max`, 'is too far from min');
        }
        if (value.value === undefined && value.bind === undefined) {
          this.fail(path, `${type} needs value or bind`);
        }
        break;
      case 'button':
        this.stringField(value, path, 'label', GLANCE_LIMITS.labelLength, true);
        if (
          typeof value.action !== 'string' ||
          !GLANCE_ACTION_ID.test(value.action)
        ) {
          this.fail(
            `${path}.action`,
            'must be an action id (lowercase letters, digits, ., _ or -; at most 64)',
          );
        }
        if (value.icon !== undefined && !oneOf(GLANCE_ICONS, value.icon)) {
          this.fail(
            `${path}.icon`,
            'must be one of the glance icons (GLANCE_ICONS)',
          );
        }
        break;
    }
  }
}

/** UTF-8 bytes of `text`. */
export function glanceUtf8Bytes(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

/** Check `data` alone (an update may send new data without layouts). */
export function validateGlanceData(
  data: unknown,
  path = 'data',
): GlanceIssue[] {
  const checker = new Checker();
  checkData(checker, data, path);
  return checker.issues;
}

function checkData(checker: Checker, data: unknown, path: string) {
  if (!isRecord(data)) {
    checker.fail(path, 'must be an object of key to value');
    return;
  }
  const keys = Object.keys(data);
  if (keys.length > GLANCE_LIMITS.dataKeys) {
    checker.fail(path, `has more than ${GLANCE_LIMITS.dataKeys} keys`);
  }
  for (const key of keys) {
    if (!GLANCE_DATA_KEY.test(key)) {
      checker.fail(
        `${path}.${key}`,
        'is not a data key (a letter, then letters, digits or _)',
      );
      continue;
    }
    const value = data[key];
    if (typeof value === 'string') {
      if (value.length > GLANCE_LIMITS.textLength) {
        checker.fail(
          `${path}.${key}`,
          `must be at most ${GLANCE_LIMITS.textLength} characters`,
        );
      }
    } else if (typeof value === 'number') {
      if (!Number.isFinite(value))
        checker.fail(`${path}.${key}`, 'must be a finite number');
    } else if (value !== null && typeof value !== 'boolean') {
      checker.fail(
        `${path}.${key}`,
        'must be a string, number, boolean or null',
      );
    }
  }
}

/** A surrogate without its pair. */
const UNPAIRED_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** The path of the first key or string jsonb cannot store, if any. */
function unstorableString(value: unknown, path: string): string | null {
  const bad = (text: string) =>
    text.includes('\u0000') || UNPAIRED_SURROGATE.test(text);
  if (typeof value === 'string') return bad(value) ? path : null;
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const found = unstorableString(item, `${path}[${index}]`);
      if (found) return found;
    }
    return null;
  }
  if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      const at = path === '$' ? key : `${path}.${key}`;
      if (bad(key)) return at;
      const found = unstorableString(item, at);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Check a glance document for `surface`: its shape, vocabularies and
 * limits. Returns the document as sent (it is already normalized: the
 * validator adds nothing) or the problems, each with a JSON path.
 */
export function validateGlanceDocument(
  value: unknown,
  surface: GlanceSurface,
): GlanceValidation {
  const checker = new Checker();
  if (!isRecord(value)) {
    return {
      ok: false,
      issues: [{ path: '$', message: 'must be a glance document object' }],
    };
  }
  for (const key of Object.keys(value)) {
    if (!['v', 'layouts', 'data', 'route'].includes(key)) {
      checker.fail(key, 'is not a field of a glance document');
    }
  }
  if (value.v !== GLANCE_VERSION)
    checker.fail('v', `must be ${GLANCE_VERSION}`);
  const families: readonly string[] =
    surface === 'widget' ? GLANCE_WIDGET_FAMILIES : GLANCE_ACTIVITY_FAMILIES;
  const layouts = value.layouts;
  if (!isRecord(layouts)) {
    checker.fail('layouts', 'must be an object of family to layout');
  } else {
    const names = Object.keys(layouts);
    if (names.length === 0)
      checker.fail('layouts', 'needs at least one layout');
    if (surface === 'live-activity' && !Object.hasOwn(layouts, 'lock')) {
      checker.fail('layouts.lock', 'is required for a Live Activity');
    }
    for (const family of names) {
      if (!families.includes(family)) {
        checker.fail(
          `layouts.${family}`,
          `is not a ${surface === 'widget' ? 'widget' : 'Live Activity'} family; use: ${families.join(', ')}`,
        );
        continue;
      }
      const before = checker.nodes;
      checker.node(layouts[family], `layouts.${family}`, 1);
      if (checker.nodes - before > GLANCE_LIMITS.nodesPerLayout) {
        checker.fail(
          `layouts.${family}`,
          `has more than ${GLANCE_LIMITS.nodesPerLayout} nodes`,
        );
      }
    }
    if (checker.nodes > GLANCE_LIMITS.nodes) {
      checker.fail(
        'layouts',
        `have more than ${GLANCE_LIMITS.nodes} nodes in all`,
      );
    }
  }
  if (value.data !== undefined) checkData(checker, value.data, 'data');
  if (value.route !== undefined) {
    if (
      typeof value.route !== 'string' ||
      value.route.length > GLANCE_LIMITS.routeLength ||
      !value.route.startsWith('/')
    ) {
      checker.fail(
        'route',
        `must be an App route starting with / (at most ${GLANCE_LIMITS.routeLength} characters)`,
      );
    }
  }
  // PostgreSQL's jsonb refuses U+0000 and unpaired surrogates: refuse them
  // here, where the App learns which value, not as a failed write. Only in
  // a document whose shape passed: its depth is bounded then, while a
  // refused one (say, deeply nested arrays in `data`) is not walked.
  const unstorable =
    checker.issues.length === 0 ? unstorableString(value, '$') : null;
  if (unstorable) {
    checker.fail(
      unstorable,
      'contains U+0000 or an unpaired surrogate (a string cut inside an emoji)',
    );
  }
  if (
    checker.issues.length === 0 &&
    surface === 'widget' &&
    glanceUtf8Bytes(JSON.stringify(value)) > GLANCE_LIMITS.widgetBytes
  ) {
    checker.fail(
      '$',
      `is larger than ${GLANCE_LIMITS.widgetBytes} bytes as JSON`,
    );
  }
  return checker.issues.length
    ? { ok: false, issues: checker.issues }
    : { ok: true, document: value as GlanceDocument };
}

/** The issues as one line each, for error messages. */
export function glanceIssuesText(issues: readonly GlanceIssue[]): string {
  return issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ');
}
