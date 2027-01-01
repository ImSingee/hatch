/** Smaller parts of the pages on the desk: text with links in it, tables of
 * rows, headings of a card's sections, code and what unfolds. */
import { Scroll, Text, View, signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import {
  Each,
  Icon,
  IconButton,
  IconChevronRight,
  IconCopy,
  If,
  Toast,
  Tooltip,
} from '@hatch/ui';
import type { IconData } from '@hatch/ui';
import { copier } from '../copy';
import type { Ctx } from '../ctx';
import { exactTime, relativeTime } from '../context';

const SIZE = {
  xs: 'text-caption',
  sm: 'text-control-sm',
  md: 'text-body',
} as const;
type Size = keyof typeof SIZE;

const TONE = {
  default: 'text-foreground',
  muted: 'text-muted-foreground',
  danger: 'text-danger-strong',
  warning: 'text-warning-strong',
} as const;
type WordsTone = keyof typeof TONE;

/** A sentence of the catalogue without its tags, for where only text goes. */
export const plain = (text: string) => text.replaceAll(/<\/?\w+>/g, '');

/** A line or a paragraph. */
export function Words(props: {
  children?: JSX.Element;
  size?: Size;
  tone?: WordsTone;
  strong?: boolean;
  mono?: boolean;
  /** One line, cut at its end. */
  cut?: boolean;
  /** Read out as it appears. */
  alert?: boolean;
}) {
  return (
    <Text
      role={props.alert ? 'alert' : undefined}
      style={{ userSelect: 'text' }}
      class={`min-w-0 ${SIZE[props.size ?? 'md']} ${TONE[props.tone ?? 'default']} ${props.strong ? 'font-label' : ''} ${props.mono ? 'font-mono' : ''} ${props.cut ? 'truncate' : ''}`}
    >
      {props.children}
    </Text>
  );
}

const two = (value: number) => String(value).padStart(2, '0');

/** A moment as `2026-12-31 08:05`, or to the second. */
export function stampText(iso: string, seconds = false): string {
  const at = new Date(iso);
  const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  const time = `${two(at.getHours())}:${two(at.getMinutes())}`;
  return `${day} ${time}${seconds ? `:${two(at.getSeconds())}` : ''}`;
}

type Piece = { tag: string | null; text: string };

/** The pieces of a text with `<tag>…</tag>` in it. */
function piecesOf(text: string): Piece[] {
  const pieces: Piece[] = [];
  let from = 0;
  for (const found of text.matchAll(/<(\w+)>(.*?)<\/\1>/gs)) {
    if (found.index > from)
      pieces.push({ tag: null, text: text.slice(from, found.index) });
    pieces.push({ tag: found[1], text: found[2] });
    from = found.index + found[0].length;
  }
  if (from < text.length) pieces.push({ tag: null, text: text.slice(from) });
  return pieces;
}

/** A text of the catalogs with `<tag>…</tag>` in it: a link where `links`
 * says where it leads, `<code>` as code, and the others stand out. */
export function Rich(props: {
  text: string;
  links?: Readonly<Record<string, () => void>>;
  size?: Size;
  tone?: WordsTone;
  /** The tags of names a computer reads. */
  mono?: readonly string[];
}) {
  const look = (tag: string) =>
    tag === 'code' || props.mono?.includes(tag)
      ? 'font-mono text-foreground'
      : 'font-label text-foreground';
  return (
    <Text
      class={`min-w-0 ${SIZE[props.size ?? 'md']} ${TONE[props.tone ?? 'default']}`}
    >
      <Each of={piecesOf(props.text)} key="index">
        {(piece) => {
          const { tag } = untracked(piece);
          if (tag === null) return <>{piece().text}</>;
          const open = untracked(() => props.links)?.[tag];
          return open ? (
            <Text
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no link element; the role is its link.
              role="link"
              class="font-label text-primary-strong"
              onPress={open}
            >
              {piece().text}
            </Text>
          ) : (
            <Text class={look(tag)}>{piece().text}</Text>
          );
        }}
      </Each>
    </Text>
  );
}

/** A link in a row or a heading. */
export function TextLink(props: {
  label: string;
  onPress: () => void;
  size?: Size;
}) {
  return (
    <BaseButton
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no link element; the role is its link.
      role="link"
      class="min-w-0 shrink self-start rounded-(--radius-xs) focus-visible:outline-2 focus-visible:outline-ring"
      onPress={props.onPress}
    >
      <Text
        class={`truncate font-label text-primary-strong ${SIZE[props.size ?? 'md']}`}
      >
        {props.label}
      </Text>
    </BaseButton>
  );
}

/** The heading of one section of a card: its name, then how it stands. */
export function PartHeading(props: {
  icon?: IconData;
  title: string;
  mono?: boolean;
  /** Right after the title. */
  meta?: JSX.Element;
  /** At the end of the line. */
  action?: JSX.Element;
}) {
  return (
    <View class="min-h-6 flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
      <View class="min-w-0 flex-row flex-wrap items-center gap-2">
        {props.icon ? <Icon icon={props.icon} /> : null}
        <Text
          // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
          role="header"
          accessibilityLevel={3}
          class={`text-body font-heading text-foreground ${props.mono ? 'font-mono' : ''}`}
        >
          {props.title}
        </Text>
        {props.meta}
      </View>
      {props.action}
    </View>
  );
}

/** On or off, as a dot. */
export function Dot(props: { on: boolean }) {
  return (
    <View
      class={`size-1.75 shrink-0 rounded-full ${props.on ? 'bg-primary' : 'bg-control-border'}`}
    />
  );
}

/** What an operation has, by name. */
export function PartFact(props: { label: string; children?: JSX.Element }) {
  return (
    <View class="min-w-0 flex-row items-start gap-4">
      <View class="w-24 shrink-0">
        <Words size="sm" tone="muted">
          {props.label}
        </Words>
      </View>
      <View class="min-w-0 flex-1 gap-1.25">{props.children}</View>
    </View>
  );
}

/** How long ago, with the exact time for the pointer. */
export function When(props: {
  at: string | null | undefined;
  size?: Size;
  prefix?: string;
}) {
  return (
    <If
      when={props.at}
      else={
        <Words size={props.size ?? 'xs'} tone="muted">
          —
        </Words>
      }
    >
      {(at) => (
        <Tooltip label={exactTime(at())}>
          <Words size={props.size ?? 'xs'} tone="muted">
            {(props.prefix ?? '') + relativeTime(at())}
          </Words>
        </Tooltip>
      )}
    </If>
  );
}

export type Column = {
  key: string;
  title?: string;
  /** In points; without one it takes its share of what is left. */
  width?: number;
  /** Its share of the room, 1 unless it says. */
  grow?: number;
  end?: boolean;
};

const cellStyle = (column: Column) =>
  column.width === undefined
    ? {
        flexGrow: column.grow ?? 1,
        flexShrink: 1,
        flexBasis: 0,
        minWidth: 0,
      }
    : { width: column.width, flexShrink: 0 };

/** Rows of cells under their headings, in a thin frame. `minWidth`: it
 * scrolls sideways where there is less room. */
export function Table<T>(props: {
  label: string;
  columns: readonly Column[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  /** The heading row shows. */
  headed?: boolean;
  minWidth?: number;
  cell: (row: () => T, column: string) => JSX.Element;
  /** Under a row, across it. */
  under?: (row: () => T) => JSX.Element;
  onRow?: (row: T) => void;
  /** Without a frame: it fills a card. */
  bare?: boolean;
}) {
  const row = (item: () => T) => (
    <View class="-mt-px border-t border-hairline">
      <View class="min-h-9 flex-row items-center gap-3 px-3 py-1.5 hover:bg-surface-hover">
        {/* oxlint-disable-next-line react/jsx-key -- NSH has no key for a list that stays as it is. */}
        {untracked(() => props.columns).map((column) => (
          <View
            style={cellStyle(column)}
            class={`min-w-0 ${column.end ? 'items-end' : 'items-start'}`}
          >
            {props.cell(item, column.key)}
          </View>
        ))}
      </View>
      {props.under?.(item)}
    </View>
  );
  const table = () => (
    <View
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no table element; the role keeps its rows apart.
      role="group"
      accessibilityLabel={props.label}
      class={`min-w-0 self-stretch overflow-hidden ${props.bare ? '' : 'rounded-(--radius-md) border border-hairline'}`}
      style={{ minWidth: props.minWidth }}
    >
      {props.headed ? (
        <View class="flex-row items-center gap-3 border-b border-hairline px-3 py-2">
          {/* oxlint-disable-next-line react/jsx-key -- NSH has no key for a list that stays as it is. */}
          {untracked(() => props.columns).map((column, index) => (
            <View
              style={cellStyle(column)}
              class={`min-w-0 ${column.end ? 'items-end' : 'items-start'}`}
            >
              <Text class="truncate text-caption font-heading text-foreground">
                {props.columns[index]?.title ?? ''}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      <Each of={props.rows} key={props.rowKey}>
        {(item) =>
          untracked(() => props.onRow) ? (
            <BaseButton
              class="self-stretch focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
              onPress={() => props.onRow?.(untracked(item))}
            >
              {row(item)}
            </BaseButton>
          ) : (
            row(item)
          )
        }
      </Each>
    </View>
  );
  const width = signal(0);
  return (
    <If when={props.minWidth !== undefined} else={table()}>
      <View
        class="min-w-0 self-stretch"
        onLayout={(event) => width.set(event.bounds.size.width)}
      >
        <Scroll
          horizontal
          class="grow-0 self-stretch"
          scrollable={width() < (props.minWidth ?? 0)}
        >
          <View style={{ width: Math.max(width(), props.minWidth ?? 0) }}>
            {table()}
          </View>
        </Scroll>
      </View>
    </If>
  );
}

/** Code on a pale ground. `tall`: the most of it that shows at once. */
export function Code(props: {
  text: string;
  tall?: number;
  danger?: boolean;
  /** A card of its own, on a window's ground. */
  card?: boolean;
}) {
  return (
    <Scroll
      class={`min-w-0 grow-0 self-stretch ${props.card ? 'rounded-(--radius-lg) border border-hairline bg-card' : 'rounded-(--radius-md) bg-surface-sunken'}`}
      contentClass="p-2.5"
      style={{ maxHeight: props.tall ?? 340 }}
    >
      <Text
        style={{ userSelect: 'text' }}
        class={`font-mono text-caption ${props.danger ? 'text-danger-strong' : 'text-foreground'}`}
      >
        {props.text}
      </Text>
    </Scroll>
  );
}

/** Code within a line of its own. */
export function CodeChip(props: { text: string }) {
  return (
    <View class="min-w-0 shrink rounded-(--radius-xs) bg-surface-sunken px-1.5 py-0.5">
      <Text
        style={{ userSelect: 'text' }}
        class="font-mono text-caption text-foreground"
      >
        {props.text}
      </Text>
    </View>
  );
}

/** A `hatch` command and a button that copies it. */
export function CliCommand(props: { ctx: Ctx; command: string }) {
  const copy = copierOf(props.ctx, () => t('web.appDocs.commandCopied'));
  return (
    <View class="min-w-0 flex-row items-center gap-1.5">
      <CodeChip text={props.command} />
      {copy ? (
        <IconButton
          size="sm"
          icon={IconCopy}
          label={t('web.appDocs.copyCommand')}
          onPress={() => copy(props.command)}
        />
      ) : null}
    </View>
  );
}

/** As `copier`, with its own word for that it is copied. */
export function copierOf(
  ctx: Ctx,
  copied: () => string = () => t('web.common.copied'),
): ((text: string) => void) | null {
  const { copy } = ctx.host;
  return copy && copier({ copy })
    ? (text) =>
        void copy(text).then(
          () => Toast.success(copied()),
          () => Toast.error(t('app.copyFailed')),
        )
    : null;
}

/** A value that is copied with a press on it. */
export function CopyValue(props: { ctx: Ctx; value: string; label?: string }) {
  const copy = copierOf(props.ctx);
  return (
    <Tooltip label={props.label ?? t('web.common.copy')}>
      <BaseButton
        class="min-w-0 shrink rounded-(--radius-xs) focus-visible:outline-2 focus-visible:outline-ring"
        onPress={() => copy?.(props.value)}
      >
        <Text class="font-mono text-caption text-foreground">
          {props.value}
        </Text>
      </BaseButton>
    </Tooltip>
  );
}

/** A line that unfolds what is under it, made when it does. */
export function Unfold(props: {
  label: string;
  /** Read out in place of `label`. */
  name?: (open: boolean) => string;
  mono?: boolean;
  /** The name of a thing, not a word for more of one. */
  strong?: boolean;
  open?: boolean;
  /** At the end of the line. */
  aside?: JSX.Element;
  children: () => JSX.Element;
}) {
  const open = signal(untracked(() => props.open) ?? false);
  return (
    <View class="min-w-0 gap-1.5 self-stretch">
      <View class="min-w-0 flex-row items-center gap-1.5">
        <BaseButton
          class="min-h-6 min-w-0 shrink flex-row items-center gap-1 self-start rounded-(--radius-xs) focus-visible:outline-2 focus-visible:outline-ring"
          accessibilityLabel={props.name?.(open())}
          accessibilityState={{ expanded: open() }}
          onPress={() => open.set(!untracked(open))}
        >
          <View style={{ transform: [{ rotate: open() ? '90deg' : '0deg' }] }}>
            <Icon icon={IconChevronRight} size="sm" tone="muted" />
          </View>
          <Text
            class={`truncate ${props.strong ? 'text-body font-label text-foreground' : 'text-caption text-muted-foreground'} ${props.mono ? 'font-mono' : 'font-label'}`}
          >
            {props.label}
          </Text>
        </BaseButton>
        {props.aside}
      </View>
      <If when={open()}>{() => props.children()}</If>
    </View>
  );
}
