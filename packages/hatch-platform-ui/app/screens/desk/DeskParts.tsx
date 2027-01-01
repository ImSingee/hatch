/**
 * The parts of the desk's home as the React UI has them: the greeting, the
 * row over the widgets, a widget's panel, what shows without widgets and the
 * column of today. `Desk` lays them out and holds their state.
 */
import { Scroll, Text, View, locale, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Avatar,
  Button,
  Each,
  Icon,
  IconButton,
  IconCalendarEvent,
  IconChevronDown,
  IconChevronRight,
  IconDashboard,
  IconDots,
  IconFileText,
  IconLayoutGrid,
  IconPencil,
  IconPlus,
  IconRefresh,
  IconSparkles,
  IconStack2,
  IconTrash,
  If,
  Skeleton,
  Toast,
} from '@hatch/ui';
import { IconRoute } from './icons';
import type { IconTileIcon } from '@hatch/ui';
import { TriggerMenu } from '@hatch/ui/surfaces';
import { dayOf } from '../../core/days';
import type { DashboardSummary } from '../../core/desk';
import type { TasksPage } from '../../core/links';
import { isActiveRun } from '../../core/tasks';
import { clockTime, errorText } from '../context';
import type { Ctx } from '../context';
import type { createDashboardDialogs } from '../dashboard-dialogs';
import type { DeskState } from '../desk-state';
import { createRead } from '../read';
import { ColorTile, Empty, PANEL } from './kit';

/** "Good morning, Sam": the hour, and the user's first name. */
export function greetingOf(hour: number, name: string | null | undefined) {
  const first = name?.trim().split(/\s+/)[0];
  if (hour >= 5 && hour < 12)
    return first
      ? t('web.dashboard.greeting.morningName', { name: first })
      : t('web.dashboard.greeting.morning');
  if (hour >= 12 && hour < 18)
    return first
      ? t('web.dashboard.greeting.afternoonName', { name: first })
      : t('web.dashboard.greeting.afternoon');
  return first
    ? t('web.dashboard.greeting.eveningName', { name: first })
    : t('web.dashboard.greeting.evening');
}

/** How long an interval is, in its largest whole unit: `10 s`, `5 min`.
 * Through the catalogs, as the runtime's `Intl` writes units in English
 * whatever the language. */
export function intervalLabel(seconds: number): string {
  const count = (value: number) =>
    new Intl.NumberFormat(locale()).format(value);
  return seconds % 3600 === 0
    ? t('desk.span.hours', { count: count(seconds / 3600) })
    : seconds % 60 === 0
      ? t('desk.span.minutes', { count: count(seconds / 60) })
      : t('desk.span.seconds', { count: count(seconds) });
}

export const refreshText = (seconds: number): string =>
  seconds > 0
    ? t('web.dashboard.refresh.every', { interval: intervalLabel(seconds) })
    : t('web.dashboard.refresh.off');

