import {
  List as BaseList,
  Text,
  View,
  computed,
  effect,
  signal,
  untracked,
} from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { Each, If } from '../core/control';
import {
  UNNAMED_LIST,
  byLook,
  deskPhone,
  largeText,
  look,
  mobileLook,
} from '../core/env';
import { label } from '../core/labels';
import { PlainRowsContext } from '../core/list-top';
import { SurfaceContext } from '../core/surface';
import { FOCUS_RING_INSET, TONE_FILL } from '../core/styles';
import type { Action, IconData, Tone } from '../core/types';
import type { MenuEntry } from '../feedback/Menu';
import { Glyph } from '../icons/Icon';
import { IconChevronRight } from '../icons/icons.gen';
import { IconButton } from '../input/Button';
import { Avatar, Badge, Skeleton } from './Display';
import type { BadgeProps } from './Display';
import { RowMenu, SwipeRow, rowActionEntries } from './RowActions';
import type { RowAction, SwipeState } from './RowActions';
import { Spinner } from './Spinner';
import { HeadingText, SECTION_LABEL } from './Text';

export type { RowAction };

export type ListProps<T> = {
  /** A short label above the list, written in sentence case; it shows as
   * a small uppercase group label. */
  title?: string;
  /** The items, with `renderItem`; or pass `ListItem`s as children. */
  items?: readonly T[];
  /** One `ListItem` per item; `item()` follows the row. */
  renderItem?: (item: () => T) => JSX.Element;
  /** Keeps rows by an id of each item; default the item itself. */
  getKey?: (item: T) => string;
  /** The heading an item goes under, such as its day. Items that follow one
   * another with the same heading are a group, on a sheet of its own: sort
   * them so. `''` shows none. Needs `items` and `renderItem`; give it from the start. */
  group?: (item: T) => string;
  /** Rows as children, when there is no `items`. */
  children?: JSX.Element;
  /** The line shown when `items` is empty; the library's `empty` label
   * ("Nothing here yet.") by default. */
  empty?: string;
  /** Shows placeholder rows while the items load. */
  loading?: boolean;
  /** The rows came within a screen of the end of the scroll view the list
   * is in: load the next page of `items`. Called again as the list nears
   * its end after it grows, and at once while the rows do not fill the
   * screen. Needs `items` and `renderItem`; rows are then made as they
   * come near the screen, so keep their state in the App's data. Keep
   * passing it once there is nothing more to load (return without
   * loading): adding or removing it makes every row again. */
  onEndReached?: () => void;
  /** The next page is loading: a spinner after the rows, and
   * `onEndReached` waits for it to end. */
  loadingMore?: boolean;
};

/**
 * The list's frame on each look: the Desk's sheet with hairlines, iOS's
 * inset grouped list (no edge, separators inset to the text), Material's
 * flat list on the page's ground; on the desktops the Desk's sheet with the
 * platform's corner.
 */
const FRAME = byLook({
  phone: {
    title: `px-1 ${SECTION_LABEL}`,
    sheet: 'self-stretch rounded-(--radius-lg) bg-card shadow-card',
    // Each row draws the line under it; the last one's is clipped.
    rows: 'self-stretch overflow-hidden rounded-(--radius-lg)',
    empty: 'text-center text-control font-body text-muted-foreground',
  },
  web: {
    title:
      'px-1 text-eyebrow font-heading uppercase tracking-eyebrow text-muted-foreground',
    sheet:
      'self-stretch overflow-hidden rounded-(--radius-lg) border border-hairline bg-card',
    rows: '',
    empty: 'text-center text-body text-muted-foreground',
  },
  ios: {
    title: 'px-4 text-ios-footnote font-regular text-muted-foreground',
    sheet: 'self-stretch overflow-hidden rounded-(--radius-md) bg-card',
    // Each row draws the separator under it; the sheet clips the last.
    rows: 'self-stretch -mb-px',
    empty: 'text-center text-ios-body font-regular text-muted-foreground',
  },
  android: {
    title: 'text-m3-title-sm font-medium text-muted-foreground',
    sheet: 'self-stretch',
    rows: '',
    empty: 'text-center text-m3-body-lg font-regular text-muted-foreground',
  },
  macos: {
    title: 'px-1 text-mac-body font-semibold text-muted-foreground',
    sheet:
      'self-stretch overflow-hidden rounded-(--radius-md) border border-hairline bg-card',
    rows: '',
    empty: 'text-center text-mac-body font-regular text-muted-foreground',
  },
  windows: {
    title: 'px-1 text-win-body font-semibold text-foreground',
    sheet:
      'self-stretch overflow-hidden rounded-(--radius-sm) border border-hairline bg-card',
    rows: '',
    empty: 'text-center text-win-body font-regular text-muted-foreground',
  },
});

