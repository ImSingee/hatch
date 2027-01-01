/**
 * The parts of a page in a window on the desk, as the React UI draws them
 * (`src/components/page`): the body, its headings and sections, cards of rows,
 * empty states and the rail of a window in two parts.
 */
import { Image, Scroll, Text, View, signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import {
  Each,
  Icon,
  IconAlertTriangle,
  IconChevronRight,
  IconGripVertical,
  IconSearch,
  If,
  Skeleton,
  TextField,
  Tooltip,
} from '@hatch/ui';
import type { IconData } from '@hatch/ui';
import { Glyph, PaneLayout, currentPane } from '@hatch/ui/surfaces';
import { errorText } from '../context';
import { DeskModeContext } from '../desk-mode';
import { WindowsContext } from './windows';
import type { TileColor } from './windows';

const FOCUS =
  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring';

const TILE: Record<TileColor, string> = {
  primary: 'bg-primary',
  gray: 'bg-tile-10',
  dark: 'bg-tile-5',
  slate: 'bg-neutral-strong',
  violet: 'bg-tile-1',
  orange: 'bg-tile-0',
  pink: 'bg-tile-8',
  amber: 'bg-tile-4',
  blue: 'bg-tile-7',
  teal: 'bg-tile-2',
  green: 'bg-tile-9',
  indigo: 'bg-tile-7',
  grape: 'bg-tile-1',
  lime: 'bg-tile-9',
  cyan: 'bg-tile-6',
};

const TILE_SIZE = {
  22: 'size-5.5 rounded-(--radius-xs)',
  26: 'size-6.5 rounded-(--radius-sm)',
  34: 'size-8.5 rounded-(--radius-md)',
};

/** An icon on a coloured tile: a window's (22), a section's (26) or an
 * example's (34). */
export function ColorTile(props: {
  icon: IconData;
  color?: TileColor;
  size?: 22 | 26 | 34;
}) {
  return (
    <View
      class={`shrink-0 items-center justify-center ${TILE_SIZE[props.size ?? 22]} ${TILE[props.color ?? 'slate']}`}
    >
      <Glyph icon={props.icon} size="sm" color="tile-foreground" />
    </View>
  );
}

/** A user's picture, or their initials on the accent. */
export function UserTile(props: {
  name: string;
  id: string;
  src: string | null;
  size: 26 | 36 | 48 | 56;
}) {
  const initials = () => {
    const words = props.name.trim().split(/\s+/);
    return (
      words.length > 1
        ? words
            .slice(0, 2)
            .map((word) => Array.from(word)[0] ?? '')
            .join('')
        : Array.from(words[0] ?? '')
            .slice(0, 2)
            .join('')
    ).toUpperCase();
  };
  const shape = () =>
    props.size === 26
      ? 'size-6.5 rounded-(--radius-sm)'
      : props.size === 36
        ? 'size-9 rounded-full'
        : props.size === 48
          ? 'size-12 rounded-(--radius-md)'
          : 'size-14 rounded-(--radius-lg)';
  return (
    <If
      when={props.src}
      else={
        <View class={`items-center justify-center bg-primary ${shape()}`}>
          <Text
            class={`font-label text-primary-foreground ${props.size === 26 ? 'text-eyebrow' : props.size === 36 ? 'text-body' : 'text-subsection'}`}
          >
            {initials()}
          </Text>
        </View>
      }
    >
      <Image src={props.src ?? ''} class={`object-cover ${shape()}`} />
    </If>
  );
}

/**
 * The scrolling body of a window. `ground`: the pale sheet cards lie on;
 * `sheet`: the white of the window itself.
 */
export function WindowBody(props: {
  label: string;
  tone?: 'ground' | 'sheet';
  /** The widest the content gets, in points. */
  size?: number;
  children?: JSX.Element;
}) {
  const windows = WindowsContext();
  const pane = currentPane();
  return (
    <Scroll
      class={`flex-1 self-stretch ${props.tone === 'sheet' ? 'bg-card' : 'bg-surface-window'}`}
      contentClass="grow"
      keyboardShouldPersistTaps="handled"
      accessibilityLabel={props.label}
    >
      <View
        class="w-full grow self-center gap-4.5 pb-7 pt-5.5"
        style={{
          maxWidth: props.size,
          paddingLeft: Math.min(28, Math.max(16, pane.width() * 0.024)),
          paddingRight: Math.min(28, Math.max(16, pane.width() * 0.024)),
        }}
        onLayout={(event) => {
          const { height } = event.bounds.size;
          if (height > 0) windows?.content.set(height);
        }}
      >
        {props.children}
      </View>
    </Scroll>
  );
}

/** The headline of a window's body, where the title bar does not name it. */
export function PageHeading(props: {
  title?: string;
  /** A short fact beside the title, such as a count. */
  meta?: string;
  description?: string;
  actions?: JSX.Element;
}) {
  return (
    <View class="flex-row flex-wrap items-end justify-between gap-x-6 gap-y-2.5">
      <View class="min-w-0 flex-1 gap-1.5" style={{ flexBasis: 320 }}>
        <View class="flex-row flex-wrap items-baseline gap-x-2.5 gap-y-1">
          {props.title ? (
            <Text
              // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
              role="header"
              accessibilityLevel={1}
              class="text-title font-heading text-foreground"
            >
              {props.title}
            </Text>
          ) : null}
          {props.meta ? (
            <Text class="text-control-sm font-label text-muted-foreground">
              {props.meta}
            </Text>
          ) : null}
        </View>
        {props.description ? (
          <Text class="max-w-xl text-body text-neutral-strong">
            {props.description}
          </Text>
        ) : null}
      </View>
      {props.actions ? (
        <View class="flex-row flex-wrap items-center gap-2">
          {props.actions}
        </View>
      ) : null}
    </View>
  );
}

/** A small label above a group, with what is there beside it. */
export function Group(props: {
  title: string;
  /** A short fact after the title, such as "3 versions". */
  meta?: string;
  /** Controls at the end of the heading row. */
  aside?: JSX.Element;
  /** One muted line under the content. */
  note?: string;
  children?: JSX.Element;
}) {
  return (
    <View
      class="min-w-0 gap-2 self-stretch"
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no fieldset; the role is its group.
      role="group"
      accessibilityLabel={props.title}
    >
      <View class="min-h-7.5 flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-1.5">
        <View class="min-w-0 flex-row flex-wrap items-baseline gap-x-2.5 gap-y-1">
          <Text
            // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
            role="header"
            accessibilityLevel={2}
            class="text-caption font-heading uppercase tracking-eyebrow text-muted-foreground"
          >
            {props.title}
          </Text>
          {props.meta ? (
            <Text class="text-caption font-label text-muted-foreground">
              {props.meta}
            </Text>
          ) : null}
        </View>
        {props.aside ? (
          <View class="flex-row flex-wrap items-center gap-2">
            {props.aside}
          </View>
        ) : null}
      </View>
      {props.children}
      {props.note ? (
        <Text class="px-1.5 text-caption text-muted-foreground">
          {props.note}
        </Text>
      ) : null}
    </View>
  );
}

/** Columns side by side where there is room, else one under the other. */
export function Columns(props: { children?: JSX.Element }) {
  return (
    <View class="flex-row flex-wrap items-start gap-4.5 self-stretch">
      {props.children}
    </View>
  );
}

export function Column(props: {
  /** The narrowest it gets beside another, in points. */
  basis?: number;
  /** Takes the room the others leave. */
  grow?: boolean;
  children?: JSX.Element;
}) {
  return (
    <View
      class="min-w-0 gap-4.5"
      style={{
        flexBasis: props.basis ?? 400,
        flexGrow: props.grow ? 999 : 1,
        flexShrink: 1,
      }}
    >
      {props.children}
    </View>
  );
}

/** Grouped content: an outline, flat. Each row in it draws the line over it,
 * which the card's edge takes from the first. */
export function GroupCard(props: {
  /** For free content; not for rows. */
  padded?: boolean;
  /** An outline for what is not set up yet. */
  dashed?: boolean;
  children?: JSX.Element;
}) {
  return (
    <View
      class={`min-w-0 self-stretch overflow-hidden rounded-(--radius-lg) border ${props.dashed ? 'border-dashed border-control-border' : 'border-hairline bg-card'} ${props.padded ? 'gap-3 p-4' : ''}`}
    >
      {props.children}
    </View>
  );
}

const LINE = '-mt-px border-t border-hairline';

/** A padded block in a card, for a form or free content. */
export function GroupBlock(props: { children?: JSX.Element }) {
  return <View class={`gap-3 p-4 ${LINE}`}>{props.children}</View>;
}

/** The muted strip that closes a card. */
export function GroupFooter(props: { children?: JSX.Element }) {
  return (
    <View
      class={`flex-row flex-wrap items-center justify-between gap-x-3 gap-y-2 bg-muted px-4 py-2.5 ${LINE}`}
    >
      {typeof props.children === 'string' ? (
        <Text class="text-control-sm text-muted-foreground">
          {props.children}
        </Text>
      ) : (
        props.children
      )}
    </View>
  );
}

/** One label and its value; `stack` puts a long value under it. */
export function Fact(props: {
  label: string;
  value?: string;
  mono?: boolean;
  stack?: boolean;
  children?: JSX.Element;
}) {
  return (
    <View
      class={`min-h-11.5 px-4 ${LINE} ${props.stack ? 'justify-center gap-1 py-2.5' : 'flex-row items-center justify-between gap-x-3 gap-y-1 py-1.5'}`}
    >
      <Text class="shrink-0 text-body font-label text-neutral-strong">
        {props.label}
      </Text>
      <View
        class={`min-w-0 flex-row flex-wrap items-center gap-x-2 gap-y-1 ${props.stack ? '' : 'flex-1 justify-end'}`}
      >
        {props.value === undefined ? null : (
          <Text
            style={{ userSelect: 'text' }}
            class={`min-w-0 text-foreground ${props.stack ? '' : 'text-right'} ${props.mono ? 'font-mono text-caption' : 'text-body'}`}
          >
            {props.value}
          </Text>
        )}
        {props.children}
      </View>
    </View>
  );
}

/** A row that leads somewhere. */
export function LinkRow(props: { label: string; onPress: () => void }) {
  return (
    <BaseButton
      class={`min-h-11.5 flex-row items-center justify-between gap-3 self-stretch px-4 hover:bg-surface-hover ${LINE} ${FOCUS}`}
      onPress={props.onPress}
    >
      <Text class="text-body font-label text-foreground">{props.label}</Text>
      <Icon icon={IconChevronRight} tone="muted" />
    </BaseButton>
  );
}

/** The neutral tile that leads a row. */
export function LeadTile(props: { icon: IconData }) {
  return (
    <View class="size-8.5 shrink-0 items-center justify-center rounded-(--radius-md) bg-muted">
      <Icon icon={props.icon} size="lg" tone="muted" />
    </View>
  );
}

/** What a row is dragged by; with the keyboard on it, the arrows up and down
 * move the row one place. */
export function Grip(props: { name: string; onMove: (by: -1 | 1) => void }) {
  return (
    <View
      captureKeys={['ArrowUp', 'ArrowDown']}
      onKeyDown={(event) => {
        if (event.key === 'ArrowUp') props.onMove(-1);
        else if (event.key === 'ArrowDown') props.onMove(1);
      }}
    >
      <BaseButton
        class={`size-6 shrink-0 cursor-grab items-center justify-center rounded-(--radius-xs) ${FOCUS}`}
        accessibilityLabel={t('web.providers.reorderNamed', {
          name: props.name,
        })}
      >
        <Icon icon={IconGripVertical} size="md" tone="muted" />
      </BaseButton>
    </View>
  );
}

/** A row: what leads it, a title, a line under it and what is at its end. */
export function Item(props: {
  lead?: JSX.Element;
  title: string;
  /** Beside the title, such as a badge. */
  marks?: JSX.Element;
  meta?: string;
  metaMono?: boolean;
  trailing?: JSX.Element;
  onPress?: () => void;
  children?: JSX.Element;
}) {
  const body = () => (
    <>
      {props.lead}
      <View class="min-w-0 flex-1 gap-0.5">
        <View class="flex-row flex-wrap items-center gap-x-2 gap-y-1">
          <Text class="min-w-0 text-body font-label text-foreground">
            {props.title}
          </Text>
          {props.marks}
        </View>
        {props.meta ? (
          <Text
            class={`text-caption text-muted-foreground ${props.metaMono ? 'font-mono' : ''}`}
          >
            {props.meta}
          </Text>
        ) : null}
        {props.children}
      </View>
      {props.trailing ? (
        <View class="shrink-0 flex-row flex-wrap items-center justify-end gap-1.5">
          {props.trailing}
        </View>
      ) : null}
    </>
  );
  const look = `min-h-11.5 flex-row items-center gap-3 self-stretch px-4 py-2.5 ${LINE}`;
  return (
    <>
      {untracked(() => props.onPress) ? (
        <BaseButton
          class={`${look} hover:bg-surface-hover ${FOCUS}`}
          onPress={() => props.onPress?.()}
        >
          {body()}
        </BaseButton>
      ) : (
        <View class={look}>{body()}</View>
      )}
    </>
  );
}

/**
 * Nothing here yet. `page` fills the body of a window; `dashed` is in place of
 * a group's content.
 */
export function Empty(props: {
  icon?: IconData;
  tone?: 'neutral' | 'accent' | 'danger';
  variant?: 'page' | 'dashed';
  title: string;
  text?: string;
  actions?: JSX.Element;
}) {
  const dashed = () => props.variant === 'dashed';
  return (
    <View
      class={
        dashed()
          ? 'items-center gap-2 self-stretch rounded-(--radius-lg) border-2 border-dashed border-hairline bg-muted px-4 py-7'
          : 'm-auto w-full max-w-105 items-center gap-3 px-4 py-10'
      }
    >
      {props.icon ? (
        <View
          class={`items-center justify-center ${dashed() ? 'size-10 rounded-(--radius-md)' : 'size-14 rounded-(--radius-lg)'} ${props.tone === 'accent' ? 'bg-primary-tint' : props.tone === 'danger' ? 'bg-danger-tint' : 'bg-surface-hover'}`}
        >
          <Icon
            icon={props.icon}
            size={dashed() ? 'xl' : '2xl'}
            tone={
              props.tone === 'accent'
                ? 'accent'
                : props.tone === 'danger'
                  ? 'danger'
                  : 'muted'
            }
          />
        </View>
      ) : null}
      <Text
        class={`text-center font-heading text-foreground text-balance ${dashed() ? 'text-body' : 'text-section'}`}
      >
        {props.title}
      </Text>
      {props.text ? (
        <Text
          class={`text-center text-muted-foreground text-pretty ${dashed() ? 'max-w-85 text-control-sm' : 'text-body'}`}
        >
          {props.text}
        </Text>
      ) : null}
      {props.actions ? (
        <View class="mt-1 flex-row flex-wrap justify-center gap-2">
          {props.actions}
        </View>
      ) : null}
    </View>
  );
}

/** The one muted line in place of the rows of an empty list. */
export function EmptyLine(props: { children: string }) {
  return (
    <Text class="px-4 py-3.5 text-control-sm text-muted-foreground">
      {props.children}
    </Text>
  );
}

/** A panel on the desk's ground, such as a widget's. */
export const PANEL =
  'rounded-(--radius-window) border border-card bg-surface-widget shadow-card backdrop-blur-md';

/** A note that says where a change is made instead. */
export function Callout(props: {
  title: string;
  text?: string;
  children?: JSX.Element;
}) {
  return (
    <View class="gap-1.5 self-stretch rounded-(--radius-xl) border-2 border-dashed border-hairline px-4.5 py-4">
      <Text class="text-body font-heading text-foreground">{props.title}</Text>
      {props.text ? (
        <Text class="text-control-sm text-neutral-strong">{props.text}</Text>
      ) : null}
      {props.children}
    </View>
  );
}

/** What a page that reads something shows before that is there. */
export function Reading(props: {
  failed?: unknown;
  title: string;
  retry: () => void;
  action: JSX.Element;
}) {
  return (
    <If when={props.failed} else={<Skeleton lines={4} />}>
      <Empty
        variant="dashed"
        tone="danger"
        icon={IconAlertTriangle}
        title={props.title}
        text={errorText(props.failed)}
        actions={props.action}
      />
    </If>
  );
}

/** The controls over a list: what it holds, then how to narrow it. */
export function Toolbar(props: { lead?: string; children?: JSX.Element }) {
  return (
    <View class="flex-row flex-wrap items-center gap-x-3 gap-y-2.5 self-stretch">
      {props.lead ? (
        <Text
          class="min-w-0 grow text-body font-label text-muted-foreground"
          style={{ flexBasis: 160 }}
        >
          {props.lead}
        </Text>
      ) : null}
      {props.children}
    </View>
  );
}

/** The search field of a toolbar. */
export function ToolbarSearch(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <View style={{ width: 340, flexShrink: 1, minWidth: 200 }}>
      <TextField
        kind="search"
        icon={IconSearch}
        label={props.label}
        labelHidden
        placeholder={props.label}
        value={props.value}
        onChange={props.onChange}
      />
    </View>
  );
}

