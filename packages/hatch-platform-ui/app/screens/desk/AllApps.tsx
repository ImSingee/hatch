/**
 * The window of all Apps, as the React UI has it: each App as a tile that
 * opens it, by letter or by when it last changed. Pointing at one says what
 * it is; what else there is to do with it is in its context menu.
 */
import { Text, View, locale, platform, signal, untracked } from 'nsh';
import type { Signal } from 'nsh';
import { Button as BaseButton, HoverCard } from 'nsh/base';
import { t } from 'nsh/i18n';
import {
  Avatar,
  Badge,
  Button,
  Each,
  IconAlertTriangle,
  IconPin,
  IconPlus,
  IconSettings,
  IconSparkles,
  IconStack2,
  If,
  Skeleton,
  memo,
} from '@hatch/ui';
import { IconAppWindow, IconPinnedOff, IconSearchOff } from './icons';
import type { BadgeProps, IconTileIcon } from '@hatch/ui';
import { Glyph, TriggerMenu } from '@hatch/ui/surfaces';
import type { AppOrder, AppSummary } from '../../core/apps';
import { errorText, relativeTime } from '../context';
import { Empty, Segments, Toolbar, ToolbarSearch, WindowBody } from './kit';
import { claimWindow } from './windows';

type Group = { title: string; apps: AppSummary[] };

const letterOf = (name: string): string => {
  const first = Array.from(name.trim())[0]?.toUpperCase() ?? '#';
  return /\p{L}/u.test(first) ? first : '#';
};

/** The start of the day `at` is in. */
const dayStart = (at: Date) =>
  new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();

const periodText = (updatedAt: string): string => {
  const days = Math.round(
    (dayStart(new Date()) - dayStart(new Date(updatedAt))) / 86_400_000,
  );
  return days <= 0
    ? t('web.library.recent.today')
    : days < 7
      ? t('web.library.recent.thisWeek')
      : days < 31
        ? t('web.library.recent.thisMonth')
        : t('web.library.recent.earlier');
};

/** An App's status where it is not the expected one; `null` while it is. */
export function statusBadge(status: AppSummary['status']): BadgeProps | null {
  switch (status) {
    case 'deployed':
      return null;
    case 'building':
      return { label: t('web.appStatus.building'), tone: 'accent' };
    case 'failed':
      return { label: t('web.appStatus.failed'), tone: 'danger' };
    case 'archived':
      return { label: t('web.appStatus.archived'), tone: 'neutral' };
    default:
      return { label: t('web.appStatus.draft'), tone: 'neutral' };
  }
}

const TILE_MIN = 118;
const TILE_GAP = 4;