/** The sheet of a grouped list, a row at a time, as each row is made in a
 * cell of its own: `sheet` around every row, `first` and `last` for the ends
 * of a group. On iOS rows draw the separator under them, which goes off the
 * last. */
const GROUPED = byLook({
  phone: {
    sheet: 'overflow-hidden bg-card',
    first: 'rounded-t-(--radius-lg)',
    last: 'rounded-b-(--radius-lg)',
    lastRow: '-mb-px',
  },
  web: {
    sheet: 'overflow-hidden border-x border-t border-hairline bg-card',
    first: 'rounded-t-(--radius-lg)',
    last: 'rounded-b-(--radius-lg) border-b',
    lastRow: '',
  },
  ios: {
    sheet: 'overflow-hidden bg-card',
    first: 'rounded-t-(--radius-md)',
    last: 'rounded-b-(--radius-md)',
    lastRow: '-mb-px',
  },
  android: { sheet: '', first: '', last: '', lastRow: '' },
  macos: {
    sheet: 'overflow-hidden border-x border-t border-hairline bg-card',
    first: 'rounded-t-(--radius-md)',
    last: 'rounded-b-(--radius-md) border-b',
    lastRow: '',
  },
  windows: {
    sheet: 'overflow-hidden border-x border-t border-hairline bg-card',
    first: 'rounded-t-(--radius-sm)',
    last: 'rounded-b-(--radius-sm) border-b',
    lastRow: '',
  },
});

/** A hairline between paged rows on the looks whose rows do not draw
 * their own (each row is made in a cell of its own there, so a row cannot
 * tell it is the first). */
const PAGED_SEPARATOR = byLook({
  phone: false,
  web: true,
  ios: false,
  android: false,
  macos: true,
  windows: true,
});

/**
 * A load the list asks for while a page is loading waits for it, and runs
 * once loading ends: NSH reports the end once for each row count, so a
 * report dropped while loading would not come again.
 */
export function heldLoad(loading: () => boolean, load: () => void): () => void {
  const waiting = signal(false);
  effect(() => {
    if (!loading() && waiting()) {
      waiting.set(false);
      untracked(load);
    }
  });
  return () => {
    if (untracked(loading)) waiting.set(true);
    else load();
  };
}

/**
 * The rows of a paged list: NSH's list laid out in the scroll view around
 * it, which makes rows near the screen and reports the end. Each item's
 * row is made anew for it, so a recycled cell never shows another item's
 * state (an open swipe, a focused control).
 */
function PagedRows<T>(props: ListProps<T>): JSX.Element {
  const more = heldLoad(
    () => props.loadingMore === true,
    () => props.onEndReached?.(),
  );
  const separated = untracked(() => props.group) === undefined;
  return (
    <>
      <BaseList
        viewport="parent"
        each={props.items ?? []}
        keyExtractor={(item, index) => props.getKey?.(item) ?? String(index)}
        onLoadMore={more}
        separator={
          PAGED_SEPARATOR && separated ? (
            <View class="h-px self-stretch bg-hairline" />
          ) : undefined
        }
      >
        {(item) => (
          <Each of={[item()]} key={(value) => props.getKey?.(value) ?? value}>
            {(value) => props.renderItem?.(value)}
          </Each>
        )}
      </BaseList>
      <If when={props.loadingMore === true}>
        <View class="items-center py-3">
          <Spinner size="md" color="muted-foreground" />
        </View>
      </If>
    </>
  );
}

/** Where an item lies in its group. */
type Place = {
  heading: string;
  first: boolean;
  last: boolean;
  /** The list's first group: no space goes over its heading. */
  top: boolean;
  /** How many items the group has. */
  count: number;
};

