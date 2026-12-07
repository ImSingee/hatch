/**
 * The glance components and the JSX runtime they share. A component is a
 * plain function from props to a node of the glance format
 * (`packages/hatch-platform-api/glance.ts`), so a backend file renders a
 * layout with `/** @jsxImportSource @hatch/app/glance *\/` at its top.
 */
import type {
  GlanceAlign,
  GlanceColor,
  GlanceIcon,
  GlanceIconSize,
  GlanceNode,
  GlanceSpace,
  GlanceStack,
  GlanceTextStyle,
  GlanceWeight,
} from '../../../packages/hatch-platform-api/glance.js';

export type {
  GlanceAlign,
  GlanceColor,
  GlanceIcon,
  GlanceIconSize,
  GlanceNode,
  GlanceSpace,
  GlanceTextStyle,
  GlanceWeight,
};

/** Marks a fragment's stack, so a parent stack takes its children. */
const FRAGMENT = Symbol('glance.fragment');

/** What may appear between tags: nodes, text, and nothing (`false`, `null`). */
export type GlanceChild =
  | GlanceNode
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly GlanceChild[];

type Fragment = GlanceStack & { [FRAGMENT]?: true };

function flatten(children: GlanceChild, into: (GlanceNode | string)[] = []) {
  if (Array.isArray(children)) {
    for (const child of children as readonly GlanceChild[]) {
      flatten(child, into);
    }
  } else if (typeof children === 'string') {
    into.push(children);
  } else if (typeof children === 'number') {
    into.push(String(children));
  } else if (children && typeof children === 'object') {
    const node = children as Fragment;
    if (node[FRAGMENT]) flatten(node.children, into);
    else into.push(node);
  }
  return into;
}

/** The text between a component's tags, joined. */
function childText(children: GlanceChild): string | undefined {
  const parts = flatten(children);
  if (parts.some((part) => typeof part !== 'string')) {
    throw new TypeError('Only text can go between <Text> or <Button> tags.');
  }
  return parts.length ? parts.join('') : undefined;
}

/** Child nodes; text between a stack's tags becomes a `text` node. */
function childNodes(children: GlanceChild): GlanceNode[] {
  return flatten(children).map((part) =>
    typeof part === 'string' ? { type: 'text', text: part } : part,
  );
}

/** Drop `undefined` fields, so a node has only what was set. */
function node<T extends GlanceNode>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, field]) => field !== undefined),
  ) as T;
}

export type TextProps = {
  /** The text; a bound value replaces it. */
  children?: GlanceChild;
  /** A `data` key whose value is shown instead of the text. */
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

export function Text({ children, ...props }: TextProps): GlanceNode {
  return node({ type: 'text', text: childText(children), ...props });
}

export type ImageProps = {
  /** One of the glance icons (a subset of `@hatch/ui`'s Tabler icons). */
  icon: GlanceIcon;
  /** `sm` 14, `md` 20 (default), `lg` 28 points. */
  size?: GlanceIconSize;
  color?: GlanceColor;
};

export function Image(props: ImageProps): GlanceNode {
  return node({ type: 'image', ...props });
}

export type StackProps = {
  /** `h` a row, `v` a column, `z` layers (the first child at the back). */
  axis: 'h' | 'v' | 'z';
  /** Default `sm`. */
  spacing?: GlanceSpace;
  /** Cross-axis alignment; default `start` (`center` for `z`). */
  align?: GlanceAlign;
  padding?: GlanceSpace;
  children?: GlanceChild;
};

export function Stack({ children, ...props }: StackProps): GlanceNode {
  return node({ type: 'stack', ...props, children: childNodes(children) });
}

export function HStack(props: Omit<StackProps, 'axis'>): GlanceNode {
  return Stack({ ...props, axis: 'h' });
}

export function VStack(props: Omit<StackProps, 'axis'>): GlanceNode {
  return Stack({ ...props, axis: 'v' });
}

export function ZStack(props: Omit<StackProps, 'axis'>): GlanceNode {
  return Stack({ ...props, axis: 'z' });
}

export type SpacerProps = {
  /** A fixed gap; without it the spacer takes the free space. */
  size?: GlanceSpace;
};

export function Spacer(props: SpacerProps = {}): GlanceNode {
  return node({ type: 'spacer', ...props });
}

export type ProgressProps = {
  /** 0-1. */
  value?: number;
  /** A `data` key holding the value. */
  bind?: string;
  label?: string;
  color?: GlanceColor;
};

export function Progress(props: ProgressProps): GlanceNode {
  return node({ type: 'progress', ...props });
}

export type GaugeProps = {
  value?: number;
  /** A `data` key holding the value. */
  bind?: string;
  /** Default 0. */
  min?: number;
  /** Default 1; greater than `min`. */
  max?: number;
  /** Short text in the gauge's center. */
  label?: string;
  color?: GlanceColor;
};

export function Gauge(props: GaugeProps): GlanceNode {
  return node({ type: 'gauge', ...props });
}

export type ButtonProps = {
  /**
   * The id `onGlanceAction` receives (`@hatch/app/native`): lowercase
   * letters, digits, `.`, `_` and `-`. A tap runs the App on the device
   * without opening it.
   */
  action: string;
  /** The label, between the tags. */
  children: GlanceChild;
  icon?: GlanceIcon;
  color?: GlanceColor;
};

export function Button({ children, ...props }: ButtonProps): GlanceNode {
  return node({ type: 'button', label: childText(children) ?? '', ...props });
}

type Component<P> = (props: P) => GlanceNode;

/** Render a component; the JSX runtime calls this for every tag. */
export function jsx<P>(
  type: Component<P>,
  props: P,
  _key?: unknown,
): GlanceNode {
  if (typeof type !== 'function') {
    throw new TypeError('Glance layouts use the @hatch/app/glance components.');
  }
  return type(props);
}

/**
 * `<>…</>`: its children go into the parent stack; as a whole layout it is
 * a column.
 */
export function Fragment({ children }: { children?: GlanceChild }): GlanceNode {
  const fragment: Fragment = {
    type: 'stack',
    axis: 'v',
    children: childNodes(children),
  };
  Object.defineProperty(fragment, FRAGMENT, { value: true });
  return fragment;
}

export declare namespace JSX {
  type Element = GlanceNode;
  type ElementType = Component<never>;
  interface ElementChildrenAttribute {
    children: unknown;
  }
  // Glance has no intrinsic elements: every tag is a component.
  interface IntrinsicElements {}
}
