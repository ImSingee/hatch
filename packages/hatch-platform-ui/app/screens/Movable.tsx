/**
 * An entry the mouse takes to another place among its kind: a row of a list,
 * or a tile of a grid. A line shows where it would go. A finger's long press
 * opens the entry's menu, which moves it too.
 */
import { View, cleanup, context, platform } from 'nsh';
import type { JSX } from 'nsh';
import { signal } from '@hatch/ui';

export type Side = 'before' | 'after';
type Box = {
  origin: { x: number; y: number };
  size: { width: number; height: number };
};

/** The entries of a grid, for one let go between them. */
type Tiles = {
  /** Where each is laid out. */
  boxes: Map<string, Box>;
  /** Where one over none of them would go. */
  place: () => { id: string; side: Side } | null;
};
const TilesContext = context<Tiles | null>(null);

/** The id of an entry of `kind` that is dragged. */
const idOf = (value: unknown, kind: string): string | null =>
  typeof value === 'object' &&
  value !== null &&
  'movable' in value &&
  value.movable === kind &&
  'id' in value &&
  typeof value.id === 'string'
    ? value.id
    : null;

/** How far `at` is from a line's stretch, and 0 on it. */
const away = (at: number, from: number, length: number) =>
  Math.max(from - at, at - from - length, 0);

/** The tile nearest to a point, in the nearest row, and the point's side of
 * it: past the last one of a row is after it. */
function nearest(
  boxes: ReadonlyMap<string, Box>,
  { x, y }: { x: number; y: number },
): { id: string; side: Side } | null {
  let best: { id: string; side: Side; down: number; across: number } | null =
    null;
  for (const [id, { origin, size }] of boxes) {
    const down = away(y, origin.y, size.height);
    const across = away(x, origin.x, size.width);
    if (
      best &&
      (down > best.down || (down === best.down && across >= best.across))
    )
      continue;
    const side = x < origin.x + size.width / 2 ? 'before' : 'after';
    best = { id, side, down, across };
  }
  return best && { id: best.id, side: best.side };
}

/** Around a grid of `Movable`s: one let go between two of them, or in the
 * empty end of a row, goes to the nearest place. */
export function MovableTiles(props: {
  kind: string;
  /** The entry `id` was let go before or after `other`. */
  onPlace: (id: string, side: Side, other: string) => void;
  children: () => JSX.Element;
}) {
  const boxes = new Map<string, Box>();
  const place = signal<ReturnType<Tiles['place']>>(null);
  const content = () => (
    <TilesContext.Provider value={{ boxes, place }}>
      {props.children()}
    </TilesContext.Provider>
  );
  if (!platform.desktop) return content();
  return (
    <View
      class="self-stretch"
      canDrop={(value) => idOf(value, props.kind) !== null}
      onDragOver={(event) => {
        const to = nearest(boxes, event);
        // Beside itself it stays where it is.
        place.set(to?.id === idOf(event.value, props.kind) ? null : to);
      }}
      onDragLeave={() => place.set(null)}
      onDrop={(event) => {
        place.set(null);
        const id = idOf(event.value, props.kind);
        const to = nearest(boxes, event);
        if (id !== null && to && to.id !== id)
          props.onPlace(id, to.side, to.id);
      }}
    >
      {content()}
    </View>
  );
}

export function Movable(props: {
  /** What it is: only entries of one kind go among each other. */
  kind: string;
  id: string;
  /** Whether the entries follow each other down or across. */
  along: 'down' | 'across';
  /** The entry `id` was let go before or after this one. */
  onPlace: (id: string, side: Side) => void;
  children: JSX.Element;
}) {
  if (!platform.desktop) return props.children;
  const tiles = TilesContext();
  const { id: own } = props;
  cleanup(() => tiles?.boxes.delete(own));
  const over = signal<Side | null>(null);
  const line = () => {
    const near = tiles?.place();
    return over() ?? (near?.id === own ? near.side : null);
  };
  const across = props.along === 'across';
  const sideAt = (event: {
    x: number;
    y: number;
    width: number;
    height: number;
  }) =>
    (across ? event.x < event.width / 2 : event.y < event.height / 2)
      ? 'before'
      : 'after';
  const at = () =>
    across
      ? `inset-y-0 w-0.5 ${line() === 'after' ? 'right-0' : 'left-0'}`
      : `inset-x-0 h-0.5 ${line() === 'after' ? 'bottom-0' : 'top-0'}`;
  return (
    <View
      class="min-w-0"
      dragValue={{ movable: props.kind, id: own }}
      canDrop={(value) => {
        const id = idOf(value, props.kind);
        return id !== null && id !== own;
      }}
      onDragOver={(event) => over.set(sideAt(event))}
      onDragLeave={() => over.set(null)}
      onDrop={(event) => {
        over.set(null);
        const id = idOf(event.value, props.kind);
        if (id !== null) props.onPlace(id, sideAt(event));
      }}
      onLayout={(event) => tiles?.boxes.set(own, event.bounds)}
    >
      {props.children}
      <View
        style={{ pointerEvents: 'none' }}
        class={`absolute bg-primary ${at()} ${line() ? '' : 'opacity-0'}`}
      />
    </View>
  );
}
