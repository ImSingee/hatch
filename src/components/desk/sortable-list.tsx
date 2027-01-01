import { type ReactNode, useRef, useState } from 'react';

type WithId = { id: string };

/** Mark the element an item drags from when the list uses `handle`. */
export const DRAG_HANDLE_ATTRIBUTE = 'data-drag-handle';

/** What `renderItem` can do besides dragging, for keyboard reordering. */
export type SortableItemControls = {
  /**
   * Move the item one place up (-1) or down (1) and persist the order; a
   * move past either end does nothing.
   */
  move: (delta: -1 | 1) => void;
};

/** The one move that led to a new order: `id` went beside `otherId`. */
export type SortableMove = {
  id: string;
  side: 'before' | 'after';
  otherId: string;
};

/** How `id` got from its place in `from` to the one in `to`; null if it did
 * not move. */
function moveOf(id: string, from: string[], to: string[]): SortableMove | null {
  const at = to.indexOf(id);
  const was = from.indexOf(id);
  if (at === was) return null;
  // Beside the one it went past last.
  return at < was
    ? { id, side: 'before', otherId: to[at + 1] }
    : { id, side: 'after', otherId: to[at - 1] };
}

/**
 * Returns a new array ordered to match `orderedIds`. Useful for optimistically
 * updating a cached list to a freshly-dragged order. Items whose id is missing
 * from `orderedIds` are kept, ordered after the known ones.
 */
export function sortByIds<T extends WithId>(
  items: T[] | undefined,
  orderedIds: string[],
): T[] | undefined {
  if (!items) return items;
  const rank = new Map(orderedIds.map((id, i) => [id, i]));
  return [...items].sort(
    (a, b) =>
      (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
      (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER),
  );
}

/**
 * Minimal dependency-free vertical sortable list using native HTML5 drag and
 * drop. Reorders optimistically while dragging and persists the final order via
 * `onReorder` once the drag ends. `onReorder` also gets the move itself, for a
 * list that others may change at the same time.
 *
 * With `handle`, an item drags only from an element carrying
 * `DRAG_HANDLE_ATTRIBUTE` inside it, so the rest of the item (text fields,
 * menus) works normally. Lists may be nested: drag events stop at the list
 * that owns the dragged item.
 */
export function SortableList<T extends WithId>({
  items,
  onReorder,
  renderItem,
  handle = false,
}: {
  items: T[];
  onReorder: (orderedIds: string[], move: SortableMove) => void;
  renderItem: (item: T, controls: SortableItemControls) => ReactNode;
  handle?: boolean;
}) {
  const [dragOrder, setDragOrder] = useState<string[] | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [armedId, setArmedId] = useState<string | null>(null);
  const dragOrderRef = useRef<string[] | null>(null);
  const dragFromRef = useRef<string[]>([]);
  const itemOrder = items.map((item) => item.id);
  // The order the last keyboard move submitted, shown until `items` changes
  // (the caller's update can land a tick later); a quick next key press
  // builds on it instead of on stale props. Any change of `items` settles
  // it for good, so it never comes back when an earlier order returns (a
  // drag back, or a refetch after a failed save).
  const [submitted, setSubmitted] = useState<{
    basedOn: string;
    order: string[];
  } | null>(null);
  const itemsKey = itemOrder.join('\n');
  if (submitted && submitted.basedOn !== itemsKey) setSubmitted(null);
  const settledOrder =
    submitted?.basedOn === itemsKey ? submitted.order : itemOrder;

  const byId = new Map(items.map((i) => [i.id, i]));
  const ordered = (dragOrder ?? settledOrder)
    .map((id) => byId.get(id))
    .filter((x): x is T => Boolean(x));

  const move = (from: string, to: string) => {
    const current = dragOrderRef.current;
    if (!current) return;
    const next = [...current];
    const fromIndex = next.indexOf(from);
    const toIndex = next.indexOf(to);
    if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return;
    next.splice(fromIndex, 1);
    next.splice(toIndex, 0, from);
    dragOrderRef.current = next;
    setDragOrder(next);
  };

  const moveBy = (id: string, delta: -1 | 1) => {
    const index = settledOrder.indexOf(id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= settledOrder.length) return;
    const next = [...settledOrder];
    next.splice(index, 1);
    next.splice(target, 0, id);
    setSubmitted({ basedOn: itemsKey, order: next });
    const moved = moveOf(id, settledOrder, next);
    if (moved) onReorder(next, moved);
  };

  return (
    <>
      {ordered.map((item) => (
        <div
          key={item.id}
          data-sortable-item=""
          draggable={!handle || armedId === item.id}
          style={{ opacity: draggingId === item.id ? 0.5 : 1 }}
          onPointerDown={
            handle
              ? (e) => {
                  const grip = (e.target as Element).closest(
                    `[${DRAG_HANDLE_ATTRIBUTE}]`,
                  );
                  // A handle of a nested list belongs to that list's item.
                  const owner = grip?.closest('[data-sortable-item]');
                  setArmedId(owner === e.currentTarget ? item.id : null);
                }
              : undefined
          }
          onPointerUp={handle ? () => setArmedId(null) : undefined}
          onDragStart={(e) => {
            e.stopPropagation();
            dragOrderRef.current = settledOrder;
            setDragOrder(settledOrder);
            setDraggingId(item.id);
            dragFromRef.current = settledOrder;
            e.dataTransfer.effectAllowed = 'move';
            // Firefox requires data to be set for dragging to start.
            e.dataTransfer.setData('text/plain', item.id);
          }}
          onDragEnter={(e) => {
            e.preventDefault();
            if (draggingId && draggingId !== item.id) move(draggingId, item.id);
          }}
          onDragOver={(e) => e.preventDefault()}
          onDragEnd={(e) => {
            e.stopPropagation();
            const finalOrder = dragOrderRef.current;
            dragOrderRef.current = null;
            setDragOrder(null);
            setDraggingId(null);
            setArmedId(null);
            const moved =
              finalOrder && moveOf(item.id, dragFromRef.current, finalOrder);
            if (moved) onReorder(finalOrder, moved);
          }}
        >
          {renderItem(item, {
            move: (delta) => moveBy(item.id, delta),
          })}
        </div>
      ))}
    </>
  );
}
