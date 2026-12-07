import { View, context } from 'nsh';
import type { JSX } from 'nsh';
import { GAP } from '../core/styles';
import type { Space } from '../core/types';

/** The height of a tile row, in points: a tile `h` rows tall is `h` times
 * this plus the gaps between them, as on the Desk. */
const TILE_ROW_HEIGHT = 80;

/** The most rows a tile spans. */
const MAX_TILE_ROWS = 100;

export type TileGridProps = {
  /** The grid's `Tile`s. */
  children?: JSX.Element;
  /** Columns across the grid, 1 to 12. Tiles are placed in these
   * columns; one wider than the grid is cut to its width. */
  columns: number;
  /** Space between tiles; default `lg` (16 points). */
  gap?: Space;
};

/** The grid's column count, read when it changes. */
const ColumnsContext = context<() => number>(() => 12);

const whole = (value: number, min: number, max: number): number =>
  Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.floor(value)))
    : min;

/** Tiles placed by column and row on a grid of equal columns and 80-point
 * rows, such as a dashboard's widgets. */
export function TileGrid(props: TileGridProps): JSX.Element {
  const columns = () => whole(props.columns, 1, 12);
  return (
    <ColumnsContext.Provider value={columns}>
      <View
        class={`grid self-stretch ${GAP[props.gap ?? 'lg']}`}
        style={{
          gridTemplateColumns: `repeat(${columns()}, minmax(0, 1fr))`,
          gridAutoRows: `${TILE_ROW_HEIGHT}px`,
        }}
      >
        {props.children}
      </View>
    </ColumnsContext.Provider>
  );
}

export type TileProps = {
  children?: JSX.Element;
  /** The first column, from 0. */
  x: number;
  /** The first row, from 0. */
  y: number;
  /** Columns spanned, at least 1. */
  w: number;
  /** Rows spanned, 1 to 100. */
  h: number;
};

/** One tile of a `TileGrid`: its content (one element, such as a `Card`)
 * fills the area it spans. */
export function Tile(props: TileProps): JSX.Element {
  const columns = ColumnsContext();
  const w = () => whole(props.w, 1, columns());
  const x = () => whole(props.x, 0, columns() - w());
  const h = () => whole(props.h, 1, MAX_TILE_ROWS);
  const y = () => whole(props.y, 0, Number.MAX_SAFE_INTEGER);
  return (
    <View
      class="grid min-w-0 min-h-0"
      style={{
        // One cell the content fills, however tall it would be on its own.
        gridTemplateColumns: 'minmax(0, 1fr)',
        gridTemplateRows: 'minmax(0, 1fr)',
        gridColumn: `${x() + 1} / span ${w()}`,
        gridRow: `${y() + 1} / span ${h()}`,
      }}
    >
      {props.children}
    </View>
  );
}
