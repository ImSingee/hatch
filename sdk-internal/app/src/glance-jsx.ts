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
  GlanceMenuEntry,
  GlanceMenuNode,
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

/**
 * What a component renders to. TSX cannot tell one tag's type from
 * another's, so a tag in the wrong place (a `<Menu>` in a widget) is refused
 * when it renders or by the platform, not by TypeScript.
 */
export type GlanceElement = GlanceNode | GlanceMenuNode;

/** What may appear between tags: nodes, text, and nothing (`false`, `null`). */
export type GlanceChild =
  | GlanceElement
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly GlanceChild[];

type Fragment = GlanceStack & { [FRAGMENT]?: true };

function flatten(children: GlanceChild, into: (GlanceElement | string)[] = []) {
  if (Array.isArray(children)) {
    for (const child of children as readonly GlanceChild[]) {
      flatten(child, into);
    }
  } else if (typeof children === 'string') {
    into.push(children);
  } else if (typeof children === 'number') {
    into.push(String(children));
  } else if (children && typeof children === 'object') {
    const node = children as GlanceElement;
    if ((node as Fragment)[FRAGMENT])
      flatten((node as Fragment).children, into);
    else into.push(node);
  }
  return into;
}

/** The text between a component's tags, joined. */
function childText(
  children: GlanceChild,
  refusal = 'Only text can go between <Text> or <Button> tags.',
): string | undefined {
  const parts = flatten(children);
  if (parts.some((part) => typeof part !== 'string')) {
    throw new TypeError(refusal);
  }
  return parts.length ? parts.join('') : undefined;
}

/** Child nodes; text between a stack's tags becomes a `text` node. */
function childNodes(children: GlanceChild): GlanceNode[] {
  return flatten(children).map((part) =>
    typeof part === 'string'
      ? { type: 'text', text: part }
      : // The platform refuses a menu's tags here, naming the place.
        (part as GlanceNode),
  );
}

/** The rows of a menu or a submenu. */
function childRows(children: GlanceChild): GlanceMenuEntry[] {
  return flatten(children).map((part) => {
    if (
      typeof part === 'string' ||
      (part.type !== 'menu-item' && part.type !== 'menu-divider')
    )
      throw new TypeError(
        'Only <MenuItem> and <MenuDivider> can go in a menu.',
      );
    return part;
  });
}

/** Drop `undefined` fields, so a node has only what was set. */
function node<T extends GlanceElement>(value: T): T {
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

export type MenuProps = {
  /** `<MenuItem>` and `<MenuDivider>`: at most 50, submenus included. */
  children?: GlanceChild;
};

/** The menu a menu bar item opens (`glance.menuBar`). */
export function Menu({ children }: MenuProps): GlanceElement {
  return { type: 'menu', children: childRows(children) };
}

export type MenuItemProps = {
  /**
   * The item's text, at most 200 characters, which Hatch draws shorter; its
   * submenu's items when `label` names it.
   */
  children?: GlanceChild;
  /** The item's text when it opens a submenu, as long as any item's. */
  label?: string;
  icon?: GlanceIcon;
  /**
   * The id `onGlanceAction` receives (`@hatch/app/native`): lowercase
   * letters, digits, `.`, `_` and `-`. Choosing it runs the App without
   * opening it.
   */
  action?: string;
  /** The App route it opens, such as `/week`. */
  route?: string;
  /** Draws a check mark. */
  checked?: boolean;
  /** Dimmed, and cannot be chosen. */
  disabled?: boolean;
};

/**
 * A row of a menu. It has an `action`, a `route` or a submenu; with none of
 * them it is a line of text.
 */
export function MenuItem({
  children,
  label,
  ...props
}: MenuItemProps): GlanceElement {
  if (label === undefined)
    return node({
      type: 'menu-item',
      label:
        childText(
          children,
          'Only text can go between <MenuItem> tags; name a submenu with label.',
        ) ?? '',
      ...props,
    });
  const rows = childRows(children);
  return node({
    type: 'menu-item',
    label,
    ...props,
    children: rows.length ? rows : undefined,
  });
}

/** A line between the rows of a menu. */
export function MenuDivider(): GlanceElement {
  return { type: 'menu-divider' };
}

type Component<P> = (props: P) => GlanceElement;

/** Render a component; the JSX runtime calls this for every tag. */
export function jsx<P>(
  type: Component<P>,
  props: P,
  _key?: unknown,
): GlanceElement {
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
  type Element = GlanceElement;
  type ElementType = Component<never>;
  interface ElementChildrenAttribute {
    children: unknown;
  }
  // Glance has no intrinsic elements: every tag is a component.
  interface IntrinsicElements {}
}