export function AllApps(props: {
  apps: () => readonly AppSummary[];
  query: Signal<string>;
  order: Signal<AppOrder>;
  pinned: (app: AppSummary) => boolean;
  pinsRead: () => boolean;
  picture: (app: AppSummary) => IconTileIcon;
  loading: () => boolean;
  failed: () => unknown;
  retry: () => void;
  open: (app: AppSummary) => void;
  manage: (app: AppSummary) => void;
  pin: (app: AppSummary, on: boolean) => void;
  askAgent: (appId?: string) => void;
}) {
  claimWindow(() => ({
    title: t('web.nav.allApps'),
    icon: { kind: 'page', icon: IconAppWindow },
  }));
  const needle = () => props.query().trim().toLowerCase();
  const matching = memo(() =>
    props
      .apps()
      .filter((app) =>
        `${app.name} ${app.slug} ${app.description}`
          .toLowerCase()
          .includes(needle()),
      ),
  );
  const groups = memo(() => {
    const byName = props.order() === 'name';
    const made: Group[] = [];
    const sorted = [...matching()].sort((a, b) =>
      byName
        ? a.name.localeCompare(b.name, locale(), { sensitivity: 'base' })
        : Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
    );
    for (const app of sorted) {
      const title = byName ? letterOf(app.name) : periodText(app.updatedAt);
      const last = made.at(-1);
      if (last?.title === title) last.apps.push(app);
      else made.push({ title, apps: [app] });
    }
    return made;
  });
  const width = signal(0);
  const columns = () =>
    Math.max(1, Math.floor((width() + TILE_GAP) / (TILE_MIN + TILE_GAP)));
  /** A menu is open: no card shows over it. */
  const menuOpen = signal(false);
  const state = memo(() =>
    props.apps().length > 0
      ? 'list'
      : props.loading()
        ? 'loading'
        : props.failed()
          ? 'failed'
          : 'empty',
  );
  return (
    <WindowBody label={t('web.nav.allApps')}>
      {state() === 'loading' ? (
        <Skeleton lines={4} />
      ) : state() === 'failed' ? (
        <Empty
          icon={IconAlertTriangle}
          tone="danger"
          title={t('apps.loadFailed')}
          text={errorText(props.failed())}
          actions={
            <Button label={t('web.common.tryAgain')} onPress={props.retry} />
          }
        />
      ) : state() === 'empty' ? (
        <Empty
          icon={IconStack2}
          tone="accent"
          title={t('web.library.emptyTitle')}
          text={t('web.library.emptyBody')}
          actions={
            <Button
              kind="primary"
              icon={IconPlus}
              label={t('web.library.buildFirst')}
              onPress={() => props.askAgent()}
            />
          }
        />
      ) : (
        <>
          <Toolbar
            lead={
              props.apps().length === 1
                ? t('web.library.count.one', { count: 1 })
                : t('web.library.count.other', { count: props.apps().length })
            }
          >
            <ToolbarSearch
              label={t('web.library.search')}
              value={props.query()}
              onChange={(value) => props.query.set(value)}
            />
            <Segments
              label={t('web.library.groupBy')}
              value={props.order()}
              onChange={(value) => props.order.set(value)}
              items={[
                { id: 'name', label: t('web.library.groupByName') },
                { id: 'recent', label: t('web.library.groupByRecent') },
              ]}
            />
            <Button
              kind="primary"
              icon={IconPlus}
              label={t('web.library.newApp')}
              onPress={() => props.askAgent()}
            />
          </Toolbar>
          <If when={matching().length === 0}>
            <Empty
              icon={IconSearchOff}
              title={t('web.library.noMatchTitle')}
              text={t('web.library.noMatchBody', {
                query: props.query().trim(),
              })}
              actions={
                <Button
                  label={t('web.library.clearSearch')}
                  onPress={() => props.query.set('')}
                />
              }
            />
          </If>
          <View
            class="gap-4.5 self-stretch"
            onLayout={(event) => width.set(event.bounds.size.width)}
          >
            <Each of={groups()} key={(group) => group.title}>
              {(group) => (
                <View
                  class="gap-1.5"
                  // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no fieldset; the role is its group.
                  role="group"
                  accessibilityLabel={group().title}
                >
                  <View class="flex-row items-center gap-2 px-1.5">
                    <Text
                      // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
                      role="header"
                      accessibilityLevel={3}
                      class="text-caption font-heading uppercase tracking-eyebrow text-muted-foreground"
                    >
                      {group().title}
                    </Text>
                    <Text class="text-caption font-label text-muted-foreground">
                      {String(group().apps.length)}
                    </Text>
                    <View class="h-px flex-1 bg-hairline" />
                  </View>
                  <View
                    class="grid gap-1 self-stretch"
                    style={{
                      gridTemplateColumns: `repeat(${columns()}, minmax(0, 1fr))`,
                    }}
                  >
                    <Each of={group().apps} key={(app) => app.id}>
                      {(app) => (
                        <AppTile
                          app={app()}
                          pinned={props.pinned(app())}
                          pinsRead={props.pinsRead()}
                          picture={props.picture(app())}
                          menuOpen={menuOpen}
                          open={() => props.open(untracked(app))}
                          manage={() => props.manage(untracked(app))}
                          pin={(on) => props.pin(untracked(app), on)}
                          askAgent={() => props.askAgent(untracked(app).id)}
                        />
                      )}
                    </Each>
                  </View>
                </View>
              )}
            </Each>
          </View>
        </>
      )}
    </WindowBody>
  );
}