/** Pages side by side, as a segmented control. */
export function LinkTabs(props: {
  label: string;
  tabs: readonly {
    key: string;
    label: string;
    icon?: IconData;
    current: boolean;
    open: () => void;
  }[];
}) {
  return (
    <View
      class="flex-row gap-0.5 self-start rounded-(--radius-lg) bg-surface-sunken p-0.75"
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no nav element; the role is its landmark.
      role="navigation"
      accessibilityLabel={props.label}
    >
      <Each of={props.tabs} key={(tab) => tab.key}>
        {(tab) => (
          <BaseButton
            selected={tab().current}
            class={`min-h-9 flex-row items-center gap-1.75 rounded-(--radius-md) px-3.5 selected:bg-card selected:shadow-card ${FOCUS}`}
            onPress={() => untracked(tab).open()}
          >
            {tab().icon ? (
              <Icon
                icon={tab().icon as IconData}
                tone={tab().current ? 'default' : 'muted'}
              />
            ) : null}
            <Text
              class={`text-body font-label ${tab().current ? 'text-foreground' : 'text-neutral-strong'}`}
            >
              {tab().label}
            </Text>
          </BaseButton>
        )}
      </Each>
    </View>
  );
}

export type RailItem = {
  key: string;
  label: string;
  icon: IconData;
  color?: TileColor;
  current: boolean;
  open: () => void;
  /** More words the search finds it by. */
  keywords?: string;
};

