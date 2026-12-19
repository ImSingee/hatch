/**
 * Home-screen tiles: an App's icon with its name under it, in a grid that
 * fits as many columns as its width takes, as a phone's home screen and
 * the Mobile app's pinned Apps lay them out.
 */
import { Text, View, signal } from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { BODY } from './Text';
import { FOCUS_RING } from '../core/styles';
import type { MenuEntry } from '../feedback/Menu';
import { Avatar } from './Display';
import { RowMenu } from './RowActions';

/** The narrowest a tile gets, in points, unless the grid is narrower. */
const MIN_TILE_WIDTH = 88;
/** The space between tiles: 16 points across, 8 down. */
const COLUMN_GAP = 16;

/** An icon tile's picture: the image at `src`, else the first letter of
 * `name` on a colour picked by `colorKey` (pass an id, so it stays when
 * the name changes), as `Avatar` draws a tile. */
export type IconTileIcon = {
  /** The name whose first letter shows without an image. */
  name: string;
  /** An image URL; the monogram shows while it loads and when it fails. */
  src?: string;
  /** Picks the monogram's colour: an id, so it stays when the name
   * changes. */
  colorKey?: string;
};

export type IconTileProps = {
  /** The name under the icon; screen readers read it as the button's. */
  label: string;
  /** The icon: an image, else a monogram. */
  icon: IconTileIcon;
  onPress?: () => void;
  /** The tile's context menu: a right click (or Control-click) on the
   * desktops and the web, a held finger on touch screens. */
  menu?: readonly MenuEntry[];
  disabled?: boolean;
};

/** One tile of an `IconTileGrid`. */
export function IconTile(props: IconTileProps): JSX.Element {
  return (
    <RowMenu entries={props.menu ?? []} disabled={props.disabled}>
      <BaseButton
        onPress={() => props.onPress?.()}
        disabled={props.disabled}
        accessibilityLabel={props.label}
        class={`min-w-0 items-center gap-1.5 rounded-(--radius-md) px-1 py-2 active:opacity-60 disabled:opacity-50 ${FOCUS_RING}`}
      >
        <Avatar
          name={props.icon.name}
          src={props.icon.src}
          colorKey={props.icon.colorKey}
          shape="tile"
          size="xl"
          decorative
        />
        <Text
          class={`${BODY.caption} line-clamp-2 self-stretch text-center text-foreground`}
        >
          {props.label}
        </Text>
      </BaseButton>
    </RowMenu>
  );
}

export type IconTileGridProps = {
  /** The grid's `IconTile`s. */
  children?: JSX.Element;
  /** The narrowest a tile gets, in points; default 88. The grid fits as
   * many columns as its width takes, one at least. */
  minTileWidth?: number;
};

/** The number of columns of `minTile` points that fit in `width`. */
export function iconTileColumns(width: number, minTile: number): number {
  if (!Number.isFinite(width) || width <= 0) return 1;
  return Math.max(
    1,
    Math.floor((width + COLUMN_GAP) / (Math.max(1, minTile) + COLUMN_GAP)),
  );
}

/** Icon tiles in rows, as many to a row as fit. */
export function IconTileGrid(props: IconTileGridProps): JSX.Element {
  const width = signal(0);
  const columns = () =>
    iconTileColumns(width(), props.minTileWidth ?? MIN_TILE_WIDTH);
  return (
    <View
      class="self-stretch"
      onLayout={(event) => width.set(event.bounds.size.width)}
    >
      <View
        class="grid self-stretch gap-x-4 gap-y-2"
        style={{ gridTemplateColumns: `repeat(${columns()}, minmax(0, 1fr))` }}
      >
        {props.children}
      </View>
    </View>
  );
}
