/**
 * An App's details in a window on a desk, as the React UI has them: all of
 * them on one page, with its sections listed beside it. `AppDetails` and the
 * pages of its parts (`AppPart`) show them where there is less room.
 */
import { Text, View, effect, signal, untracked } from 'nsh';
import type { JSX, ViewRef } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Avatar,
  Badge,
  Button,
  Icon,
  IconAlertTriangle,
  IconArchive,
  IconBell,
  IconBook,
  IconClock,
  IconDatabase,
  IconDeviceMobile,
  IconDots,
  IconExternalLink,
  IconFolder,
  IconHistory,
  IconKey,
  IconListCheck,
  IconPalette,
  IconPin,
  IconRefresh,
  IconSparkles,
  IconTable,
  IconTrash,
  If,
  Skeleton,
} from '@hatch/ui';
import {
  IconApi,
  IconArchiveOff,
  IconDeviceMobileCog,
  IconFileZip,
  IconGitBranch,
  IconLayoutDashboard,
  IconPinnedOff,
  IconPlugConnected,
  IconServerBolt,
  IconWebhook,
} from './icons';
import type { IconData, IconTileIcon } from '@hatch/ui';
import { TriggerMenu } from '@hatch/ui/surfaces';
import { Button as BaseButton } from 'nsh/base';
import { appPartRequests } from '../../core/app-parts';
import type { AppSummary } from '../../core/apps';
import type { DeskChange } from '../../core/desk';
import { managePlace } from '../../core/links';
import type { ManageSection } from '../../core/links';
import type { AppManage } from '../../core/app-manage';
import type { DetailsTarget } from '../AppDetails';
import { createAppDetails } from '../app-details-state';
import { errorText } from '../context';
import type { Ctx } from '../context';
import { createRead } from '../read';
import type { Screens } from '../screens';
import { statusBadge } from './AllApps';
import {
  Column,
  Columns,
  Empty,
  Group,
  GroupCard,
  PageHeading,
  WindowBody,
  WindowSplit,
} from './kit';
import {
  SchedulesSection,
  TasksSection,
  WebhookSection,
} from './manage/automation';
import {
  BackendSection,
  DatabaseSection,
  KeptTablesSection,
  StorageSection,
} from './manage/backend';
import { DataTablesSection, KeysSection } from './manage/data';
import {
  ActivityGroup,
  VersionsGroup,
  createDeployments,
} from './manage/deployments';
import { ApiGroup, DocsGroup } from './manage/docs';
import {
  CompatibilityNotice,
  HomeScreenGroup,
  OverviewGroup,
  TestAppNotice,
  ThemeGroup,
} from './manage/overview';
import {
  AccessSection,
  AiSection,
  NativeSection,
  NotificationsSection,
} from './manage/reach';
import { runs } from './manage/shared';
import { Words } from './parts';
import { claimWindow } from './windows';
import type { TileColor } from './windows';

type SectionFace = {
  key: ManageSection;
  label: string;
  icon: IconData;
  color: TileColor;
};

/** The sections that are groups of their own, not operations. */
const NO_OPERATIONS: readonly ManageSection[] = [
  'overview',
  'home-screen',
  'theme',
  'api',
  'docs',
  'deployments',
];

export type ManageAppProps = {
  ctx: Ctx;
  Markdown: Screens['AppMarkdown'];
  appId: string;
  slug: string;
  /** What it shows first, and the one thing of it that is meant. */
  section?: ManageSection;
  item?: string;
  onOpen: (app: AppSummary) => void;
  /** Shows the details of another App. */
  onApp: (app: DetailsTarget) => void;
  /** The App was deleted: the page has nothing to show any more. */
  onGone: () => void;
  /** Hears what the instance's events say of the Apps and the pins. */
  onChanged: (listener: (what: DeskChange) => void) => () => void;
  /** Shows its tasks, or one of them. */
  onTasks: (task?: string) => void;
};