export type RailGroup = { label?: string; items: readonly RailItem[] };

const RAIL_WIDTH = 248;
/** Narrower, the rail lies over the section. */
const RAIL_FROM = 739;

/** A window in two parts: the list of its sections, and the one that shows. */
export function WindowSplit(props: {
  /** Names the list of the sections. */
  label: string;
  identity: { tile: JSX.Element; name: string; meta?: string };
  /** Names the field that narrows the list. */
  searchLabel: string;
  groups: readonly RailGroup[];
  footer?: JSX.Element;
  children?: JSX.Element;
}) {
  const pane = currentPane();
  const beside = () => pane.width() >= RAIL_FROM;
  const query = signal('');
  const groups = () => {
    const words = query().trim().toLowerCase();
    return props.groups
      .map((group) => ({
        ...group,
        items: group.items.filter((item) =>
          `${item.label} ${item.keywords ?? ''}`.toLowerCase().includes(words),
        ),
      }))
      .filter((group) => group.items.length > 0);
  };
  const identity = () => (
    <View
      class={`min-w-0 flex-row items-center gap-3 px-1.5 ${beside() ? 'pb-3.5 pt-1' : 'flex-1'}`}
    >
      {untracked(() => props.identity.tile)}
      <View class="min-w-0 flex-1 gap-px">
        <Text class="truncate text-subsection font-heading text-foreground">
          {props.identity.name}
        </Text>
        {props.identity.meta ? (
          <Text class="truncate text-caption font-label text-muted-foreground">
            {props.identity.meta}
          </Text>
        ) : null}
      </View>
    </View>
  );
  const link = (item: () => RailItem) => (
    <BaseButton
      selected={item().current}
      class={`min-h-9.5 shrink-0 flex-row items-center gap-2.5 rounded-(--radius-md) px-2.5 hover:bg-surface-hover selected:bg-card selected:shadow-card ${FOCUS}`}
      onPress={() => untracked(item).open()}
    >
      <ColorTile
        icon={item().icon}
        color={item().color ?? 'primary'}
        size={26}
      />
      <Text class="truncate text-body font-label text-foreground">
        {item().label}
      </Text>
    </BaseButton>
  );
  return (
    <View
      class={`flex-1 self-stretch ${beside() ? 'flex-row' : ''}`}
      style={{ minHeight: 0 }}
    >
      <If
        when={beside()}
        else={
          <View class="gap-2.5 self-stretch border-b border-hairline bg-muted p-3">
            <View class="flex-row flex-wrap items-center gap-3">
              {identity()}
              <View class="flex-row gap-2">{props.footer}</View>
            </View>
            <Scroll horizontal class="grow-0 self-stretch">
              <View
                class="flex-row gap-1 p-1"
                // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no nav element; the role is its landmark.
                role="navigation"
                accessibilityLabel={props.label}
              >
                <Each
                  of={props.groups.flatMap((group) => group.items)}
                  key={(item) => item.key}
                >
                  {link}
                </Each>
              </View>
            </Scroll>
          </View>
        }
      >
        <Scroll
          class="grow-0 self-stretch border-r border-hairline bg-muted"
          style={{ width: RAIL_WIDTH }}
          contentClass="grow gap-1 px-3 py-4"
        >
          {identity()}
          <View class="mb-2">
            <TextField
              kind="search"
              icon={IconSearch}
              label={props.searchLabel}
              labelHidden
              placeholder={props.searchLabel}
              value={query()}
              onChange={(value) => query.set(value)}
            />
          </View>
          <View
            class="gap-1"
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no nav element; the role is its landmark.
            role="navigation"
            accessibilityLabel={props.label}
          >
            <If when={groups().length === 0}>
              <Text class="px-2.5 py-2 text-control-sm text-muted-foreground">
                {t('web.page.rail.noMatch', { query: query().trim() })}
              </Text>
            </If>
            <Each
              of={groups()}
              key={(group) => group.label ?? group.items[0]?.key ?? ''}
            >
              {(group) => (
                <View class="gap-1">
                  {group().label ? (
                    <Text class="px-2.5 pb-0.5 pt-2.5 text-eyebrow font-heading uppercase tracking-eyebrow text-muted-foreground">
                      {group().label}
                    </Text>
                  ) : null}
                  <Each of={group().items} key={(item) => item.key}>
                    {link}
                  </Each>
                </View>
              )}
            </Each>
          </View>
          {props.footer ? (
            <View class="mt-auto gap-2 px-1.5 pt-4">{props.footer}</View>
          ) : null}
        </Scroll>
      </If>
      <View class="min-w-0 flex-1 self-stretch">
        <PaneLayout
          width={() => pane.width() - (beside() ? RAIL_WIDTH : 0)}
          fold={() => null}
          corner
        >
          {props.children}
        </PaneLayout>
      </View>
    </View>
  );
}