/** The heading of a group on the Desk's phone pages, with how many it has.
 * Internal: the platform UI's. */
export function CountedLabel(props: {
  title: string;
  count: number;
}): JSX.Element {
  return (
    <View class="flex-row items-center gap-2.5 self-stretch px-1">
      <HeadingText
        level={2}
        class={`flex-1 ${SECTION_LABEL}`}
        spoken={props.title}
      >
        {props.title}
      </HeadingText>
      <Text class="text-ios-caption font-label text-muted-foreground">
        {String(props.count)}
      </Text>
    </View>
  );
}

/** `renderItem` for a grouped list: a row on its part of the group's sheet,
 * the first one under the heading. A row stays as the groups around it
 * change. */
function groupedRows<T>(props: ListProps<T>): (item: () => T) => JSX.Element {
  const keyOf = (item: T): unknown => props.getKey?.(item) ?? item;
  const places = computed(() => {
    const items = props.items ?? [];
    const headings = items.map((item) => props.group?.(item) ?? '');
    const counts = new Map<string, number>();
    for (const heading of headings)
      counts.set(heading, (counts.get(heading) ?? 0) + 1);
    return new Map<unknown, Place>(
      items.map((item, index) => [
        keyOf(item),
        {
          heading: headings[index],
          first: headings[index] !== headings[index - 1],
          last: headings[index] !== headings[index + 1],
          top: index === 0,
          count: counts.get(headings[index]) ?? 0,
        },
      ]),
    );
  });
  const plain = PlainRowsContext();
  return (item) => {
    const place = () => places().get(keyOf(item()));
    return (
      <View class="self-stretch">
        <If when={place()?.first === true && place()?.heading !== ''}>
          {deskPhone ? (
            <View class={`pb-2.5 ${place()?.top ? '' : 'pt-6'}`}>
              <CountedLabel
                title={place()?.heading ?? ''}
                count={place()?.count ?? 0}
              />
            </View>
          ) : (
            <HeadingText
              level={2}
              class={`${FRAME.title} pb-2 ${place()?.top ? '' : 'pt-4'}`}
            >
              {place()?.heading}
            </HeadingText>
          )}
        </If>
        <View
          class={
            plain
              ? 'self-stretch'
              : `self-stretch ${GROUPED.sheet} ${place()?.first ? GROUPED.first : ''} ${place()?.last ? GROUPED.last : ''}`
          }
        >
          <View class={`self-stretch ${place()?.last ? GROUPED.lastRow : ''}`}>
            {untracked(() => props.renderItem?.(item))}
          </View>
        </View>
      </View>
    );
  };
}

/**
 * An empty paged list asks for its first page: no row is there to come
 * near the end. It asks again when the list is empty once more and not
 * loading; an App with nothing more to load returns without loading.
 */
export function loadFirstPage(props: {
  items?: readonly unknown[];
  loading?: boolean;
  loadingMore?: boolean;
  onEndReached?: () => void;
}): void {
  effect(() => {
    if (
      props.onEndReached !== undefined &&
      props.loading !== true &&
      props.loadingMore !== true &&
      props.items !== undefined &&
      props.items.length === 0
    ) {
      untracked(() => props.onEndReached?.());
    }
  });
}