export function ManageApp(props: ManageAppProps) {
  const { ctx } = props;
  const details = createAppDetails(props);
  const { app, icon } = details;
  const section = signal<ManageSection | null>(
    untracked(() => props.section) ?? null,
  );
  ctx.showsAt(() =>
    managePlace(props.appId, app()?.slug ?? props.slug, section()),
  );
  const picture = (): IconTileIcon => ({
    name: app()?.name ?? props.slug,
    src: icon() ?? undefined,
    colorKey: app()?.id ?? props.appId,
  });
  claimWindow(() => {
    const badge = app() ? statusBadge(app()!.status) : null;
    return {
      title: app()
        ? t('web.appManage.windowTitle', { name: app()!.name })
        : t('appDetails.title'),
      icon: { kind: 'app', icon: picture() },
      badge: badge ? () => <Badge {...badge} /> : undefined,
      tools: () => <MoreMenu details={details} />,
      closeTo: { path: '/apps', label: t('web.nav.allApps') },
    };
  });
  return (
    <If
      when={app()}
      else={
        <WindowBody label={t('appDetails.title')}>
          <If when={details.failed()} else={<Skeleton lines={5} />}>
            {(error) => (
              <Empty
                icon={IconAlertTriangle}
                tone="danger"
                title={t('appDetails.loadFailed')}
                text={errorText(error())}
                actions={
                  <Button
                    label={t('app.retry')}
                    icon={IconRefresh}
                    onPress={() => void details.refresh()}
                  />
                }
              />
            )}
          </If>
        </WindowBody>
      }
    >
      {(current) => (
        <Managed
          {...props}
          details={details}
          app={current}
          section={section()}
          onSection={(next) => section.set(next)}
        />
      )}
    </If>
  );
}

/** What else can be done with the App, in the window's title bar. */
function MoreMenu(props: { details: ReturnType<typeof createAppDetails> }) {
  const { app, busy, pinned, pins, pin, archive, remove, save } = props.details;
  const now = (act: (current: AppManage) => unknown) => () => {
    const current = untracked(app);
    if (current) void act(current);
  };
  const archived = () => app()?.status === 'archived';
  const waits = () => app() === null || busy() !== null;
  const noSource = () => save === null || !app()?.hasSource;
  return (
    <TriggerMenu
      end
      header={
        <Text class="px-2.5 pb-1 pt-1.5 text-caption font-label text-muted-foreground">
          {t('web.appManage.download')}
        </Text>
      }
      trigger={
        <BaseButton
          class="size-7.5 items-center justify-center rounded-(--radius-sm) bg-muted hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-ring"
          accessibilityLabel={t('web.appManage.moreActions')}
        >
          <Icon icon={IconDots} />
        </BaseButton>
      }
      items={[
        {
          label: t('web.appManage.downloadSource'),
          icon: IconFileZip,
          disabled: noSource(),
          onSelect: now((current) => save?.(current, 'source')),
        },
        {
          label: t('web.appManage.downloadRepo'),
          icon: IconGitBranch,
          disabled: noSource(),
          onSelect: now((current) => save?.(current, 'repo')),
        },
        'separator',
        {
          label: pinned()
            ? t('web.library.removeFromDock')
            : t('web.library.pinToDock'),
          icon: pinned() ? IconPinnedOff : IconPin,
          // Which of the two is not known before the pins are read.
          disabled: waits() || pins.value() === null,
          onSelect: now(pin),
        },
        'separator',
        {
          label: archived()
            ? t('web.appManage.unarchive')
            : t('web.appManage.archive'),
          icon: archived() ? IconArchiveOff : IconArchive,
          disabled: waits(),
          onSelect: now(archive),
        },
        'separator',
        {
          label: t('web.appManage.deleteApp'),
          icon: IconTrash,
          destructive: true,
          disabled: waits(),
          onSelect: now(remove),
        },
      ]}
    />
  );
}

