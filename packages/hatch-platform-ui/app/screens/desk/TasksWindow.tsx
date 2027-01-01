/**
 * The pages about an App's tasks in a window on a desk: what it can run, one
 * task with its input, its runs, and one run. `Tasks` and the pages it shows
 * have them where there is less room.
 */
import { Text, View, cleanup, signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Avatar,
  Badge,
  Button,
  Each,
  Icon,
  IconAlertTriangle,
  IconButton,
  IconClock,
  IconCopy,
  IconInfoCircle,
  IconPlayerPlay,
  IconPlayerStop,
  IconRefresh,
  IconSettings,
  IconSparkles,
  If,
  Select,
  Skeleton,
  Toast,
  onScreen,
} from '@hatch/ui';
import { IconHandClick, IconLoader, IconTimeline, IconWebhook } from './icons';
import type { IconData } from '@hatch/ui';
import { manageRequests } from '../../core/app-manage';
import type { AppManage } from '../../core/app-manage';
import { UiError, mayBeDone } from '../../core/errors';
import { managePath, tasksPath } from '../../core/links';
import type { TasksPage } from '../../core/links';
import { boundedText } from '../../core/steps';
import { isActiveRun, platformRunError } from '../../core/tasks';
import type {
  AppTask,
  AppTasks,
  TaskRun,
  TaskRunDetail,
  TaskRunStep,
} from '../../core/tasks';
import type { JsonValue } from '../../core/types';
import { errorText, relativeTime } from '../context';
import type { Ctx } from '../context';
import { LogText } from '../log-text';
import { createPicture } from '../picture-state';
import { createRead } from '../read';
import { createRunPages } from '../run-pages';
import { TaskInput } from '../TaskInput';
import { appIdOf, readAgainIn, showsTasksAt } from '../task-parts';
import type { TaskPageProps } from '../task-parts';
import { statusBadge } from './AllApps';
import {
  Callout,
  Column,
  Columns,
  Empty,
  EmptyLine,
  Fact,
  Group,
  GroupCard,
  LinkTabs,
  Toolbar,
  WindowBody,
} from './kit';
import { createWebhookPath } from './manage/automation';
import { CompatibilityNotice, Notice } from './manage/overview';
import { runs as supported } from './manage/shared';
import {
  Code,
  Rich,
  Table,
  TextLink,
  Words,
  copierOf,
  stampText,
} from './parts';
import {
  RunStatusBadge,
  TimelineItem,
  durationText,
  runStatusBadge,
  runTriggerText,
} from './run-status';
import { RunGroup } from './run-table';
import { claimWindow } from './windows';

export function TasksWindow(props: TaskPageProps & { page: TasksPage }) {
  const { page, ...rest } = untracked(() => ({ ...props }));
  switch (page.name) {
    case 'tasks':
      return <TaskListPage {...rest} />;
    case 'task':
      return <OneTaskPage {...rest} task={page.task} />;
    case 'runs':
      return <RunsPage {...rest} task={page.task} />;
    case 'run':
      return <RunPage {...rest} runId={page.runId} />;
  }
}

type Of = { app: AppManage; tasks: AppTasks };

/** The App, and the tasks it runs now. */
function createTasksOf({ ctx, app: target }: TaskPageProps) {
  const requests = manageRequests(ctx.instance);
  const read = createRead<Of>(
    ctx,
    async (stop) => {
      // By its id from here on: a link may name a slug it had before.
      const app = await requests.read(target.appId, stop);
      return { app, tasks: await ctx.instance.appTasks(app.id, stop) };
    },
    {
      every: (now) =>
        readAgainIn(now !== null && now.tasks.queued + now.tasks.running > 0),
    },
  );
  const app = () => read.value()?.app ?? null;
  const icon = createPicture(
    () => app()?.iconPath ?? null,
    (path, stop) => ctx.instance.appIcon(path, 128, stop),
  );
  return { read, app, icon };
}
type TasksOf = ReturnType<typeof createTasksOf>;

const pictureOf = (of: TasksOf, slug: string) => ({
  name: of.app()?.name ?? slug,
  src: of.icon() ?? undefined,
  colorKey: of.app()?.id,
});

/** The window of an App's tasks: the App, how to change it, and the pages
 * about its tasks as tabs. */
