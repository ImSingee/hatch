/**
 * Glance layouts: the small view trees an App shows outside its own window,
 * in a home-screen widget, in a Live Activity (lock screen and Dynamic
 * Island) and in the macOS menu bar. Types, the fixed vocabularies, limits
 * and the validator shared by the platform (which checks every tree an App
 * sends), the App SDK (which builds trees from TSX) and the tests that keep the shells' interpreters
 * (`clients/phone-core/ios/HatchGlance`, `clients/phone-core/android/glance`) in step.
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

/** The native capabilities whose content an App's backend sends. */
export const GLANCE_CAPABILITIES = [
  'widget',
  'live-activity',
  'menu-bar',
] as const;
export type GlanceCapability = (typeof GLANCE_CAPABILITIES)[number];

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

/** A menu bar item's parts: `bar` (required) and the `menu` a click opens. */
export const GLANCE_MENU_BAR_FAMILIES = ['bar', 'menu'] as const;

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

/**
 * A row of a menu bar item's menu. It does one thing: run the App for
 * `action`, open the App at `route`, or open a submenu (`children`). With
 * none of them it is a line of text.
 */
export type GlanceMenuItem = {
  type: 'menu-item';
  label: string;
  icon?: GlanceIcon;
  /** The id the App's handler receives; the App does not open. */
  action?: string;
  /** The App route it opens. */
  route?: string;
  /** Its submenu, which has none itself. */
  children?: GlanceMenuEntry[];
  /** Draws a check mark. */
  checked?: boolean;
  /** Dimmed, and cannot be chosen. */
  disabled?: boolean;
};

export type GlanceMenuDivider = { type: 'menu-divider' };
export type GlanceMenuEntry = GlanceMenuItem | GlanceMenuDivider;
export type GlanceMenu = { type: 'menu'; children: GlanceMenuEntry[] };
/** The nodes only a menu bar item's `menu` has. */
export type GlanceMenuNode = GlanceMenu | GlanceMenuEntry;

/** What the menu bar itself shows: an icon, a text, or an icon and a text. */
export type GlanceMenuBarLabel =
  | GlanceMenuBarIcon
  | GlanceMenuBarText
  | {
      type: 'stack';
      axis: 'h';
      children: [GlanceMenuBarIcon, GlanceMenuBarText];
    };
type GlanceMenuBarIcon = Pick<GlanceImage, 'type' | 'icon'>;
type GlanceMenuBarText = Pick<GlanceText, 'type' | 'text' | 'bind'>;