function Managed(
  props: Omit<ManageAppProps, 'section'> & {
    details: ReturnType<typeof createAppDetails>;
    app: () => AppManage;
    section: ManageSection | null;
    onSection: (section: ManageSection) => void;
  },
) {
  const { ctx, app, details } = props;
  const { managed, icon, agent } = details;
  const { id } = untracked(app);
  const common = { ctx, app, managed };
  // An App that lost its page keeps the section while its address is on, so
  // that it can be turned off here.
  const shortcut = createRead(ctx, (stop) =>
    managed.requests.shortcut(id, stop),
  );
  managed.also(() => void shortcut.follow());
  const grants = createRead(
    ctx,
    appPartRequests(ctx.instance, id).capabilities,
  );
  managed.also(() => void grants.follow());
  const deployments = createDeployments(common);

  const has = {
    homeScreen: () => app().hasPage || shortcut.value()?.on === true,
    theme: () => app().hasPage && details.themed(app()),
    database: () => app().database.on || app().database.name !== null,
    dataTables: () => app().dataTables.on || app().dataTables.name !== null,
    // While its read failed too: the section says so.
    native: () => {
      const all = grants.value();
      return all === null
        ? app().parts.native && grants.failed() !== null
        : all.length > 0;
    },
    docs: () => app().status !== 'archived' && (app().parts.docs ?? 0) > 0,
  };
  const sections = (): SectionFace[] => {
    const { backend, parts, storage, hasTasks } = app();
    const one = (
      key: ManageSection,
      label: string,
      face: IconData,
      color: TileColor,
    ): SectionFace => ({ key, label, icon: face, color });
    return [
      one(
        'overview',
        t('web.appManage.section.overview'),
        IconLayoutDashboard,
        'primary',
      ),
      has.homeScreen() &&
        one(
          'home-screen',
          t('web.appManage.section.homeScreen'),
          IconDeviceMobile,
          'green',
        ),
      has.theme() &&
        one('theme', t('web.appManage.section.theme'), IconPalette, 'violet'),
      backend &&
        one(
          'backend',
          t('web.appManage.section.backend'),
          IconServerBolt,
          'dark',
        ),
      has.database() &&
        one(
          'database',
          t('web.appManage.section.database'),
          IconDatabase,
          'blue',
        ),
      storage &&
        one('storage', t('web.appManage.section.storage'), IconFolder, 'gray'),
      has.dataTables() &&
        one(
          'data-tables',
          t('web.appManage.section.dataTables'),
          IconTable,
          'teal',
        ),
      parts.jobs &&
        one(
          'schedules',
          t('web.appManage.section.schedules'),
          IconClock,
          'amber',
        ),
      hasTasks &&
        one(
          'tasks',
          t('web.appManage.section.tasks'),
          IconListCheck,
          'primary',
        ),
      parts.webhook &&
        one(
          'webhook',
          t('web.appManage.section.webhook'),
          IconWebhook,
          'violet',
        ),
      parts.keys !== null &&
        one('kv', t('web.appManage.section.kv'), IconKey, 'indigo'),
      parts.notifications &&
        one(
          'notifications',
          t('web.appManage.section.notifications'),
          IconBell,
          'pink',
        ),
      parts.aiRoles &&
        one('ai', t('web.appManage.section.ai'), IconSparkles, 'grape'),
      has.native() &&
        one(
          'native-capabilities',
          t('web.appManage.section.native'),
          IconDeviceMobileCog,
          'orange',
        ),
      parts.access &&
        one(
          'app-access',
          t('web.appManage.section.appAccess'),
          IconPlugConnected,
          'lime',
        ),
      backend && one('api', t('web.appManage.section.api'), IconApi, 'blue'),
      has.docs() &&
        one('docs', t('web.appManage.section.docs'), IconBook, 'cyan'),
      one(
        'deployments',
        t('web.appManage.section.deployments'),
        IconHistory,
        'dark',
      ),
    ].filter((face): face is SectionFace => Boolean(face));
  };

  /** Where each section is, to scroll to. */
  const anchors = new Map<ManageSection, ViewRef>();
  const anchor = (key: ManageSection, content: () => JSX.Element) => (
    <View
      class="min-w-0 self-stretch"
      ref={(view: ViewRef) => {
        anchors.set(key, view);
      }}
    >
      {untracked(content)}
    </View>
  );
  const show = (key: ManageSection, animated = true) =>
    anchors.get(key)?.reveal({ vertical: 'start', animated });
  // One a link names may come with a later read, and those over it too.
  effect(() => {
    const many = sections().length;
    const wanted = untracked(() => props.section);
    if (!wanted || many === 0) return;
    setTimeout(() => show(wanted));
  });
  const card = (key: ManageSection, content: () => JSX.Element) =>
    anchor(key, () => <GroupCard padded>{untracked(content)}</GroupCard>);

  const noOperations = () =>
    !sections().some(({ key }) => !NO_OPERATIONS.includes(key));
  const runnable = () => app().status === 'deployed' && runs(app());

  return (
    <WindowSplit
      label={t('web.appManage.sections')}
      searchLabel={t('web.appManage.searchSections')}
      identity={{
        tile: (
          <Avatar
            name={app().name}
            src={icon() ?? undefined}
            colorKey={app().id}
            shape="tile"
            size="lg"
            decorative
          />
        ),
        name: app().name,
        meta: `/${app().slug}`,
      }}
      groups={[
        {
          items: sections().map((face) => ({
            ...face,
            current: face.key === (props.section ?? 'overview'),
            open: () => {
              props.onSection(face.key);
              show(face.key);
            },
          })),
        },
      ]}
      footer={
        <>
          <If when={app().hasPage}>
            <Button
              fullWidth
              icon={IconExternalLink}
              label={t('web.appManage.openApp')}
              disabled={!runnable()}
              onPress={() => props.onOpen(untracked(app))}
            />
          </If>
          <If when={app().hasTasks}>
            <Button
              fullWidth
              icon={IconListCheck}
              label={t('web.appManage.runTasks')}
              onPress={() => props.onTasks()}
            />
          </If>
          <Button
            fullWidth
            icon={IconSparkles}
            label={t('web.appManage.editWithAgent')}
            onPress={agent}
          />
        </>
      }
    >
      <WindowBody label={t('web.appManage.windowTitle', { name: app().name })}>
        <TestAppNotice {...common} />
        <CompatibilityNotice {...common} />
        <If when={app().description}>
          {(text) => <PageHeading description={text()} />}
        </If>
        <Columns>
          <Column grow basis={440}>
            {anchor('overview', () => (
              <OverviewGroup {...common} icon={icon} onAgent={agent} />
            ))}
            <If when={has.homeScreen()}>
              {anchor('home-screen', () => (
                <HomeScreenGroup {...common} read={shortcut} />
              ))}
            </If>
            <If when={has.theme()}>
              {anchor('theme', () => (
                <ThemeGroup {...common} />
              ))}
            </If>
            <Group title={t('web.ops.title')}>
              <If when={noOperations()}>
                <GroupCard padded>
                  <Words tone="muted">{t('web.ops.empty')}</Words>
                </GroupCard>
              </If>
              <If when={app().backend}>
                {(backend) =>
                  card('backend', () => (
                    <BackendSection {...common} backend={backend} />
                  ))
                }
              </If>
              <If when={has.database()}>
                {card('database', () => (
                  <DatabaseSection {...common} />
                ))}
              </If>
              <If when={app().storage}>
                {card('storage', () => (
                  <StorageSection />
                ))}
              </If>
              <If when={has.dataTables()}>
                {card('data-tables', () => (
                  <If
                    when={app().dataTables.on}
                    else={<KeptTablesSection {...common} />}
                  >
                    <DataTablesSection {...common} />
                  </If>
                ))}
              </If>
              <If when={app().parts.jobs}>
                {(jobs) =>
                  card('schedules', () => (
                    <SchedulesSection {...common} jobs={jobs} />
                  ))
                }
              </If>
              <If when={app().hasTasks}>
                {card('tasks', () => (
                  <TasksSection
                    {...common}
                    onTasks={() => props.onTasks()}
                    onTask={(task) => props.onTasks(task)}
                  />
                ))}
              </If>
              <If when={app().parts.webhook}>
                {(webhook) =>
                  card('webhook', () => (
                    <WebhookSection {...common} webhook={webhook} />
                  ))
                }
              </If>
              <If when={app().parts.keys !== null}>
                {card('kv', () => (
                  <KeysSection {...common} />
                ))}
              </If>
              <If when={app().parts.notifications}>
                {(notifications) =>
                  card('notifications', () => (
                    <NotificationsSection
                      {...common}
                      notifications={notifications}
                    />
                  ))
                }
              </If>
              <If when={app().parts.aiRoles}>
                {card('ai', () => (
                  <AiSection {...common} />
                ))}
              </If>
              <If when={has.native()}>
                {card('native-capabilities', () => (
                  <NativeSection {...common} capabilities={grants} />
                ))}
              </If>
              <If when={app().parts.access}>
                {(access) =>
                  card('app-access', () => (
                    <AccessSection
                      {...common}
                      access={access}
                      onApp={props.onApp}
                    />
                  ))
                }
              </If>
            </Group>
            <If when={app().backend !== null}>
              {anchor('api', () => (
                <ApiGroup {...common} Markdown={props.Markdown} />
              ))}
            </If>
            <If when={has.docs()}>
              {anchor('docs', () => (
                <DocsGroup
                  {...common}
                  Markdown={props.Markdown}
                  item={props.item}
                />
              ))}
            </If>
          </Column>
          <Column basis={360}>
            {anchor('deployment-activity', () => (
              <ActivityGroup {...common} read={deployments} />
            ))}
            {anchor('deployments', () => (
              <VersionsGroup
                {...common}
                follow={deployments.follow}
                item={props.item}
              />
            ))}
          </Column>
        </Columns>
      </WindowBody>
    </WindowSplit>
  );
}