function Frame(props: {
  page: TaskPageProps;
  of: TasksOf;
  tab: 'run' | 'runs';
  /** After the App's name in the window's title. */
  title?: string;
  children: (now: () => Of) => JSX.Element;
}) {
  const { of } = props;
  const { app: target, open, details, askAgent } = untracked(() => props.page);
  const { app, read } = of;
  const slug = () => app()?.slug ?? target.slug;
  const title = () => {
    const name = app()?.name ?? target.slug;
    return props.title
      ? `${name} · ${props.title}`
      : t('web.tasks.window.title', { app: name });
  };
  claimWindow(() => {
    const badge = app() ? statusBadge(app()!.status) : null;
    return {
      title: title(),
      icon: { kind: 'app', icon: pictureOf(of, target.slug) },
      badge: badge ? () => <Badge {...badge} /> : undefined,
      closeTo: {
        path: managePath(slug()),
        label: t('web.tasks.window.closeLabel', {
          app: app()?.name ?? target.slug,
        }),
      },
    };
  });
  return (
    <WindowBody label={title()}>
      <If
        when={read.value()}
        else={
          <If when={read.failed()} else={<Skeleton lines={5} />}>
            {(error) => (
              <Empty
                tone="danger"
                icon={IconAlertTriangle}
                title={t('tasks.loadFailed')}
                text={errorText(error())}
                actions={
                  <Button
                    icon={IconRefresh}
                    label={t('web.common.retry')}
                    onPress={() => void read.refresh()}
                  />
                }
              />
            )}
          </If>
        }
      >
        {(now) => (
          <>
            <View class="flex-row flex-wrap items-center gap-x-5 gap-y-4">
              <Avatar
                name={now().app.name}
                src={of.icon() ?? undefined}
                colorKey={now().app.id}
                shape="tile"
                size="xl"
                decorative
              />
              <View class="min-w-0 flex-1 gap-1.5" style={{ flexBasis: 360 }}>
                <Text
                  // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
                  role="header"
                  accessibilityLevel={2}
                  class="text-display font-heading text-foreground"
                >
                  {now().app.name}
                </Text>
                <If when={now().app.description}>
                  {(text) => (
                    <Text class="text-body-lg text-neutral-strong">
                      {text()}
                    </Text>
                  )}
                </If>
                <Words size="xs" strong tone="muted">
                  {t('web.tasks.window.meta', { slug: now().app.slug })}
                </Words>
              </View>
              <View class="flex-row flex-wrap gap-2">
                <Button
                  size="lg"
                  icon={IconSparkles}
                  label={t('web.tasks.window.editWithAgent')}
                  onPress={() => askAgent(untracked(now).app.id)}
                />
                <Button
                  size="lg"
                  icon={IconSettings}
                  label={t('web.common.manage')}
                  onPress={details}
                />
              </View>
            </View>
            <LinkTabs
              label={t('web.tasks.window.tabsLabel')}
              tabs={[
                {
                  key: 'run',
                  label: t('web.tasks.window.tab.run'),
                  icon: IconPlayerPlay,
                  current: props.tab === 'run',
                  open: () => open({ name: 'tasks' }),
                },
                {
                  key: 'runs',
                  label: t('web.tasks.runs.title'),
                  icon: IconTimeline,
                  current: props.tab === 'runs',
                  open: () => open({ name: 'runs' }),
                },
              ]}
            />
            {untracked(() => props.children(now))}
          </>
        )}
      </If>
    </WindowBody>
  );
}

/** Why the App's tasks cannot run now, if so. */
function Availability(props: { ctx: Ctx; of: () => Of }) {
  const app = () => props.of().app;
  const text = () => {
    if (app().status === 'archived') return t('web.tasks.notice.archived');
    if (app().compatibility && !supported(app())) return null;
    if (!app().live) return t('web.tasks.notice.notDeployed');
    return props.of().tasks.available ? null : t('web.tasks.notice.noTasks');
  };
  return (
    <If
      when={text()}
      else={
        <If when={app().compatibility && !supported(app())}>
          <CompatibilityNotice ctx={props.ctx} app={app} />
        </If>
      }
    >
      {(words) => (
        <Notice tone="neutral" icon={IconInfoCircle} text={words()} />
      )}
    </If>
  );
}