/** Rows of related items on one sheet, divided by hairlines. */
export function List<T>(props: ListProps<T>): JSX.Element {
  loadFirstPage(props);
  const plain = PlainRowsContext();
  const grouped = untracked(() => props.group) !== undefined;
  const renderItem = grouped ? groupedRows(props) : null;
  const row = (item: () => T) => (renderItem ?? props.renderItem)?.(item);
  // While the first page loads, the spinner shows in place of the empty
  // line.
  const empty = () =>
    !props.loading &&
    props.loadingMore !== true &&
    props.items !== undefined &&
    props.items.length === 0;
  // `If` on booleans, not ternaries over `items`: a ternary would rebuild
  // every row (losing focus and row state) whenever the App passes a new
  // array; `Each` keeps the rows by key instead.
  const rows = () => (
    <If
      when={props.loading === true}
      else={
        <If
          when={empty()}
          else={
            <If
              when={props.items !== undefined && props.renderItem !== undefined}
              else={props.children}
            >
              <If
                when={props.onEndReached !== undefined}
                else={
                  <Each of={props.items} key={props.getKey}>
                    {row}
                  </Each>
                }
              >
                <PagedRows {...props} renderItem={row} />
              </If>
            </If>
          }
        >
          <View class="items-center px-4 py-6">
            <Text class={FRAME.empty}>{props.empty ?? label('empty')}</Text>
          </View>
        </If>
      }
    >
      <View class="gap-4 p-4">
        <Skeleton lines={2} />
        <Skeleton lines={2} />
      </View>
    </If>
  );
  return (
    <View class="self-stretch gap-2">
      {props.title ? (
        <Text
          class={FRAME.title}
          accessibilityLabel={deskPhone ? props.title : undefined}
        >
          {props.title}
        </Text>
      ) : null}
      <View
        role={props.title ? 'list' : UNNAMED_LIST}
        accessibilityLabel={props.title}
        // The line for no items and the placeholders have the list's own.
        class={
          (grouped || plain) && !empty() && props.loading !== true
            ? 'self-stretch'
            : FRAME.sheet
        }
      >
        {/* The rows are made here, inside the surface they sit on: on iOS
            the list's own card, so their controls take the opposite fill. */}
        {look === 'ios' || deskPhone ? (
          <SurfaceContext.Provider value="card">
            <View class={grouped || plain ? 'self-stretch' : FRAME.rows}>
              <View class={deskPhone && !grouped ? '-mb-px' : ''}>
                {rows()}
              </View>
            </View>
          </SurfaceContext.Provider>
        ) : (
          rows()
        )}
      </View>
    </View>
  );
}

export type ListItemProps = {
  title: string;
  /** One meta line under the title. */
  description?: string;
  /** The description goes on to further lines, up to six, instead of being
   * cut to one: for a row whose description says what nothing else shows. */
  wrap?: boolean;
  /** A 34-point tile with this icon at the start. */
  icon?: IconData;
  /** An avatar at the start: a person's (a circle), or a thing's such as an
   * App's icon (`shape: 'tile'`). `colorKey` keeps the monogram's colour
   * when the name changes. */
  avatar?: {
    name: string;
    src?: string;
    shape?: 'circle' | 'tile';
    colorKey?: string;
  };
  /** A value at the end: "6 plants", "Tomorrow". Keep it short: a long one
   * takes two lines at most, and shares the row with a long title. With the
   * user's largest text sizes it goes under the title. */
  value?: string;
  /** A status chip at the end. */
  badge?: BadgeProps;
  /** A control at the end, such as a `Switch` without its own label row. */
  control?: JSX.Element;
  /** Makes the row open something; it gets a chevron. */
  onPress?: () => void;
  /** `false`: a press picks the row or acts at once, so it gets none. */
  chevron?: boolean;
  /** The current item of a navigation list. */
  selected?: boolean;
  disabled?: boolean;
  /** Icon actions at the end: shown on hover and keyboard focus with a
   * pointer, always on touch screens. */
  actions?: readonly Action[];
  /** A coloured dot before the title and its meaning for screen readers:
   * a running task, something unread. Colour never says it alone: the
   * label is read with the title. */
  status?: { tone: Tone; label: string };
  /** Actions a finger reveals by swiping the row toward the start, on iOS
   * and Android: Archive, Delete. Elsewhere they are the row's context
   * menu, unless `menu` is given; screen readers offer them as the row's
   * actions. Keep them to one to three. A row made without them never
   * swipes: pass `[]` for one whose actions come later. */
  swipeActions?: readonly RowAction[];
  /** The row's context menu: a right click (or Control-click) on the
   * desktops and the web, a held finger on touch screens. */
  menu?: readonly MenuEntry[];
};

/** The context menu of a row: its own, else its swipe actions. */
function rowMenu(props: ListItemProps): readonly MenuEntry[] {
  return props.menu ?? rowActionEntries(props.swipeActions ?? []);
}