const fullDate = (date: Date) =>
  new Intl.DateTimeFormat(locale(), {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(date);

/** The date, the greeting and what the dashboard is for. */
export function DeskHeading(props: {
  now: Date;
  name: string | null | undefined;
  description?: string;
  /** At the largest size, on the widest desk. */
  large: boolean;
  /** The heading's own actions, where the row over the widgets has none. */
  actions?: JSX.Element;
  /** They are beside the greeting, not under it. */
  actionsBeside?: boolean;
}) {
  return (
    <View
      class={
        props.actionsBeside
          ? 'flex-row items-end gap-3 self-stretch'
          : 'min-w-0 gap-4'
      }
    >
      <View class={`min-w-0 gap-0.5 ${props.actionsBeside ? 'flex-1' : ''}`}>
        <Text class="text-body font-label text-muted-foreground">
          {fullDate(props.now)}
        </Text>
        <Text
          // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
          role="header"
          accessibilityLevel={1}
          class={`font-heading text-foreground text-balance ${props.large ? 'text-4xl' : 'text-display'}`}
        >
          {greetingOf(props.now.getHours(), props.name)}
        </Text>
        {props.description ? (
          <Text class="mt-0.5 max-w-xl text-body text-muted-foreground text-pretty">
            {props.description}
          </Text>
        ) : null}
      </View>
      {props.actions ? (
        <View class="flex-row flex-wrap gap-2">{props.actions}</View>
      ) : null}
    </View>
  );
}

/** Starts an App, and the list of all. */
export function HeadingActions(props: {
  apps: number;
  newApp: () => void;
  allApps: () => void;
}) {
  return (
    <>
      <Button
        label={t('web.dashboard.toolbar.newApp')}
        icon={IconPlus}
        kind="primary"
        onPress={props.newApp}
      />
      <Button
        label={t('web.dashboard.allApps', { appCount: props.apps })}
        onPress={props.allApps}
      />
    </>
  );
}

const nameOf = (dashboard: DashboardSummary | null) =>
  dashboard?.name || t('web.dashboard.fallbackName');

/** The row over the widgets: which dashboard shows and how often it
 * refreshes, changing it, and a new App. */
export function DeskToolbar(props: {
  desk: DeskState;
  dialogs: ReturnType<typeof createDashboardDialogs>;
  /** The heading has these, or only the menu does. */
  newApp?: () => void;
  editButton: boolean;
  edit: () => void;
  refreshAll: () => void;
  make: () => void;
  manage: () => void;
}) {
  const { desk, dialogs } = props;
  const remove = async (dashboard: DashboardSummary) => {
    const sure = await AlertDialog.confirm({
      title: t('web.dashboard.delete.title'),
      description: t('web.dashboard.delete.deskBody', {
        name: dashboard.name,
      }),
      confirmLabel: t('web.common.delete'),
      destructive: true,
    });
    if (!sure) return;
    try {
      await desk.remove(dashboard.id);
      Toast.success(t('web.dashboard.toast.deleted'));
    } catch (error) {
      Toast.error(t('dashboards.deleteFailed'), errorText(error));
    }
  };
  const current = () => desk.current();
  return (
    <View
      class={`min-w-0 flex-row flex-wrap items-center gap-x-3 gap-y-2 ${props.editButton ? 'justify-end' : 'justify-between'}`}
    >
      <View class="min-w-0 flex-row items-center gap-1">
        <Icon icon={IconRefresh} size="sm" tone="muted" />
        <TriggerMenu
          header={
            <Text class="px-2.5 pb-1 pt-1.5 text-caption text-muted-foreground">
              {t('web.dashboard.switcher.heading')}
            </Text>
          }
          trigger={
            <View
              class="h-7.5 max-w-65 min-w-0 flex-row items-center gap-1 rounded-(--radius-sm) px-2 hover:bg-surface-hover aria-expanded:bg-surface-hover focus-visible:outline-2 focus-visible:outline-ring"
              accessibilityLabel={t('web.dashboard.switcher.label', {
                name: nameOf(current()),
              })}
            >
              <Text class="min-w-0 shrink truncate text-control-sm font-label text-foreground">
                {nameOf(current())}
              </Text>
              <Icon icon={IconChevronDown} size="sm" />
            </View>
          }
          items={[
            ...desk.dashboards().map((entry) => ({
              label: nameOf(entry),
              checked: entry.id === current()?.id,
              onSelect: () => desk.select(entry.id),
            })),
            'separator' as const,
            {
              label: t('web.dashboard.new'),
              icon: IconPlus,
              onSelect: props.make,
            },
            {
              label: t('web.dashboard.manage'),
              icon: IconDashboard,
              onSelect: props.manage,
            },
          ]}
        />
        <Text class="text-control-sm font-strong text-muted-foreground">
          {`· ${refreshText(current()?.autoRefreshSeconds ?? 0)}`}
        </Text>
      </View>
      <View class="flex-row flex-wrap items-center gap-2">
        {props.editButton ? (
          <Button
            label={t('web.dashboard.toolbar.editWidgets')}
            icon={IconPencil}
            onPress={props.edit}
          />
        ) : null}
        <TriggerMenu
          trigger={
            <View
              class="size-9 items-center justify-center rounded-(--radius-md) border border-hairline bg-card hover:bg-surface-hover aria-expanded:bg-surface-pressed focus-visible:outline-2 focus-visible:outline-ring"
              accessibilityLabel={t('web.dashboard.menu.options')}
            >
              <Icon icon={IconDots} size="lg" />
            </View>
          }
          items={[
            {
              label: t('web.dashboard.menu.refreshAll'),
              icon: IconRefresh,
              onSelect: props.refreshAll,
            },
            {
              label: t('web.dashboard.toolbar.editWidgets'),
              icon: IconPencil,
              onSelect: props.edit,
            },
            'separator',
            {
              label: t('web.common.rename'),
              icon: IconPencil,
              onSelect: () => {
                const dashboard = current();
                if (dashboard) dialogs.rename(dashboard);
              },
            },
            {
              label: t('web.dashboard.description.title'),
              icon: IconFileText,
              onSelect: () => {
                const dashboard = current();
                if (dashboard) dialogs.describe(dashboard);
              },
            },
            'separator',
            {
              label: t('web.common.delete'),
              icon: IconTrash,
              destructive: true,
              // The instance keeps at least one.
              disabled: desk.dashboards().length <= 1,
              onSelect: () => {
                const dashboard = current();
                if (dashboard) void remove(dashboard);
              },
            },
          ]}
        />
        {props.newApp ? (
          <Button
            label={t('web.dashboard.toolbar.newApp')}
            icon={IconPlus}
            kind="primary"
            onPress={props.newApp}
          />
        ) : null}
      </View>
    </View>
  );
}

/** One widget's panel: its App's picture, its name, and what it shows. */
export function WidgetPanel(props: {
  name: string;
  app: string;
  icon: IconTileIcon;
  loading: boolean;
  /** `null`: it does not refresh. */
  refresh: { busy: boolean; run: () => void } | null;
  open: () => void;
  /** Over the heading while the card is edited; the widget takes no pointer
   * then. */
  bar?: (() => JSX.Element) | null;
  children?: JSX.Element;
}) {
  return (
    <View
      class={`group flex-1 gap-2.5 self-stretch px-4.5 pb-4.5 pt-4 ${PANEL}`}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no article element; the role is its group.
      role="group"
      accessibilityLabel={props.name}
    >
      {props.bar ? untracked(() => props.bar?.()) : null}
      <View class="min-h-7 flex-row items-center gap-2.5">
        <Avatar
          name={props.icon.name}
          src={props.icon.src}
          colorKey={props.icon.colorKey}
          shape="tile"
          size="sm"
          decorative
        />
        <Text
          // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
          role="header"
          accessibilityLevel={2}
          class="min-w-0 flex-1 truncate text-control font-heading text-foreground"
        >
          {props.name}
        </Text>
        {props.loading ? (
          <Text class="text-caption font-label text-muted-foreground">
            {t('web.common.loading')}
          </Text>
        ) : null}
        <View
          class={`min-w-0 flex-row items-center gap-1 ${props.bar ? 'hidden' : ''}`}
          style={{ maxWidth: '50%' }}
        >
          {props.refresh ? (
            <IconButton
              icon={IconRefresh}
              size="sm"
              label={
                props.refresh.busy
                  ? t('web.dashboard.widget.refreshing')
                  : t('web.dashboard.widget.refresh')
              }
              disabled={props.refresh.busy}
              onPress={() => props.refresh?.run()}
            />
          ) : null}
          <BaseButton
            class="min-w-0 flex-row items-center gap-0.5 rounded-(--radius-sm) px-1 py-0.5 hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-ring"
            accessibilityLabel={t('web.dashboard.widget.open', {
              app: props.app,
            })}
            onPress={props.open}
          >
            <Text class="min-w-0 shrink truncate text-caption font-label text-muted-foreground">
              {props.app}
            </Text>
            <Icon icon={IconChevronRight} size="sm" tone="muted" />
          </BaseButton>
        </View>
      </View>
      <View class="flex-1 self-stretch" style={{ minHeight: 0 }}>
        {props.children}
        {props.bar ? <View class="absolute inset-0" /> : null}
      </View>
    </View>
  );
}

const IDEAS: readonly (() => string)[] = [
  () => t('web.dashboard.idea.habit'),
  () => t('web.dashboard.idea.reading'),
  () => t('web.dashboard.idea.budget'),
];

/** What the desk shows with no widget on it, and the step that changes it. */
export function DeskEmpty(props: {
  state: 'welcome' | 'none' | 'add' | 'editing';
  askAgent: (prompt?: string) => void;
  browseApps: () => void;
  add: () => void;
}) {
  return props.state === 'editing' ? (
    <Empty
      variant="dashed"
      title={t('web.dashboard.empty.editingTitle')}
      text={t('web.dashboard.empty.editingBody')}
    />
  ) : (
    <View
      class={`items-center justify-center self-stretch px-6 pb-8 pt-2 ${PANEL}`}
      style={{ minHeight: 280 }}
    >
      {props.state === 'add' ? (
        <Empty
          icon={IconLayoutGrid}
          title={t('web.dashboard.empty.cleanTitle')}
          text={t('web.dashboard.empty.cleanBody')}
          actions={
            <Button
              kind="primary"
              icon={IconPlus}
              label={t('web.dashboard.empty.addWidget')}
              onPress={props.add}
            />
          }
        />
      ) : props.state === 'none' ? (
        <Empty
          icon={IconStack2}
          title={t('web.dashboard.empty.noWidgetsTitle')}
          text={t('web.dashboard.empty.noWidgetsBody')}
          actions={
            <>
              <Button
                label={t('web.dashboard.empty.browseApps')}
                onPress={props.browseApps}
              />
              <Button
                kind="primary"
                icon={IconSparkles}
                label={t('web.dashboard.empty.askAgent')}
                onPress={() =>
                  props.askAgent(t('web.dashboard.agentPrompt.addWidget'))
                }
              />
            </>
          }
        />
      ) : (
        <>
          <Empty
            icon={IconSparkles}
            tone="accent"
            title={t('web.dashboard.empty.welcomeTitle')}
            text={t('web.dashboard.empty.welcomeBody')}
            actions={
              <Button
                kind="primary"
                size="lg"
                icon={IconSparkles}
                label={t('web.dashboard.empty.buildFirst')}
                onPress={() => props.askAgent()}
              />
            }
          />
          <View class="items-center gap-1.5">
            <Text class="text-caption font-label text-muted-foreground">
              {t('web.dashboard.empty.tryStarting')}
            </Text>
            <View class="flex-row flex-wrap justify-center gap-2.5">
              <Each of={IDEAS}>
                {(idea) => (
                  <Button
                    size="sm"
                    label={idea()()}
                    onPress={() => props.askAgent(idea()())}
                  />
                )}
              </Each>
            </View>
          </View>
        </>
      )}
    </View>
  );
}

const READ = 100;
const SHOWN = 8;

const runStatus = (status: string): { text: string; look: string } => {
  switch (status) {
    case 'queued':
      return {
        text: t('web.runStatus.queued'),
        look: 'bg-info-tint text-info-tint-foreground',
      };
    case 'running':
      return {
        text: t('web.runStatus.running'),
        look: 'bg-info-tint text-info-tint-foreground',
      };
    case 'succeeded':
      return {
        text: t('web.runStatus.done'),
        look: 'bg-success-tint text-success-tint-foreground',
      };
    case 'failed':
      return {
        text: t('web.runStatus.failed'),
        look: 'bg-danger-tint text-danger-tint-foreground',
      };
    default:
      return {
        text: t('web.runStatus.canceled'),
        look: 'bg-surface-hover text-neutral-strong',
      };
  }
};

/** What ran today, on the widest desk. */
export function TodayPanel(props: {
  ctx: Ctx;
  openTasks: (slug: string, page: TasksPage) => void;
  openExecutions: () => void;
  allApps: () => void;
}) {
  const { ctx } = props;
  const read = createRead(
    ctx,
    async (stop) => {
      const now = new Date();
      const page = await ctx.instance.allTaskRuns({ limit: READ }, stop);
      return page.items.filter(
        (run) => dayOf(new Date(run.createdAt), now).kind === 'today',
      );
    },
    { every: (runs) => (runs?.some(isActiveRun) ? 5000 : 60_000) },
  );
  const count = () => read.value()?.length ?? 0;
  const empty =
    'flex-1 items-center justify-center gap-2.5 rounded-(--radius-lg) border-2 border-dashed border-hairline p-3.5';
  return (
    <View
      class={`flex-1 gap-3 px-5.5 py-5 ${PANEL}`}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no article element; the role is its group.
      role="group"
      accessibilityLabel={t('web.today.title')}
    >
      <View class="flex-row items-center gap-2.5">
        <ColorTile icon={IconCalendarEvent} color="primary" size={26} />
        <Text class="flex-1 text-subsection font-heading text-foreground">
          {t('web.today.title')}
        </Text>
        {read.value() ? (
          <Text class="text-caption font-label text-muted-foreground">
            {count() === 1
              ? t('web.today.runs.one', { count: 1 })
              : t('web.today.runs.other', { count: count() })}
          </Text>
        ) : null}
      </View>
      <Text class="text-body font-label text-muted-foreground">
        {/* oxlint-disable-next-line react/purity -- Today, when the page opens. */}
        {fullDate(new Date())}
      </Text>
      <If
        when={read.value() !== null}
        else={
          <If
            when={read.failed() !== null}
            else={
              <View class="flex-1">
                <Skeleton lines={3} />
              </View>
            }
          >
            <View class={empty}>
              <Text class="text-body font-label text-foreground">
                {t('web.today.loadFailed')}
              </Text>
              <Button
                size="sm"
                label={t('web.common.tryAgain')}
                onPress={() => void read.refresh()}
              />
            </View>
          </If>
        }
      >
        <If
          when={count() > 0}
          else={
            <View class={empty}>
              <Icon icon={IconRoute} size="xl" tone="muted" />
              <Text class="text-body font-label text-muted-foreground">
                {t('web.today.empty')}
              </Text>
            </View>
          }
        >
          <Scroll class="flex-1 self-stretch" contentClass="gap-1.5">
            <Each
              of={(read.value() ?? []).slice(0, SHOWN)}
              key={(run) => run.id}
            >
              {(run) => (
                <BaseButton
                  class="min-h-11 flex-row items-center gap-2.5 rounded-(--radius-lg) bg-muted px-3 hover:bg-surface-sunken focus-visible:outline-2 focus-visible:outline-ring"
                  onPress={() =>
                    props.openTasks(run().app.slug, {
                      name: 'run',
                      runId: run().id,
                    })
                  }
                >
                  <Text class="min-w-0 flex-1 truncate text-body font-label text-foreground">
                    {`${run().app.name} · ${run().task}`}
                  </Text>
                  <Text class="text-caption font-label text-muted-foreground">
                    {clockTime(run().createdAt)}
                  </Text>
                  <Text
                    class={`rounded-full px-2 py-px text-eyebrow font-label ${runStatus(run().status).look}`}
                  >
                    {runStatus(run().status).text}
                  </Text>
                </BaseButton>
              )}
            </Each>
          </Scroll>
        </If>
      </If>
      <View class="flex-row items-center justify-between gap-2">
        <Button
          size="sm"
          label={t('web.nav.allApps')}
          onPress={props.allApps}
        />
        <Button
          size="sm"
          kind="subtle"
          label={t('web.today.executionsLink')}
          onPress={props.openExecutions}
        />
      </View>
    </View>
  );
}