function Trigger(props: { icon: IconData; label: string }) {
  return (
    <View class="flex-row items-center gap-1 rounded-(--radius-sm) bg-muted px-2 py-0.5">
      <Icon icon={props.icon} size="sm" tone="muted" />
      <Text class="text-caption font-label text-neutral-strong">
        {props.label}
      </Text>
    </View>
  );
}

const activityText = (task: AppTask): string =>
  task.running + task.queued > 0
    ? t('web.tasks.activity', { running: task.running, queued: task.queued })
    : task.latestRun
      ? t('web.tasks.lastRun', { when: relativeTime(task.latestRun.createdAt) })
      : t('web.tasks.neverRun');

function TaskListPage(props: TaskPageProps) {
  const of = createTasksOf(props);
  showsTasksAt(
    props,
    () => of.app()?.slug,
    () => ({ name: 'tasks' }),
  );
  const line = (task: () => AppTask) => (
    <View class="flex-row items-start justify-between gap-3">
      <View class="min-w-0 flex-1 gap-1.5">
        <View class="flex-row flex-wrap items-center gap-2">
          <Text class="text-body font-heading text-foreground">
            {task().title}
          </Text>
          <Words size="xs" tone="muted" mono>
            {task().method}
          </Words>
        </View>
        <If when={task().description}>
          {(text) => <Words tone="muted">{text()}</Words>}
        </If>
        <View class="flex-row flex-wrap gap-1.5">
          <Trigger icon={IconHandClick} label={t('web.runTrigger.manual')} />
          <If when={task().schedules.length > 0}>
            <Trigger
              icon={IconClock}
              label={
                task().schedules.length === 1
                  ? task().schedules[0].schedule
                  : t('web.tasks.schedules.other', {
                      count: task().schedules.length,
                    })
              }
            />
          </If>
          <If when={task().webhookPath !== null}>
            <Trigger icon={IconWebhook} label={t('web.runTrigger.webhook')} />
          </If>
        </View>
        <Words size="xs" tone="muted">
          {activityText(task())}
        </Words>
      </View>
      <View class="shrink-0 flex-row items-center gap-2">
        <If when={task().latestRun}>
          {(latest) => <RunStatusBadge status={latest().status} />}
        </If>
        <Button
          kind="primary"
          icon={IconPlayerPlay}
          label={t('web.tasks.run')}
          onPress={() =>
            props.open({ name: 'task', task: untracked(task).name })
          }
        />
      </View>
    </View>
  );
  return (
    <Frame page={props} of={of} tab="run">
      {(now) => (
        <>
          <Availability ctx={props.ctx} of={now} />
          <Columns>
            <Column grow basis={440}>
              <Group
                title={t('web.tasks.section.tasks')}
                meta={
                  now().tasks.available
                    ? String(now().tasks.tasks.length)
                    : undefined
                }
                note={
                  !now().tasks.available
                    ? undefined
                    : now().tasks.concurrency === 1
                      ? t('web.tasks.concurrency.one', { count: 1 })
                      : t('web.tasks.concurrency.other', {
                          count: now().tasks.concurrency,
                        })
                }
              >
                <GroupCard padded>
                  <If
                    when={now().tasks.available}
                    else={<EmptyLine>{t('web.tasks.empty')}</EmptyLine>}
                  >
                    <View class="gap-5">
                      <Each of={now().tasks.tasks} key={(task) => task.name}>
                        {line}
                      </Each>
                    </View>
                  </If>
                </GroupCard>
              </Group>
            </Column>
            <Column basis={420}>
              <RecentRuns page={props} />
            </Column>
          </Columns>
        </>
      )}
    </Frame>
  );
}

/** Runs shown on a page about something else. */
const RECENT = 5;