/** The name a row's button reads: all the row says. */
function rowLabel(props: ListItemProps): string {
  return [
    props.title,
    props.status?.label,
    props.badge?.label,
    props.description,
    props.value,
  ]
    .filter((part) => part)
    .join(', ');
}

/** A row's title, after its status dot. The dot names the status to a
 * screen reader that reads the row's parts (a row without a press). */
function TitleLine(props: {
  status?: { tone: Tone; label: string };
  children: JSX.Element;
}): JSX.Element {
  return (
    <If when={props.status} else={props.children}>
      {(status) => (
        <View class="flex-row items-center gap-2">
          <View
            class={`size-2 rounded-full ${TONE_FILL[status().tone]}`}
            accessible
            accessibilityLabel={status().label}
          />
          {props.children}
        </View>
      )}
    </If>
  );
}

/** A press on a row: it puts back a swiped row first. */
function pressRow(props: ListItemProps, swipe: SwipeState | null): void {
  if (swipe?.open()) swipe.close();
  else props.onPress?.();
}

/** One row of a `List` (DESIGN.md "List row"). */
export function ListItem(props: ListItemProps): JSX.Element {
  const row = (swipe: SwipeState | null) => {
    // Made once: the row keeps its controls (a focused field, typed text)
    // when the App passes new props, and moves with its context menu.
    const item = untracked(() =>
      mobileLook ? (
        <PlatformListItem {...props} swipe={swipe} />
      ) : (
        <DeskListItem {...props} />
      ),
    );
    return (
      <RowMenu
        entries={rowMenu(props)}
        disabled={props.disabled}
        divider={mobileLook ? undefined : DESK_DIVIDER}
      >
        {item}
      </RowMenu>
    );
  };
  // On touch screens a row made with `swipeActions` sits in a `SwipeRow`:
  // the actions follow the props, so an App may add, remove or replace
  // them while the row shows, and the row is never remade. A row made
  // without them stays as it was.
  return mobileLook && untracked(() => props.swipeActions) !== undefined ? (
    <SwipeRow actions={props.swipeActions ?? []} disabled={props.disabled}>
      {row}
    </SwipeRow>
  ) : (
    row(null)
  );
}

/** The line over each row but the first, on the web and the desktops. */
const DESK_DIVIDER = 'border-t border-hairline first:border-t-0';