/** An App's item in the macOS menu bar: the same document, its own parts. */
export type GlanceMenuBarDocument = {
  v: typeof GLANCE_VERSION;
  layouts: { bar: GlanceMenuBarLabel; menu?: GlanceMenu };
  data?: Record<string, GlanceValue>;
  /** The App route the host's own "open" row opens. */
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
  /** Characters of a `text`, a menu item's label or a data string. */
  textLength: 200,
  /** Characters of a label (button, progress, gauge). */
  labelLength: 64,
  /** Keys of `data`. */
  dataKeys: 32,
  /** Characters of `route`. */
  routeLength: 512,
  /** UTF-8 bytes of a widget or menu bar document as JSON. */
  widgetBytes: 16 * 1024,
  /** Characters of a menu bar item's text a host draws. */
  menuBarTextLength: 24,
  /** Rows of a menu, its dividers and submenus included. */
  menuRows: 50,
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

export type GlanceValidation<T = GlanceDocument> =
  | { ok: true; document: T }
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

  actionField(node: Record<string, unknown>, path: string) {
    if (
      typeof node.action !== 'string' ||
      !GLANCE_ACTION_ID.test(node.action)
    ) {
      this.fail(
        `${path}.action`,
        'must be an action id (lowercase letters, digits, ., _ or -; at most 64)',
      );
    }
  }

  /** An icon a node may go without. */
  iconField(node: Record<string, unknown>, path: string) {
    if (node.icon !== undefined && !oneOf(GLANCE_ICONS, node.icon)) {
      this.fail(
        `${path}.icon`,
        'must be one of the glance icons (GLANCE_ICONS)',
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
        this.actionField(value, path);
        this.iconField(value, path);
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

/** An App route, such as `/today`. */
function checkRoute(checker: Checker, route: unknown, path: string) {
  if (
    typeof route !== 'string' ||
    route.length > GLANCE_LIMITS.routeLength ||
    !route.startsWith('/')
  ) {
    checker.fail(
      path,
      `must be an App route starting with / (at most ${GLANCE_LIMITS.routeLength} characters)`,
    );
  }
}

/**
 * Check what every document has, with `checkLayouts` for its layouts and
 * `maxBytes` for its size as JSON.
 */
function checkDocument<T>(
  value: unknown,
  checkLayouts: (checker: Checker, layouts: Record<string, unknown>) => void,
  maxBytes: number | null,
): GlanceValidation<T> {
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
  if (!isRecord(value.layouts)) {
    checker.fail('layouts', 'must be an object of family to layout');
  } else {
    checkLayouts(checker, value.layouts);
  }
  if (value.data !== undefined) checkData(checker, value.data, 'data');
  if (value.route !== undefined) checkRoute(checker, value.route, 'route');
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
    maxBytes !== null &&
    glanceUtf8Bytes(JSON.stringify(value)) > maxBytes
  ) {
    checker.fail('$', `is larger than ${maxBytes} bytes as JSON`);
  }
  return checker.issues.length
    ? { ok: false, issues: checker.issues }
    : { ok: true, document: value as T };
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
  const families: readonly string[] =
    surface === 'widget' ? GLANCE_WIDGET_FAMILIES : GLANCE_ACTIVITY_FAMILIES;
  return checkDocument(
    value,
    (checker, layouts) => {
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
    },
    surface === 'widget' ? GLANCE_LIMITS.widgetBytes : null,
  );
}

/**
 * Fields a menu bar label takes: the menu bar decides its colors, its size
 * and its spacing, so every other field is refused rather than ignored.
 */
const MENU_BAR_LABEL_FIELDS: Record<string, readonly string[]> = {
  text: ['type', 'text', 'bind'],
  image: ['type', 'icon'],
  stack: ['type', 'axis', 'children'],
};

function checkMenuBarLabel(checker: Checker, value: unknown, path: string) {
  const shape = () =>
    checker.fail(
      path,
      'must be an icon (image), a text, or an h stack of an icon and then a text',
    );
  const part = (node: unknown, at: string) => {
    checker.node(node, at, 1);
    if (!isRecord(node)) return;
    const fields = MENU_BAR_LABEL_FIELDS[String(node.type)] ?? [];
    for (const key of Object.keys(node)) {
      if (
        !fields.includes(key) &&
        NODE_FIELDS[node.type as GlanceNodeType]?.includes(key)
      )
        checker.fail(
          `${at}.${key}`,
          'cannot be set: the menu bar decides how its items look',
        );
    }
  };
  if (!isRecord(value)) {
    shape();
  } else if (value.type === 'image' || value.type === 'text') {
    part(value, path);
  } else if (
    value.type === 'stack' &&
    value.axis === 'h' &&
    Array.isArray(value.children) &&
    value.children.length === 2 &&
    (value.children[0] as { type?: unknown } | null)?.type === 'image' &&
    (value.children[1] as { type?: unknown } | null)?.type === 'text'
  ) {
    for (const key of Object.keys(value)) {
      if (!MENU_BAR_LABEL_FIELDS.stack.includes(key))
        checker.fail(
          `${path}.${key}`,
          'cannot be set: the menu bar decides how its items look',
        );
    }
    value.children.forEach((child, index) =>
      part(child, `${path}.children[${index}]`),
    );
  } else {
    shape();
  }
}

const MENU_ITEM_FIELDS = [
  'type',
  'label',
  'icon',
  'action',
  'route',
  'children',
  'checked',
  'disabled',
];

/** The rows of a menu, or of an item's submenu (`inItem`). */
function checkMenuRows(
  checker: Checker,
  rows: unknown,
  path: string,
  inItem = false,
) {
  if (!Array.isArray(rows)) {
    checker.fail(path, 'must be an array of menu items and dividers');
    return;
  }
  if (rows.length === 0) checker.fail(path, 'needs at least one menu item');
  rows.forEach((row, index) => {
    const at = `${path}[${index}]`;
    checker.nodes += 1;
    if (!isRecord(row)) {
      checker.fail(at, 'must be a menu item or a divider');
      return;
    }
    if (row.type === 'menu-divider') {
      for (const key of Object.keys(row)) {
        if (key !== 'type')
          checker.fail(`${at}.${key}`, 'is not a field of menu-divider');
      }
      return;
    }
    if (row.type !== 'menu-item') {
      checker.fail(`${at}.type`, 'must be one of: menu-item, menu-divider');
      return;
    }
    for (const key of Object.keys(row)) {
      if (!MENU_ITEM_FIELDS.includes(key))
        checker.fail(`${at}.${key}`, 'is not a field of menu-item');
    }
    // It may show what a user wrote; hosts draw a long one shorter.
    checker.stringField(row, at, 'label', GLANCE_LIMITS.textLength, true);
    checker.iconField(row, at);
    for (const field of ['checked', 'disabled']) {
      if (row[field] !== undefined && typeof row[field] !== 'boolean')
        checker.fail(`${at}.${field}`, 'must be a boolean');
    }
    const does = ['action', 'route', 'children'].filter(
      (field) => row[field] !== undefined,
    );
    if (does.length > 1)
      checker.fail(at, `has ${does.join(' and ')}: an item does one thing`);
    if (row.action !== undefined) checker.actionField(row, at);
    if (row.route !== undefined) checkRoute(checker, row.route, `${at}.route`);
    if (row.children === undefined) return;
    if (inItem) checker.fail(`${at}.children`, 'a submenu has no submenus');
    else checkMenuRows(checker, row.children, `${at}.children`, true);
  });
}

/**
 * Check the document of an App's menu bar item: as
 * `validateGlanceDocument`, with the parts `bar` and `menu`.
 */
export function validateGlanceMenuBar(
  value: unknown,
): GlanceValidation<GlanceMenuBarDocument> {
  return checkDocument(
    value,
    (checker, layouts) => {
      for (const part of Object.keys(layouts)) {
        if (!oneOf(GLANCE_MENU_BAR_FAMILIES, part))
          checker.fail(
            `layouts.${part}`,
            `is not a part of a menu bar item; use: ${GLANCE_MENU_BAR_FAMILIES.join(', ')}`,
          );
      }
      if (layouts.bar === undefined)
        checker.fail('layouts.bar', 'is required for a menu bar item');
      else checkMenuBarLabel(checker, layouts.bar, 'layouts.bar');
      const menu = layouts.menu;
      if (menu === undefined) return;
      if (!isRecord(menu) || menu.type !== 'menu') {
        checker.fail('layouts.menu', 'must be a menu');
        return;
      }
      for (const key of Object.keys(menu)) {
        if (key !== 'type' && key !== 'children')
          checker.fail(`layouts.menu.${key}`, 'is not a field of menu');
      }
      const before = checker.nodes;
      checkMenuRows(checker, menu.children, 'layouts.menu.children');
      if (checker.nodes - before > GLANCE_LIMITS.menuRows)
        checker.fail(
          'layouts.menu',
          `has more than ${GLANCE_LIMITS.menuRows} rows`,
        );
    },
    GLANCE_LIMITS.widgetBytes,
  );
}

/** The issues as one line each, for error messages. */
export function glanceIssuesText(issues: readonly GlanceIssue[]): string {
  return issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ');
}