/** The latest runs of the App, or of one `task` of it. */
function RecentRuns(props: {
  page: TaskPageProps;
  task?: string;
  /** Calls the listener when the page started a run. */
  onStarted?: (listener: () => void) => void;
}) {
  const { ctx, app, open } = untracked(() => props.page);
  const task = untracked(() => props.task);
  const appId = appIdOf(ctx, app);
  const read = createRead(
    ctx,
    async (stop) => {
      const page = { task, limit: RECENT };
      return (await ctx.instance.taskRuns(await appId(stop), page, stop)).items;
    },
    { every: (runs) => readAgainIn(runs?.some(isActiveRun) ?? false) },
  );
  untracked(() => props.onStarted)?.(() => void read.follow());
  return (
    <RunGroup
      title={t('web.tasks.runs.recent')}
      runs={read.value() ?? []}
      loading={read.value() === null && !read.failed()}
      empty={
        read.value() === null
          ? t('web.tasks.runs.loadFailed')
          : task
            ? t('web.tasks.runs.emptyTask')
            : t('web.tasks.runs.emptyAll')
      }
      {...(task ? {} : taskColumn())}
      aside={
        <If when={(read.value()?.length ?? 0) > 0}>
          <TextLink
            label={t('web.tasks.runs.viewAll')}
            onPress={() => open({ name: 'runs', ...(task ? { task } : {}) })}
          />
        </If>
      }
      onOpen={(run) => open({ name: 'run', runId: run.id })}
    >
      <If when={read.value() === null && read.failed()}>
        <RunsFailed busy={read.asked()} retry={() => void read.refresh()} />
      </If>
    </RunGroup>
  );
}

/** Which task a run is of, where there are several. */
const taskColumn = () => ({
  lead: { key: 'task', title: t('web.taskRun.row.task'), grow: 1.4 },
  leadCell: (run: () => TaskRun) => (
    <Words strong cut>
      {run().task}
    </Words>
  ),
});

function RunsFailed(props: { busy: boolean; retry: () => void }) {
  return (
    <View class="flex-row items-center justify-center gap-3 rounded-(--radius-lg) bg-danger-tint px-3 py-2">
      <Words>{t('web.tasks.runs.loadFailed')}</Words>
      <Button
        size="sm"
        label={t('web.common.retry')}
        loading={props.busy}
        onPress={props.retry}
      />
    </View>
  );
}

/** Why the instance did not start a run. */
function refusal(error: unknown): string {
  switch (error instanceof UiError ? error.code : null) {
    case 'too_many':
      return t('tasks.queueFull');
    case 'too_large':
      return t('tasks.inputTooLarge');
    default:
      return errorText(error);
  }
}

function OneTaskPage(props: TaskPageProps & { task: string }) {
  const { ctx, task: name } = props;
  const of = createTasksOf(props);
  const task = () =>
    of.read.value()?.tasks.tasks.find((one) => one.name === name) ?? null;
  showsTasksAt(
    props,
    () => of.app()?.slug,
    () => ({ name: 'task', task: name }),
  );
  const seen = onScreen();
  /** The page is gone; what `seen` says stays as it was then. */
  let gone = false;
  cleanup(() => {
    gone = true;
  });
  let started = () => {};
  const starting = signal(false);
  const run = async (appId: string, input: Record<string, unknown>) => {
    if (untracked(starting)) return;
    starting.set(true);
    try {
      const { runId, rejected } = await ctx.instance.runTask(
        appId,
        name,
        input,
      );
      // The run says what is wrong with the input.
      if (rejected) Toast.error(t('web.tasks.detail.inputRejected'));
      else Toast.success(t('web.tasks.detail.queued'));
      // The user may have gone on meanwhile.
      if (!gone && untracked(seen)) props.open({ name: 'run', runId });
    } catch (error) {
      if (mayBeDone(error))
        Toast.show({
          title: t('tasks.runUnsure'),
          description: t('tasks.runUnsureDescription'),
          tone: 'warning',
        });
      else Toast.error(t('web.tasks.detail.runFailed'), refusal(error));
    } finally {
      starting.set(false);
      void of.read.follow();
      started();
    }
  };
  const title = () => task()?.title ?? name;
  return (
    <Frame page={props} of={of} tab="run" title={title()}>
      {(now) => (
        <>
          <Availability ctx={ctx} of={now} />
          <Columns>
            <Column grow basis={420}>
              <Group
                title={title()}
                meta={task()?.method}
                note={task() ? t('web.tasks.detail.formNote') : undefined}
              >
                <GroupCard padded>
                  <If
                    when={task() !== null}
                    else={
                      <EmptyLine>
                        {t('web.tasks.detail.notDeclared', { task: name })}
                      </EmptyLine>
                    }
                  >
                    <TaskInput
                      desk
                      schema={() => task()?.inputSchema ?? null}
                      busy={starting}
                      disabled={() =>
                        now().app.status !== 'deployed' || !supported(now().app)
                      }
                      onRun={(input) => void run(untracked(now).app.id, input)}
                    />
                  </If>
                </GroupCard>
              </Group>
              <RecentRuns
                page={props}
                task={name}
                onStarted={(listener) => {
                  // oxlint-disable-next-line react/immutability -- NSH runs a component once; this is its state.
                  started = listener;
                }}
              />
            </Column>
            <Column basis={320}>
              <If when={task() !== null}>
                <Triggers ctx={ctx} app={() => now().app} task={task} />
              </If>
              <Callout title={t('web.tasks.detail.calloutTitle')}>
                <Words tone="muted">{t('web.tasks.detail.calloutBody')}</Words>
                <TextLink
                  label={t('web.tasks.detail.editWithAgent')}
                  onPress={() => props.askAgent(untracked(now).app.id)}
                />
              </Callout>
            </Column>
          </Columns>
        </>
      )}
    </Frame>
  );
}