/** `ListItem` on the web and the desktops. */
function DeskListItem(props: ListItemProps): JSX.Element {
  const style = DESK_ROW;
  // The selected row is tinted with the accent, or on Windows marked by
  // the accent line at its start on a neutral fill.
  const tinted = () => props.selected === true && style.selectedTint;
  // Built anew for the button and for the plain row, never moved from one
  // to the other: a row that gets its `onPress` and a new line at once (a
  // retry offered once a read failed) kept its old layout on macOS, and the
  // new line did not show.
  const body = () => (
    <>
      {props.icon ? (
        <View
          class={`${style.tile} ${props.selected ? 'bg-card' : 'bg-muted'}`}
        >
          <Glyph
            icon={props.icon}
            size="lg"
            color={tinted() ? 'primary-tint-foreground' : 'foreground'}
          />
        </View>
      ) : null}
      {props.avatar ? (
        <Avatar
          name={props.avatar.name}
          src={props.avatar.src}
          shape={props.avatar.shape}
          colorKey={props.avatar.colorKey}
          size="md"
        />
      ) : null}
      <View class={titleAndValue()}>
        <View class={style.text}>
          <TitleLine status={props.status}>
            <Text
              class={`${style.title} shrink ${lineLimit()} ${tinted() ? 'text-primary-tint-foreground' : 'text-foreground'}`}
            >
              {props.title}
            </Text>
          </TitleLine>
          {props.description ? (
            <Text
              class={`${style.description} text-muted-foreground ${props.wrap ? 'line-clamp-6' : lineLimit()}`}
            >
              {props.description}
            </Text>
          ) : null}
        </View>
        {props.value ? (
          <Text
            class={`${style.value} ${valueText()} text-muted-foreground`}
            style={valueMargins()}
          >
            {props.value}
          </Text>
        ) : null}
      </View>
      {props.badge ? <Badge {...props.badge} /> : null}
      {props.onPress && props.chevron !== false ? (
        <Glyph icon={IconChevronRight} size="md" color="muted-foreground" />
      ) : null}
    </>
  );
  const rowClass = () => `${style.row} ${props.selected ? style.selected : ''}`;
  return (
    <View
      class={`group flex-row items-center ${DESK_DIVIDER} focus-within:bg-surface-hover`}
      classList={{ 'opacity-50': props.disabled === true }}
    >
      {props.selected && !style.selectedTint ? (
        <View
          class="pointer-events-none absolute inset-y-0 left-0 justify-center"
          importantForAccessibility="no-hide-descendants"
        >
          <View class="h-4 w-0.75 rounded-full bg-primary" />
        </View>
      ) : null}
      {props.onPress ? (
        <BaseButton
          onPress={props.onPress}
          disabled={props.disabled}
          selected={props.selected}
          accessibilityLabel={rowLabel(props)}
          class={`${rowClass()} ${props.selected ? '' : style.press} ${FOCUS_RING_INSET}`}
        >
          {body()}
        </BaseButton>
      ) : (
        <View class={rowClass()}>{body()}</View>
      )}
      {props.control ? <View class="pr-4">{props.control}</View> : null}
      {/* `If` on a boolean: a ternary reading `actions` would rebuild the
          buttons, and lose the focused one, when the App passes a new list. */}
      <If when={(props.actions?.length ?? 0) > 0}>
        <View class="flex-row gap-0.5 pr-2 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100">
          <Each of={props.actions} key="index">
            {(action) => (
              <IconButton
                icon={action().icon ?? IconChevronRight}
                label={action().label}
                size="sm"
                disabled={props.disabled === true || action().disabled}
                onPress={action().onPress}
              />
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}

/** A row's title and its value, side by side: each as wide as its text while
 * both fit, else a short one whole and the other in what is left, else half
 * each. The title's column takes the room neither needs. With large text half
 * a row holds a few letters, so the value goes under the title, as in iOS's
 * own lists. */
const titleAndValue = () =>
  largeText()
    ? 'flex-1'
    : 'flex-1 grid grid-cols-[minmax(0,auto)_minmax(0,max-content)] items-center';

/** A title and a description are cut to a line, with large text to three. */
const lineLimit = () => (largeText() ? 'line-clamp-3' : 'truncate');

/** A value too long for its column goes on to a second line, inside a word
 * too (a version, an address), and ends in an ellipsis there. Its margins
 * are the row's gap and the title's own space above and below. */
const valueText = () =>
  largeText() ? 'line-clamp-3' : 'text-right line-clamp-2';

/** Under the title a value starts where the title does, right below it. */
const valueMargins = () =>
  largeText() ? { marginLeft: 0, marginTop: 0 } : undefined;

type DeskRow = {
  tile: string;
  text: string;
  title: string;
  description: string;
  value: string;
  row: string;
  press: string;
  selected: string;
  /** The selection tints the row with the accent. */
  selectedTint: boolean;
};

/** A row's classes on the web and the desktops: the Desk's 46-point row;
 * macOS's 40-point row, which a pointer does not highlight; Fluent's list
 * item, whose selection is a neutral fill with the accent line. */
const DESK_ROW = byLook<DeskRow | null>({
  web: {
    tile: 'size-8.5 items-center justify-center rounded-(--radius-md)',
    text: 'gap-0.5 py-2',
    title: 'text-body font-label',
    description: 'text-caption',
    value: 'my-2 ml-3 text-body',
    row: 'min-h-11.5 flex-1 flex-row items-center gap-3 px-4 pointer-coarse:min-h-13',
    press: 'hover:bg-surface-hover active:bg-surface-pressed',
    selected: 'bg-primary-tint',
    selectedTint: true,
  },
  ios: null,
  android: null,
  macos: {
    tile: 'size-7 items-center justify-center rounded-(--radius-xs)',
    text: 'gap-0.5 py-1.5',
    title: 'text-mac-body font-medium',
    description: 'text-mac-callout font-regular',
    value: 'my-1.5 ml-2.5 text-mac-body font-regular',
    row: 'min-h-10 flex-1 flex-row items-center gap-2.5 px-3',
    press: 'active:bg-surface-pressed',
    selected: 'bg-primary-tint',
    selectedTint: true,
  },
  windows: {
    tile: 'size-8 items-center justify-center rounded-(--radius-xs)',
    text: 'gap-0.5 py-2',
    title: 'text-win-body font-regular',
    description: 'text-win-caption font-regular',
    value: 'my-2 ml-3 text-win-body font-regular',
    row: 'min-h-10 flex-1 flex-row items-center gap-3 px-4',
    press: 'hover:bg-surface-hover active:bg-surface-pressed',
    selected: 'bg-surface-hover',
    selectedTint: false,
  },
  // iOS and Android draw `PlatformListItem` instead.
}) as DeskRow;

/** A row's classes on iOS and Android. */
const ROW = byLook({
  phone: {
    row: 'group flex-row items-stretch',
    content: 'flex-1 flex-row items-center gap-3 pl-4',
    press: 'active:bg-surface-hover',
    tile: 'size-8.5 items-center justify-center rounded-(--radius-sm)',
    body: 'min-h-15 flex-1 flex-row items-center gap-3 self-stretch pr-4',
    text: 'gap-0.5 py-2.5',
    title: 'text-ios-body font-label',
    description: 'text-ios-footnote font-body text-muted-foreground',
    value: 'my-2.5 ml-2 text-control font-strong text-muted-foreground',
    chevron: true,
  },
  web: null,
  ios: {
    row: 'group flex-row items-stretch',
    content: 'flex-1 flex-row items-center gap-3 pl-4',
    press: 'active:bg-surface-pressed',
    tile: 'size-7.5 items-center justify-center rounded-(--radius-sm)',
    // The separator starts at the text, as iOS's do.
    body: 'min-h-11 flex-1 flex-row items-center gap-2 self-stretch border-b border-hairline pr-4',
    text: 'gap-0.5 py-2.5',
    title: 'text-ios-body font-regular',
    description: 'text-ios-footnote font-regular text-muted-foreground',
    value: 'my-2.5 ml-2 text-ios-body font-regular text-muted-foreground',
    chevron: true,
  },
  android: {
    row: 'group flex-row items-stretch',
    content: 'flex-1 flex-row items-center gap-4 rounded-(--radius-md)',
    press: 'active:bg-surface-pressed',
    tile: 'size-10 items-center justify-center rounded-(--radius-md)',
    body: 'min-h-14 flex-1 flex-row items-center gap-4 self-stretch',
    text: 'gap-0.5 py-2',
    title: 'text-m3-body-lg font-regular',
    description: 'text-m3-body-md font-regular text-muted-foreground',
    value: 'my-2 ml-4 text-m3-body-md font-regular text-muted-foreground',
    chevron: false,
  },
  macos: null,
  windows: null,
});

/** A row on the ground itself, in a list without a sheet
 * (`PlainRowsContext`): the Desk's conversations. */
const PLAIN_ROW = {
  row: 'group flex-row items-stretch rounded-(--radius-md)',
  content: 'flex-1 flex-row items-center gap-3 rounded-(--radius-md) pl-3',
  press: 'active:bg-surface-hover',
  tile: 'size-8.5 items-center justify-center rounded-(--radius-sm)',
  body: 'min-h-12 flex-1 flex-row items-center gap-3 self-stretch pr-3',
  text: 'gap-0.5 py-2.5',
  title: 'text-control font-label',
  description: 'text-ios-caption font-label text-muted-foreground',
  value: 'my-2.5 ml-3 text-ios-caption font-label text-muted-foreground',
  chevron: false,
};

/** `ListItem` on iOS and Android. */
function PlatformListItem(
  props: ListItemProps & { swipe: SwipeState | null },
): JSX.Element {
  const plain = PlainRowsContext();
  const style = plain ? PLAIN_ROW : (ROW as NonNullable<typeof ROW>);
  const actionsOnText = () =>
    !props.onPress && (props.swipe?.accessibilityActions().length ?? 0) > 0;
  // A control and actions stay out of the row's own button.
  const trailing = (
    <>
      {props.control ? <View>{props.control}</View> : null}
      <If when={(props.actions?.length ?? 0) > 0}>
        <View class="flex-row gap-0.5">
          <Each of={props.actions} key="index">
            {(action) => (
              <IconButton
                icon={action().icon ?? IconChevronRight}
                label={action().label}
                size="sm"
                disabled={props.disabled === true || action().disabled}
                onPress={action().onPress}
              />
            )}
          </Each>
        </View>
      </If>
    </>
  );
  const content = (
    <>
      {props.icon ? (
        <View
          class={`${style.tile} ${props.selected ? 'bg-card' : 'bg-muted'}`}
        >
          <Glyph
            icon={props.icon}
            size="lg"
            color={props.selected ? 'primary-tint-foreground' : 'foreground'}
          />
        </View>
      ) : null}
      {props.avatar ? (
        <Avatar
          name={props.avatar.name}
          src={props.avatar.src}
          shape={props.avatar.shape}
          colorKey={props.avatar.colorKey}
          size="md"
        />
      ) : null}
      <View class={style.body}>
        <View class={titleAndValue()}>
          <View
            class={style.text}
            // A row without a press has no element of its own: its text is
            // the one a screen reader stops at, with the swipe actions.
            accessible={actionsOnText()}
            accessibilityLabel={actionsOnText() ? rowLabel(props) : undefined}
            accessibilityActions={
              actionsOnText() ? props.swipe?.accessibilityActions() : undefined
            }
            onAccessibilityAction={(event) =>
              props.swipe?.runAccessibilityAction(event.actionName)
            }
          >
            <TitleLine status={props.status}>
              <Text
                class={`${style.title} shrink ${lineLimit()} ${props.selected ? 'text-primary-tint-foreground' : 'text-foreground'}`}
              >
                {props.title}
              </Text>
            </TitleLine>
            {props.description ? (
              <Text
                class={`${style.description} ${props.wrap ? 'line-clamp-6' : lineLimit()}`}
              >
                {props.description}
              </Text>
            ) : null}
          </View>
          {props.value ? (
            <Text
              class={`${style.value} ${valueText()}`}
              style={valueMargins()}
            >
              {props.value}
            </Text>
          ) : null}
        </View>
        {props.badge ? <Badge {...props.badge} /> : null}
        {props.onPress && props.chevron !== false && style.chevron ? (
          <Glyph icon={IconChevronRight} size="md" color="muted-foreground" />
        ) : null}
        {props.onPress ? null : trailing}
      </View>
    </>
  );
  return (
    <View
      class={`${style.row} ${props.selected ? 'bg-primary-tint' : ''}`}
      classList={{ 'opacity-50': props.disabled === true }}
    >
      {deskPhone && !plain ? (
        <View class="pointer-events-none absolute bottom-0 left-4 right-0 h-px bg-hairline" />
      ) : null}
      {props.onPress ? (
        <>
          {props.swipe ? (
            // A swiped row's press target is a view that takes presses: a
            // screen reader offers the swipe actions on the element it
            // stops at, which `BaseButton` cannot carry.
            <View
              onPress={() => pressRow(props, props.swipe)}
              disabled={props.disabled}
              accessible
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no button element that carries accessibility actions.
              role="button"
              accessibilityState={{
                selected: props.selected === true,
                disabled: props.disabled === true,
              }}
              accessibilityLabel={rowLabel(props)}
              accessibilityActions={props.swipe.accessibilityActions()}
              onAccessibilityAction={(event) =>
                props.swipe?.runAccessibilityAction(event.actionName)
              }
              class={`${style.content} ${props.selected ? '' : style.press} ${FOCUS_RING_INSET}`}
            >
              {content}
            </View>
          ) : (
            <BaseButton
              onPress={() => pressRow(props, props.swipe)}
              disabled={props.disabled}
              selected={props.selected}
              accessibilityLabel={rowLabel(props)}
              class={`${style.content} ${props.selected ? '' : style.press} ${FOCUS_RING_INSET}`}
            >
              {content}
            </BaseButton>
          )}
          {props.control || (props.actions?.length ?? 0) > 0 ? (
            <View class="flex-row items-center pr-2">{trailing}</View>
          ) : null}
        </>
      ) : (
        <View class={style.content}>{content}</View>
      )}
    </View>
  );
}