/** A small button whose full name says more than its label. */
export function SmallButton(props: {
  label: string;
  name: string;
  icon?: IconData;
  trailing?: IconData;
  /** Without an outline. */
  plain?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <BaseButton
      class={`h-7 flex-row items-center gap-1 rounded-(--radius-sm) hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50 ${props.plain ? 'px-2' : 'border border-hairline bg-card px-2.5'}`}
      accessibilityLabel={props.name}
      disabled={props.disabled}
      onPress={props.onPress}
    >
      {props.icon ? <Icon icon={props.icon} size="sm" /> : null}
      <Text class="text-control-sm font-label text-foreground">
        {props.label}
      </Text>
      {props.trailing ? <Icon icon={props.trailing} size="sm" /> : null}
    </BaseButton>
  );
}

/** One of a few choices, side by side. */
export function Segments<T extends string>(props: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  items: readonly { id: T; label: string }[];
  /** As wide as its container. */
  fill?: boolean;
}) {
  return (
    <View
      class={`min-w-0 flex-row gap-0.5 rounded-(--radius-md) bg-surface-sunken p-0.75 ${props.fill ? 'self-stretch' : 'self-start'}`}
      role="radiogroup"
      accessibilityLabel={props.label}
    >
      <Each of={props.items} key={(item) => item.id}>
        {(item) => (
          <BaseButton
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role, jsx-a11y/role-has-required-aria-props -- NSH has no input element; accessibilityState says which one is on.
            role="radio"
            selected={item().id === props.value}
            accessibilityState={{ checked: item().id === props.value }}
            class={`min-h-7 items-center justify-center rounded-(--radius-sm) selected:bg-card selected:shadow-card ${props.fill ? 'grow px-1' : 'px-3'} ${FOCUS}`}
            onPress={() => props.onChange(untracked(item).id)}
          >
            <Text
              class={`text-control-sm font-label ${item().id === props.value ? 'text-foreground' : 'text-neutral-strong'}`}
            >
              {item().label}
            </Text>
          </BaseButton>
        )}
      </Each>
    </View>
  );
}

/** Two fields of a form side by side on a desk, where they fit. */
export function FieldPair(props: { children?: JSX.Element }) {
  const windows = DeskModeContext();
  return (
    <View
      class="grid items-start gap-4 self-stretch"
      style={{
        gridTemplateColumns: windows()
          ? 'repeat(auto-fit, minmax(180px, 1fr))'
          : '1fr',
      }}
    >
      {props.children}
    </View>
  );
}

/** A red icon without a frame, which takes something away. */
export function RedIconButton(props: {
  icon: IconData;
  label: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Tooltip label={props.label}>
      <BaseButton
        class={`size-7 items-center justify-center rounded-(--radius-sm) hover:bg-danger-tint disabled:opacity-40 ${FOCUS}`}
        accessibilityLabel={props.label}
        disabled={props.disabled}
        onPress={props.onPress}
      >
        <Icon icon={props.icon} tone={props.disabled ? 'muted' : 'danger'} />
      </BaseButton>
    </Tooltip>
  );
}