/** How a task is started. */
function Triggers(props: {
  ctx: Ctx;
  app: () => AppManage;
  task: () => AppTask | null;
}) {
  const { ctx, app, task } = props;
  const jobs = () => task()?.schedules ?? [];
  const webhook = () => {
    const path = task()?.webhookPath;
    // The platform always checks who starts a task, also where the App's own
    // webhook takes anyone.
    return path ? { path, checked: true } : null;
  };
  const { path, ready } = createWebhookPath(ctx, untracked(app).id, webhook);
  const copy = copierOf(ctx, () => t('web.runs.triggers.copied'));
  const heading = (icon: IconData, title: () => string) => (
    <View class="flex-row items-center gap-2">
      <Icon icon={icon} />
      <Text class="text-body font-heading text-foreground">{title()}</Text>
    </View>
  );
  return (
    <Group
      title={t('web.runs.triggers.title')}
      meta={t('web.runs.triggers.meta', {
        on: 1 + (jobs().length > 0 ? 1 : 0) + (webhook() ? 1 : 0),
      })}
    >
      <GroupCard padded>
        <View class="gap-5">
          <View class="gap-1.5">
            {heading(IconHandClick, () => t('web.runTrigger.manual'))}
            <Words size="xs" tone="muted">
              {t('web.tasks.detail.manualNote')}
            </Words>
          </View>
          <View class="gap-1.5">
            {heading(IconClock, () => t('web.runs.triggers.scheduled'))}
            <If
              when={jobs().length > 0}
              else={
                <Rich
                  size="xs"
                  tone="muted"
                  text={t('web.tasks.detail.cronEmpty')}
                />
              }
            >
              <Table
                label={t('web.runs.triggers.scheduled')}
                rows={jobs()}
                rowKey={(job) => job.name}
                columns={[
                  { key: 'name' },
                  { key: 'schedule' },
                  { key: 'next', grow: 1.2 },
                ]}
                cell={(job, column) =>
                  column === 'name' ? (
                    <Words strong cut>
                      {job().name}
                    </Words>
                  ) : (
                    <Words
                      size="xs"
                      tone="muted"
                      cut
                      mono={column === 'schedule'}
                    >
                      {column === 'schedule'
                        ? job().schedule
                        : job().nextRun
                          ? t('web.runs.triggers.next', {
                              when: relativeTime(job().nextRun!),
                            })
                          : t('web.runs.triggers.notScheduled')}
                    </Words>
                  )
                }
              />
            </If>
          </View>
          <View class="gap-1.5">
            {heading(IconWebhook, () => t('web.runs.triggers.webhook'))}
            <If
              when={webhook()}
              else={
                <Rich
                  size="xs"
                  tone="muted"
                  text={t('web.tasks.detail.webhookOff')}
                />
              }
            >
              <View class="flex-row items-center gap-2">
                <View class="min-w-0 flex-1">
                  <Code text={path()} />
                </View>
                {copy ? (
                  <IconButton
                    size="sm"
                    icon={IconCopy}
                    label={t('web.runs.triggers.copyWithSecret')}
                    disabled={!ready()}
                    onPress={() => copy(ctx.instance.origin + untracked(path))}
                  />
                ) : null}
              </View>
              <Words size="xs" tone="muted">
                {t('web.tasks.detail.webhookNote')}
              </Words>
            </If>
          </View>
        </View>
      </GroupCard>
    </Group>
  );
}

