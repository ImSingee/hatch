// @ts-self-types="./glance.d.ts"
/**
 * `@hatch/app/glance`: home-screen widgets, Live Activities and the macOS
 * menu bar item of a native App, from its backend. Write layouts with the
 * components in a `.tsx` file that starts with the JSX pragma
 * `@jsxImportSource @hatch/app/glance` (in a block comment), then send them
 * with `glance.widgets`, `glance.liveActivities` and `glance.menuBar`. The
 * App needs the `widget`, `live-activity` or `menu-bar` native capability,
 * declared and granted. Uses the platform-injected `HATCH_GLANCE_URL` and
 * `HATCH_SIGNING_SECRET` unless overridden.
 */
import type {
  GlanceActivityFamily,
  GlanceValue,
  GlanceWidgetFamily,
} from '../../../packages/hatch-platform-api/glance.js';
import type { GlanceElement } from './glance-jsx.js';
import { hmacHeaders, runtimeEnv } from './signing.js';

export {
  Button,
  Fragment,
  Gauge,
  HStack,
  Image,
  Menu,
  MenuDivider,
  MenuItem,
  Progress,
  Spacer,
  Stack,
  Text,
  VStack,
  ZStack,
} from './glance-jsx.js';
export type {
  ButtonProps,
  GaugeProps,
  GlanceAlign,
  GlanceChild,
  GlanceColor,
  GlanceElement,
  GlanceIcon,
  GlanceIconSize,
  GlanceNode,
  GlanceSpace,
  GlanceTextStyle,
  GlanceWeight,
  ImageProps,
  MenuItemProps,
  MenuProps,
  ProgressProps,
  SpacerProps,
  StackProps,
  TextProps,
} from './glance-jsx.js';
export type {
  GlanceActivityFamily,
  GlanceValue,
  GlanceWidgetFamily,
} from '../../../packages/hatch-platform-api/glance.js';

/** Values nodes bind to with `bind`: at most 32 keys. */
export type GlanceData = Record<string, GlanceValue>;

export type GlanceWidgetInput = {
  /**
   * One layout per widget size: `small`, `medium`, `large`. A size the
   * document lacks shows the first of these it has.
   */
  layouts: Partial<Record<GlanceWidgetFamily, GlanceElement>>;
  data?: GlanceData;
  /** The App route a tap outside the buttons opens, such as `/today`. */
  route?: string;
};

export type GlanceWidget = {
  /** The widget id the App chose: lowercase letters, digits and `-`. */
  id: string;
  updatedAt: string;
};

/** The Live Activity's lock screen, banner and Dynamic Island layouts. */
export type GlanceActivityLayouts = Partial<
  Record<GlanceActivityFamily, GlanceElement>
> & {
  /** The lock screen and the banner; also the island held open, unless `expanded` is given. */
  lock: GlanceElement;
};

export type GlanceActivityAlert = {
  title: string;
  body: string;
};

export type GlanceActivityStartInput = {
  /**
   * The App's own name for the activity, such as `order-1042`, to update
   * and end it by. At most one active activity of the App has it.
   */
  key?: string;
  layouts: GlanceActivityLayouts;
  data?: GlanceData;
  route?: string;
  /** Shown as a notification when the activity starts (iOS needs one). */
  alert: GlanceActivityAlert;
  /** When the content is out of date; iOS then dims it. */
  staleAt?: Date | string;
  /** 0-100: which of the App's activities the island prefers. */
  relevance?: number;
};

/** An activity, by the id `start` returned or by the App's `key`. */
export type GlanceActivityRef = { id: string } | { key: string };

/**
 * New content: `layouts`, `data` and `route` each replace the current
 * value when given and keep it when omitted.
 */
export type GlanceActivityUpdateInput = GlanceActivityRef & {
  layouts?: GlanceActivityLayouts;
  data?: GlanceData;
  route?: string | null;
  /** Alerts the people the update reaches. */
  alert?: GlanceActivityAlert;
  staleAt?: Date | string | null;
  relevance?: number;
};

export type GlanceActivityEndInput = GlanceActivityRef & {
  /** The final content, shown until the activity is dismissed. */
  layouts?: GlanceActivityLayouts;
  data?: GlanceData;
  /**
   * When it leaves the lock screen; past or now removes it at once. By
   * default iOS decides (up to 4 hours), and Android shows it for 15 minutes.
   */
  dismissAt?: Date | string;
};

export type GlanceActivity = {
  id: string;
  key: string | null;
  state: 'active' | 'ended';
  /**
   * ISO 8601, by the platform's clock: when it started, last changed and
   * ended. An activity iOS ended after 8 hours ended 8 hours after its
   * start, or at its last change if one written after that waited for it;
   * an ended activity's `updatedAt` equals its `endedAt`.
   */
  startedAt: string;
  updatedAt: string;
  endedAt: string | null;
};

