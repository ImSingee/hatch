/**
 * Dragging a widget in the editor: its card to another place, with the mouse
 * (`over`, `drop`) or by a handle (`move`, `moved`), or its corner to another
 * size (`size`, `sized`). The layout shows what letting go would make of the
 * draft; only letting go changes the draft, as one change. Escape, or letting
 * go beside the layout, leaves it as it was.
 */
import { signal, untracked } from 'nsh';
import { dropWidget, resizeWidget, shownLayout } from '../core/dashboard-draft';
import type { DashboardDraft } from '../core/dashboard-draft';
import { COLUMNS } from '../core/desk';
import type { Breakpoint } from '../core/desk';
import type { DashboardEditor } from './dashboard-editor-state';

/** A `TileGrid`'s rows and the space between its tiles, in points. */
const ROW = 80;
const GAP = 16;

/** From one row to the next. */
export const ROW_STEP = ROW + GAP;

export function createWidgetDrag(
  editor: Pick<DashboardEditor, 'draft' | 'drop' | 'resize'>,
  breakpoint: () => Breakpoint,
  /** How wide the layout is drawn. */
  width: () => number,
) {
  const shown = signal<{ id: string; draft: DashboardDraft } | null>(null);
  /** Where in the card the pointer took it. */
  let grab: { id: string; x: number; y: number } | null = null;

  /** From one column to the next. */
  const columnStep = () => (width() + GAP) / COLUMNS[breakpoint()];
  const placeOf = (id: string) =>
    shownLayout(untracked(editor.draft), untracked(breakpoint)).find(
      (entry) => entry.id === id,
    );
  const show = (
    id: string,
    changed: (draft: DashboardDraft) => DashboardDraft | null,
  ) => {
    const draft = untracked(editor.draft);
    shown.set({ id, draft: changed(draft) ?? draft });
  };

  /** The column and row of the card's corner with the pointer at `x`, `y`. */
  const cornerAt = (id: string, x: number, y: number) =>
    untracked(() => {
      const place = placeOf(id);
      if (!place) return { x: 0, y: 0 };
      const inCard = {
        x: x - place.x * columnStep(),
        y: y - place.y * ROW_STEP,
      };
      const onCard =
        inCard.x >= 0 &&
        inCard.y >= 0 &&
        inCard.x <= place.w * columnStep() &&
        inCard.y <= place.h * ROW_STEP;
      // A drag starts on the card as it lies. One that comes back from
      // beside the layout holds the card where it did.
      if (grab?.id !== id || (shown() === null && onCard))
        grab = { id, ...inCard };
      return {
        x: (x - grab.x) / columnStep(),
        y: (y - grab.y) / ROW_STEP,
      };
    });

  /** The column and row of a card's corner once the card went that far. */
  const placeAt = (id: string, dx: number, dy: number) =>
    untracked(() => {
      const place = placeOf(id) ?? { x: 0, y: 0 };
      return { x: place.x + dx / columnStep(), y: place.y + dy / ROW_STEP };
    });

  /** The size of a card whose corner went that far. */
  const sizeAt = (id: string, dx: number, dy: number) =>
    untracked(() => {
      const place = placeOf(id) ?? { x: 0, w: 0, h: 0 };
      return {
        // It grows to the last column, and does not move for more.
        w: Math.min(
          COLUMNS[breakpoint()] - place.x,
          Math.round(place.w + dx / columnStep()),
        ),
        h: Math.round(place.h + dy / ROW_STEP),
      };
    });

  return {
    /** The widget being dragged. */
    id: () => shown()?.id ?? null,
    /** The draft as letting go would make it, while one is dragged. */
    draft: () => shown()?.draft ?? null,

    over(id: string, x: number, y: number) {
      const to = cornerAt(id, x, y);
      show(id, (draft) => dropWidget(draft, untracked(breakpoint), id, to));
    },
    drop(id: string, x: number, y: number) {
      editor.drop(untracked(breakpoint), id, cornerAt(id, x, y));
      shown.set(null);
      grab = null;
    },
    move(id: string, dx: number, dy: number) {
      const to = placeAt(id, dx, dy);
      show(id, (draft) => dropWidget(draft, untracked(breakpoint), id, to));
    },
    moved(id: string, dx: number, dy: number) {
      editor.drop(untracked(breakpoint), id, placeAt(id, dx, dy));
      shown.set(null);
    },
    size(id: string, dx: number, dy: number) {
      const to = sizeAt(id, dx, dy);
      show(id, (draft) => resizeWidget(draft, untracked(breakpoint), id, to));
    },
    sized(id: string, dx: number, dy: number) {
      editor.resize(untracked(breakpoint), id, sizeAt(id, dx, dy));
      shown.set(null);
    },
    cancel: () => shown.set(null),
  };
}