function RunsPage(props: TaskPageProps & { task?: string }) {
  const { ctx } = props;
  const of = createTasksOf(props);
  const task = signal<string | null>(untracked(() => props.task) ?? null);
  const appId = appIdOf(ctx, props.app);
  const runs = createRunPages(ctx, async (page, stop) =>
    ctx.instance.taskRuns(
      await appId(stop),
      { task: untracked(task) ?? undefined, ...page },
      stop,
    ),
  );
  showsTasksAt(
    props,
    () => of.app()?.slug,
    () => {
      const chosen = task();
      return { name: 'runs', ...(chosen === null ? {} : { task: chosen }) };
    },
  );
  const options = () => {
    const known = of.read.value()?.tasks.tasks ?? [];
    const chosen = task();
    return [
      ...known.map(({ name, title }) => ({ value: name, label: title })),
      // One the App has no more keeps its runs.
      ...(chosen !== null && !known.some(({ name }) => name === chosen)
        ? [{ value: chosen, label: chosen }]
        : []),
    ];
  };
  const choose = (chosen: string | null) => {
    if (chosen === untracked(task)) return;
    task.set(chosen);
    runs.restart();
  };
  const failed = () => runs.items().length === 0 && runs.failed() !== null;
  return (
    <Frame page={props} of={of} tab="runs" title={t('web.tasks.runs.title')}>
      {() => (
        <>
          <Toolbar lead={t('web.tasks.runs.lead')}>
            <View style={{ width: 220 }}>
              <Select
                label={t('web.tasks.runs.filterLabel')}
                labelHidden
                placeholder={t('web.tasks.runs.allTasks')}
                options={options()}
                value={task()}
                onChange={choose}
                clearable
              />
            </View>
          </Toolbar>
          <Each of={[task() ?? '']} key={(one) => one}>
            {(one) => {
              const all = untracked(one) === '';
              return (
                <RunGroup
                  title={t('web.tasks.runs.title')}
                  runs={runs.items()}
                  loading={runs.loading()}
                  empty={
                    failed()
                      ? t('web.tasks.runs.loadFailed')
                      : all
                        ? t('web.tasks.runs.emptyAll')
                        : t('web.tasks.runs.emptyTask')
                  }
                  {...(all ? taskColumn() : {})}
                  onOpen={(run) => props.open({ name: 'run', runId: run.id })}
                >
                  <If when={failed()}>
                    <RunsFailed
                      busy={runs.loading()}
                      retry={() => void runs.reload()}
                    />
                  </If>
                  <If when={runs.hasMore()}>
                    <View class="flex-row justify-center pt-1">
                      <Button
                        size="sm"
                        label={t('web.common.showMore')}
                        loading={runs.loadingMore()}
                        onPress={() => void runs.loadMore()}
                      />
                    </View>
                  </If>
                </RunGroup>
              );
            }}
          </Each>
        </>
      )}
    </Frame>
  );
}

/** Why a run or a step failed: the platform's own words in the user's
 * language, the App's as they are. */
function runErrorText(error: string): string {
  const known = platformRunError(error);
  switch (known?.kind) {
    case 'canceled':
      return t('web.runs.platformError.canceled');
    case 'failed':
      return t('web.runs.platformError.runFailed');
    case 'restarted':
      return t('web.runs.platformError.platformRestarted');
    case 'interrupted':
      return t('web.runs.platformError.interrupted');
    case 'timedOut':
      return known.minutes === 1
        ? t('web.runs.platformError.timedOut.one', { count: 1 })
        : t('web.runs.platformError.timedOut.other', { count: known.minutes });
    default:
      return error;
  }
}

const written = (value: JsonValue): string => JSON.stringify(value, null, 2);