/**
 * Where a push went. iOS: devices addressed, accepted by APNs, refused.
 * Nothing is pushed to Android, so it is always `unsupported`: the Android app
 * reads the activities itself.
 */
export type GlanceDelivery = {
  ios: { devices: number; sent: number; failed: number };
  android: 'unsupported';
};

export type GlanceActivityResult = {
  activity: GlanceActivity;
  delivery: GlanceDelivery;
};

export type GlanceMenuBarInput = {
  /**
   * What the menu bar shows: an `<Image>`, a `<Text>`, or an `<HStack>` of
   * an `<Image>` and then a `<Text>`. Set no color, size or style: the menu
   * bar decides how its items look. Macs draw 24 characters of the text.
   */
  bar: GlanceElement;
  /** The `<Menu>` a click opens, above the rows Hatch adds itself. */
  menu?: GlanceElement;
  data?: GlanceData;
  /** The App route Hatch's own row that opens the App opens. */
  route?: string;
};

export type GlanceMenuBarItem = {
  /** When the item last changed; sending the same one again leaves it. */
  updatedAt: string;
};

export class GlanceError extends Error {
  readonly status: number;
  /** The platform's stable code, such as `GLANCE_NOT_GRANTED`. */
  readonly code: string | undefined;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'GlanceError';
    this.status = status;
    this.code = code;
  }
}

export type GlanceRequestOptions = {
  url?: string;
  signingSecret?: string;
  signal?: AbortSignal;
};

async function post<T>(
  path: string,
  payload: unknown,
  options: GlanceRequestOptions,
): Promise<T> {
  const base = options.url ?? runtimeEnv('HATCH_GLANCE_URL');
  const secret = options.signingSecret ?? runtimeEnv('HATCH_SIGNING_SECRET');
  if (!base || !secret) {
    throw new GlanceError(
      'Glance is unavailable: declare the widget, live-activity or menu-bar native capability and a backend.',
      0,
    );
  }
  const body = JSON.stringify(payload);
  const response = await fetch(`${base.replace(/\/+$/, '')}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(await hmacHeaders(secret, body)),
    },
    body,
    signal: options.signal,
  });
  const text = await response.text();
  if (!response.ok) {
    let error: { code?: string; message?: string } = {};
    try {
      error = (JSON.parse(text) as { error?: typeof error }).error ?? {};
    } catch {
      // Not the platform's JSON error: keep the text.
    }
    throw new GlanceError(
      error.message ?? (text || `Glance request failed (${response.status})`),
      response.status,
      error.code,
    );
  }
  return JSON.parse(text) as T;
}

const iso = (value: Date | string | null | undefined) =>
  value instanceof Date ? value.toISOString() : value;

export const glance = {
  widgets: {
    /**
     * Store a widget's layout. Devices draw it the next time the widget
     * reloads; the widget id is the App's choice.
     */
    update(
      id: string,
      input: GlanceWidgetInput,
      options: GlanceRequestOptions = {},
    ): Promise<{ widget: GlanceWidget }> {
      return post('/widgets/update', { id, ...input }, options);
    },
    /** Forget a widget's layout; devices show it empty. */
    remove(
      id: string,
      options: GlanceRequestOptions = {},
    ): Promise<{ removed: boolean }> {
      return post('/widgets/remove', { id }, options);
    },
  },
  menuBar: {
    /**
     * Show the App's item in the menu bar of every signed-in Mac, or replace
     * it; send it whole each time. One App has one item, the same for every
     * user, and it stays until `remove`, also while the App is not open.
     */
    update(
      { bar, menu, data, route }: GlanceMenuBarInput,
      options: GlanceRequestOptions = {},
    ): Promise<{ item: GlanceMenuBarItem }> {
      return post(
        '/menu-bar/update',
        { layouts: { bar, menu }, data, route },
        options,
      );
    },
    /** Take the App's item out of the menu bar. */
    remove(options: GlanceRequestOptions = {}): Promise<{ removed: boolean }> {
      return post('/menu-bar/remove', {}, options);
    },
  },
  liveActivities: {
    /** Start a Live Activity on every signed-in iOS device. */
    start(
      input: GlanceActivityStartInput,
      options: GlanceRequestOptions = {},
    ): Promise<GlanceActivityResult> {
      return post(
        '/live-activities/start',
        { ...input, staleAt: iso(input.staleAt) },
        options,
      );
    },
    update(
      input: GlanceActivityUpdateInput,
      options: GlanceRequestOptions = {},
    ): Promise<GlanceActivityResult> {
      return post(
        '/live-activities/update',
        { ...input, staleAt: iso(input.staleAt) },
        options,
      );
    },
    end(
      input: GlanceActivityEndInput,
      options: GlanceRequestOptions = {},
    ): Promise<GlanceActivityResult> {
      return post(
        '/live-activities/end',
        { ...input, dismissAt: iso(input.dismissAt) },
        options,
      );
    },
  },
};