function AppTile(props: {
  app: AppSummary;
  pinned: boolean;
  pinsRead: boolean;
  picture: IconTileIcon;
  menuOpen: Signal<boolean>;
  open: () => void;
  manage: () => void;
  pin: (on: boolean) => void;
  askAgent: () => void;
}) {
  const tile = () => (
    <BaseButton
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no link element; the role is its link.
      role="link"
      class="group min-w-0 items-center gap-1.5 self-stretch rounded-(--radius-lg) px-1.5 pb-2.5 pt-3 hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-ring"
      accessibilityLabel={
        props.pinned
          ? `${props.app.name}, ${t('web.library.pinned')}`
          : props.app.name
      }
      onPress={props.open}
    >
      <View>
        <Avatar
          name={props.picture.name}
          src={props.picture.src}
          colorKey={props.picture.colorKey}
          shape="tile"
          size="xl"
          decorative
        />
        <If when={props.pinned}>
          <View
            class="absolute size-4.5 items-center justify-center rounded-full border-2 border-card bg-foreground"
            style={{ top: -4, right: -4 }}
          >
            <Glyph icon={IconPin} size="xs" color="card" />
          </View>
        </If>
      </View>
      <Text class="max-w-full truncate text-control-sm font-label text-foreground">
        {props.app.name}
      </Text>
      <Text class="max-w-full truncate text-eyebrow font-strong text-muted-foreground">
        {relativeTime(props.app.updatedAt)}
      </Text>
    </BaseButton>
  );
  const card = () => (
    <View class="gap-2.5">
      <View class="flex-row items-center gap-3">
        <Avatar
          name={props.picture.name}
          src={props.picture.src}
          colorKey={props.picture.colorKey}
          shape="tile"
          size="lg"
          decorative
        />
        <View class="min-w-0 flex-1">
          <Text class="text-body font-heading text-foreground">
            {props.app.name}
          </Text>
          <Text class="text-caption font-label text-muted-foreground">
            {t('web.library.cardMeta', {
              when: relativeTime(props.app.updatedAt),
            })}
          </Text>
        </View>
      </View>
      <If when={statusBadge(props.app.status) !== null || props.pinned}>
        <View class="flex-row flex-wrap items-center gap-1.5">
          <If when={statusBadge(props.app.status)}>
            {(badge) => <Badge label={badge().label} tone={badge().tone} />}
          </If>
          <If when={props.pinned}>
            <Text class="rounded-full bg-surface-hover px-2.5 py-0.5 text-caption font-label text-neutral-strong">
              {t('web.library.inDock')}
            </Text>
          </If>
        </View>
      </If>
      <Text class="line-clamp-4 text-control-sm text-neutral-strong">
        {props.app.description || t('web.library.noDescription')}
      </Text>
    </View>
  );
  return (
    <TriggerMenu
      context
      onOpenChange={(open) => props.menuOpen.set(open)}
      header={
        <Text class="truncate px-2.5 pb-1 pt-1.5 text-caption font-label text-muted-foreground">
          {props.app.name}
        </Text>
      }
      trigger={
        platform.desktop ? (
          <HoverCard
            openDelay={500}
            closeDelay={80}
            offset={4}
            open={props.menuOpen() ? false : undefined}
            popupClass="w-70 rounded-(--radius-md) border border-hairline bg-card p-4 shadow-dock"
            trigger={untracked(tile)}
          >
            {card()}
          </HoverCard>
        ) : (
          untracked(tile)
        )
      }
      items={[
        {
          label: t('web.common.open'),
          icon: IconAppWindow,
          onSelect: props.open,
        },
        {
          label: t('web.common.manage'),
          icon: IconSettings,
          onSelect: props.manage,
        },
        'separator',
        {
          label: props.pinned
            ? t('web.library.removeFromDock')
            : t('web.library.pinToDock'),
          icon: props.pinned ? IconPinnedOff : IconPin,
          // Which of them it is comes with the pins.
          disabled: !props.pinsRead,
          onSelect: () => props.pin(!props.pinned),
        },
        'separator',
        {
          label: t('web.library.continueWithAgent'),
          icon: IconSparkles,
          onSelect: props.askAgent,
        },
      ]}
    />
  );
}