/** What a run recorded; a very long one without its middle. */
function Recorded(props: {
  ctx: Ctx;
  label: string;
  text: string;
  danger?: boolean;
  card?: boolean;
  follow?: boolean;
}) {
  return (
    <If
      when={boundedText(props.text).hidden > 0}
      else={
        <Code
          text={props.text}
          danger={props.danger}
          card={props.card}
          tall={420}
        />
      }
    >
      <LogText
        ctx={props.ctx}
        label={props.label}
        text={props.text}
        follow={props.follow}
      />
    </If>
  );
}

/** How long after an answer the run is read again: one that goes on changes
 * without an event, one that ended does not, and one the instance does not
 * have is not asked for again. */
function readRunAfter(run: TaskRunDetail | null, failed: unknown): number {
  if (failed instanceof UiError && failed.code === 'not_found') return Infinity;
  if (!run) return 15_000;
  return isActiveRun(run) ? 1200 : 60_000;
}

function RunPage(props: TaskPageProps & { runId: string }) {
  const { ctx, runId } = props;
  const of = createTasksOf(props);
  const appId = appIdOf(ctx, props.app);
  const read = createRead(
    ctx,
    async (stop) => ctx.instance.taskRun(await appId(stop), runId, stop),
    { every: readRunAfter },
  );
  const slug = () => of.app()?.slug ?? props.app.slug;
  const name = () => of.app()?.name ?? props.app.slug;
  showsTasksAt(
    props,
    () => of.app()?.slug,
    () => ({ name: 'run', runId }),
  );
  claimWindow(() => {
    const status = read.value()?.status;
    return {
      title: t('web.taskRun.title', { app: name() }),
      icon: { kind: 'app', icon: pictureOf(of, props.app.slug) },
      badge: status ? () => <Badge {...runStatusBadge(status)} /> : undefined,
      closeTo: {
        path: tasksPath(slug(), { name: 'runs' }),
        label: t('web.taskRun.closeLabel', { app: name() }),
      },
      maxWidth: 1180,
    };
  });
  const canceling = signal(false);
  const cancel = async () => {
    if (untracked(canceling)) return;
    canceling.set(true);
    try {
      const id = await appId(new AbortController().signal);
      if (await ctx.instance.cancelTaskRun(id, runId))
        Toast.success(t('web.taskRun.toast.canceled'));
      else Toast.show({ title: t('web.taskRun.toast.alreadyFinished') });
      await read.follow();
    } catch (error) {
      Toast.error(t('tasks.cancelFailed'), errorText(error));
    } finally {
      canceling.set(false);
    }
  };
  return (
    <WindowBody label={t('web.taskRun.title', { app: name() })}>
      <View class="min-h-9 flex-row flex-wrap items-center justify-between gap-3">
        <TextLink
          label={t('web.taskRun.backToRuns', { app: name() })}
          onPress={() => props.open({ name: 'runs' })}
        />
        <If when={read.value() && isActiveRun(read.value()!)}>
          <Button
            kind="danger-tint"
            icon={IconPlayerStop}
            label={t('web.common.cancel')}
            loading={canceling()}
            onPress={() => void cancel()}
          />
        </If>
      </View>
      <If
        when={read.value()}
        else={
          <If when={read.failed()} else={<Skeleton lines={5} />}>
            {(error) => (
              <Empty
                tone="danger"
                icon={IconAlertTriangle}
                title={t('tasks.runLoadFailed')}
                text={errorText(error())}
                actions={
                  <Button
                    icon={IconRefresh}
                    label={t('web.common.retry')}
                    onPress={() => void read.refresh()}
                  />
                }
              />
            )}
          </If>
        }
      >
        {(run) => (
          <Columns>
            <Column grow basis={420}>
              <If when={run().error}>
                {(error) => (
                  <Group title={t('web.runs.inspector.error')}>
                    <Recorded
                      ctx={ctx}
                      label={t('web.runs.inspector.error')}
                      text={runErrorText(error())}
                      danger
                      card
                    />
                  </Group>
                )}
              </If>
              <If when={run().output !== null}>
                <Group title={t('web.runs.inspector.output')}>
                  <Recorded
                    ctx={ctx}
                    label={t('web.runs.inspector.output')}
                    text={written(run().output)}
                    card
                  />
                </Group>
              </If>
              <Group
                title={t('web.runs.inspector.steps')}
                meta={`${run().attempts.length}`}
              >
                <GroupCard padded>
                  <If
                    when={run().attempts.length > 0}
                    else={
                      <Words tone="muted">
                        {isActiveRun(run())
                          ? t('web.runs.steps.waiting')
                          : t('web.runs.steps.empty')}
                      </Words>
                    }
                  >
                    <View>
                      <Each of={run().attempts} key={(step) => step.key}>
                        {(step, at) => (
                          <Step
                            ctx={ctx}
                            step={step}
                            last={at() === run().attempts.length - 1}
                          />
                        )}
                      </Each>
                    </View>
                  </If>
                </GroupCard>
              </Group>
            </Column>
            <Column basis={340}>
              <Group title={t('web.runs.inspector.summary')}>
                <GroupCard>
                  <Fact label={t('web.taskRun.row.task')}>
                    <TextLink
                      label={run().task}
                      onPress={() =>
                        props.open({ name: 'task', task: untracked(run).task })
                      }
                    />
                  </Fact>
                  <If when={run().queuePosition}>
                    {(place) => (
                      <Fact
                        label={t('web.taskRun.row.queue')}
                        value={
                          place() === 1
                            ? t('web.taskRun.queue.next')
                            : place() === 2
                              ? t('web.taskRun.queue.ahead.one', { count: 1 })
                              : t('web.taskRun.queue.ahead.other', {
                                  count: place() - 1,
                                })
                        }
                      />
                    )}
                  </If>
                  <If when={run().schedule}>
                    {(schedule) => (
                      <Fact
                        label={t('web.taskRun.row.schedule')}
                        value={schedule()}
                      />
                    )}
                  </If>
                  <Fact label={t('web.runs.inspector.status')}>
                    <RunStatusBadge status={run().status} />
                  </Fact>
                  <Fact
                    label={t('web.runs.inspector.trigger')}
                    value={runTriggerText(run().trigger)}
                  />
                  <If when={run().version !== null}>
                    <Fact
                      label={t('web.runs.inspector.version')}
                      value={`v${run().version}`}
                    />
                  </If>
                  <Fact
                    label={t('web.runs.inspector.started')}
                    value={stampText(run().startedAt ?? run().createdAt, true)}
                  />
                  <Fact
                    label={t('web.runs.inspector.duration')}
                    value={durationText(run().durationMs)}
                  />
                </GroupCard>
              </Group>
              <Group title={t('web.runs.inspector.input')}>
                <Recorded
                  ctx={ctx}
                  label={t('web.runs.inspector.input')}
                  text={written(run().input ?? {})}
                  card
                />
              </Group>
              <If when={run().log}>
                {(log) => (
                  <Group title={t('web.runs.inspector.log')}>
                    <Recorded
                      ctx={ctx}
                      label={t('web.runs.inspector.log')}
                      text={log()}
                      card
                      follow={isActiveRun(run())}
                    />
                  </Group>
                )}
              </If>
            </Column>
          </Columns>
        )}
      </If>
    </WindowBody>
  );
}

function Step(props: { ctx: Ctx; step: () => TaskRunStep; last: boolean }) {
  const { step } = props;
  return (
    <TimelineItem
      tone={step().status === 'failed' ? 'danger' : 'accent'}
      tint={step().status === 'running'}
      icon={step().status === 'running' ? IconLoader : undefined}
      last={props.last}
    >
      <View class="flex-row items-center gap-2">
        <Words strong>{step().name}</Words>
        <If when={step().attempt > 1}>
          <Badge
            label={t('web.runs.steps.attempt', { attempt: step().attempt })}
          />
        </If>
        <Words size="xs" tone="muted">
          {durationText(step().durationMs)}
        </Words>
      </View>
      <If when={step().error}>
        {(error) => (
          <Recorded
            ctx={props.ctx}
            label={t('web.runs.inspector.error')}
            text={runErrorText(error())}
            danger
          />
        )}
      </If>
      <If when={step().output !== null && step().output !== ''}>
        <Recorded
          ctx={props.ctx}
          label={t('web.runs.inspector.output')}
          text={written(step().output)}
        />
      </If>
    </TimelineItem>
  );
}
