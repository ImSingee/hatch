/** What the pages of the settings about the platform itself show on a desk:
 * its users, the backends, the Builders and the Agent Runners. */
import { Text, View, signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Avatar,
  Badge,
  Button,
  Icon,
  IconButton,
  IconHammer,
  IconListCheck,
  IconRefresh,
  IconSettings,
  IconTrash,
  If,
  Switch,
  Tooltip,
} from '@hatch/ui';
import { IconPlugOff, IconServerBolt } from './icons';
import type { BadgeProps, IconData } from '@hatch/ui';
import { managePath } from '../../core/links';
import type { People, Person } from '../../core/people';
import { canCancel } from '../../core/status';
import type {
  ActiveRun,
  AppBackend,
  BuilderOverview,
  QueuedDeployment,
  RunnerStatus,
} from '../../core/status';
import type { createBackendActions } from '../backend-parts';
import { agoText, dateText } from '../context';
import type { Ctx } from '../context';
import { Empty, Group, GroupCard, SmallButton, UserTile } from './kit';
import { BackendControls, BackendStatus, exitText } from './manage/backend';
import { stateBadge } from './manage/deployments';
import { Table, TextLink, When, Words } from './parts';
import { durationText } from './run-status';
import { CardHeading } from './settings';

/** An App in a table: a link to its page, and its address. */
function AppCell(props: { ctx: Ctx; id: string; name: string; slug: string }) {
  return (
    <View class="min-w-0 flex-row items-center gap-3 self-stretch">
      <Avatar
        name={props.name}
        colorKey={props.id}
        shape="tile"
        size="sm"
        decorative
      />
      <View class="min-w-0 flex-1">
        <TextLink
          label={props.name}
          onPress={() => props.ctx.openHere(managePath(props.slug))}
        />
        <Words size="xs" tone="muted" cut>
          {props.slug}
        </Words>
      </View>
    </View>
  );
}

export function UsersCard(props: {
  people: () => People;
  picture: (person: Person) => string | null;
  open: boolean;
  busy: (id: string) => boolean;
  onOpen: (open: boolean) => void;
  onRemove: (person: Person) => void;
}) {
  const own = (person: Person) => person.id === props.people().ownId;
  return (
    <GroupCard padded>
      <View class="flex-row items-center gap-4 py-2">
        <View class="min-w-0 flex-1">
          <CardHeading
            title={t('web.settings.users.allowSignup')}
            description={t('web.settings.users.allowSignupDescription')}
          />
        </View>
        <Switch
          label={t('web.settings.users.allowSignup')}
          labelHidden
          checked={props.open}
          disabled={props.busy('')}
          onChange={props.onOpen}
        />
      </View>
      <View class="border-t border-hairline" />
      <Table<Person>
        bare
        headed
        label={t('web.settings.users.label')}
        columns={[
          { key: 'user', title: t('web.settings.users.columnUser'), grow: 1.5 },
          { key: 'joined', title: t('web.settings.users.columnJoined') },
          { key: 'actions', width: 40, end: true },
        ]}
        rows={props.people().people}
        rowKey={(person) => person.id}
        cell={(person, column) => {
          switch (column) {
            case 'user':
              return (
                <View class="min-w-0 flex-row items-center gap-3 self-stretch py-1.5">
                  <UserTile
                    name={person().name || person().email}
                    id={person().id}
                    src={props.picture(person())}
                    size={36}
                  />
                  <View class="min-w-0 flex-1">
                    <View class="min-w-0 flex-row items-center gap-1.5">
                      <Words strong cut>
                        {person().name || person().email}
                      </Words>
                      <If when={own(person())}>
                        <Badge
                          tone="accent"
                          label={t('web.settings.users.you')}
                        />
                      </If>
                      <If when={person().verified}>
                        <Badge
                          tone="success"
                          label={t('web.settings.users.verified')}
                        />
                      </If>
                    </View>
                    <Words size="xs" tone="muted" cut>
                      {person().email}
                    </Words>
                  </View>
                </View>
              );
            case 'joined':
              return (
                <Words tone="muted">
                  {person().joinedAt ? dateText(person().joinedAt ?? '') : '—'}
                </Words>
              );
            default:
              return (
                <IconButton
                  size="sm"
                  icon={IconTrash}
                  label={
                    own(person())
                      ? t('web.settings.users.cannotDeleteSelf')
                      : t('web.settings.users.deleteName', {
                          email: person().email,
                        })
                  }
                  disabled={own(person()) || props.busy(person().id)}
                  onPress={() => props.onRemove(untracked(person))}
                />
              );
          }
        }}
      />
    </GroupCard>
  );
}

export function BackendsCard(props: {
  ctx: Ctx;
  backends: () => readonly AppBackend[];
  actions: ReturnType<typeof createBackendActions>;
}) {
  const { ctx } = props;
  return (
    <GroupCard padded>
      <If
        when={props.backends().length > 0}
        else={
          <Empty
            tone="accent"
            icon={IconServerBolt}
            title={t('web.backends.empty.title')}
            text={t('web.backends.empty.body')}
            actions={
              <Button
                label={t('web.backends.empty.backToApps')}
                onPress={() => ctx.openHere('/apps')}
              />
            }
          />
        }
      >
        <Table<AppBackend>
          bare
          headed
          minWidth={1000}
          label={t('web.settings.backends.label')}
          columns={[
            { key: 'app', title: t('web.backends.column.app'), grow: 1.6 },
            { key: 'status', title: t('web.common.status') },
            { key: 'mode', title: t('web.backends.column.mode') },
            {
              key: 'process',
              title: t('web.backends.column.pidPort'),
              grow: 1.3,
            },
            { key: 'started', title: t('web.backends.column.started') },
            { key: 'stopped', title: t('web.backends.column.lastStopped') },
            { key: 'exit', title: t('web.backends.column.lastExit') },
            { key: 'actions', width: 150, end: true },
          ]}
          rows={props.backends()}
          rowKey={(backend) => backend.id}
          cell={(backend, column) => {
            switch (column) {
              case 'app':
                return (
                  <View class="self-stretch py-1.5">
                    <AppCell
                      ctx={ctx}
                      id={backend().id}
                      name={backend().name}
                      slug={backend().slug}
                    />
                  </View>
                );
              case 'status':
                return <BackendStatus backend={backend} />;
              case 'mode':
                return (
                  <Badge
                    tone={
                      backend().mode === 'long-running' ? 'accent' : 'neutral'
                    }
                    label={
                      backend().mode === 'long-running'
                        ? t('web.backends.mode.longRunning')
                        : t('web.backends.mode.serverless')
                    }
                  />
                );
              case 'process':
                return (
                  <If
                    when={
                      backend().state === 'running' && backend().pid !== null
                    }
                    else={<Words tone="muted">—</Words>}
                  >
                    <Words size="sm" mono>
                      {`${backend().pid} · :${backend().port}`}
                    </Words>
                  </If>
                );
              case 'started':
                return <When size="md" at={backend().startedAt} />;
              case 'stopped':
                return <When size="md" at={backend().stoppedAt} />;
              case 'exit':
                return (
                  <Words size="sm" mono tone="muted">
                    {exitText(backend())}
                  </Words>
                );
              default:
                return (
                  <View class="flex-row items-center gap-1">
                    <BackendControls
                      backend={backend}
                      actions={props.actions}
                      named
                    />
                    <IconButton
                      size="sm"
                      icon={IconSettings}
                      label={t('web.backends.manageNamed', {
                        name: backend().name,
                      })}
                      onPress={() =>
                        ctx.openHere(managePath(untracked(backend).slug))
                      }
                    />
                  </View>
                );
            }
          }}
        />
      </If>
    </GroupCard>
  );
}

/** What a card says in place of its rows, after an icon. */
function Said(props: {
  icon: IconData;
  title?: string;
  text: string;
  dashed?: boolean;
}) {
  return (
    <GroupCard padded dashed={props.dashed}>
      <View
        class={`flex-row gap-3 ${props.title ? 'items-start' : 'items-center'}`}
      >
        <View class="size-8 shrink-0 items-center justify-center rounded-full bg-muted">
          <Icon icon={props.icon} size="lg" tone="muted" />
        </View>
        <View class="min-w-0 flex-1 gap-1">
          {props.title ? <Words strong>{props.title}</Words> : null}
          <Words tone="muted">{props.text}</Words>
        </View>
      </View>
    </GroupCard>
  );
}

export function BuilderGroups(props: {
  ctx: Ctx;
  overview: () => BuilderOverview;
  canceling: (id: string) => boolean;
  onCancel: (entry: QueuedDeployment) => void;
}) {
  const { overview } = props;
  const online = () =>
    overview().builders.filter((builder) => builder.online).length;
  const queued = () => overview().queue.length;
  return (
    <>
      <Group
        title={t('web.settings.builder.builders.title')}
        meta={
          !overview().configured
            ? undefined
            : online() === 1
              ? t('web.settings.builder.builders.online.one', { count: 1 })
              : t('web.settings.builder.builders.online.other', {
                  count: online(),
                })
        }
      >
        <If
          when={overview().configured}
          else={
            <Said
              dashed
              icon={IconHammer}
              title={t('web.settings.builder.notConfigured.title')}
              text={t('web.settings.builder.notConfigured.body')}
            />
          }
        >
          <If when={online() === 0}>
            <Words tone="warning">{t('web.settings.builder.offline')}</Words>
          </If>
          <If when={overview().builders.length > 0}>
            <GroupCard>
              <Table
                bare
                headed
                label={t('web.settings.builder.builders.title')}
                columns={[
                  {
                    key: 'id',
                    title: t('web.settings.builder.builders.column.id'),
                    grow: 1.5,
                  },
                  { key: 'status', title: t('web.common.status') },
                  {
                    key: 'running',
                    title: t('web.settings.builder.builders.column.running'),
                  },
                  {
                    key: 'seen',
                    title: t('web.settings.builder.builders.column.lastSeen'),
                  },
                ]}
                rows={overview().builders}
                rowKey={(builder) => builder.id}
                cell={(builder, column) => {
                  switch (column) {
                    case 'id':
                      return <Words mono>{builder().id}</Words>;
                    case 'status':
                      return (
                        <Badge
                          tone={builder().online ? 'success' : 'neutral'}
                          label={
                            builder().online
                              ? t('web.settings.builder.builders.statusOnline')
                              : t('web.settings.builder.builders.statusOffline')
                          }
                        />
                      );
                    case 'running':
                      return (
                        <Words>
                          {t('web.settings.builder.builders.slots', {
                            running: builder().running,
                            concurrency: builder().concurrency,
                          })}
                        </Words>
                      );
                    default:
                      return (
                        <Words tone="muted">
                          {agoText(builder().lastSeenAt)}
                        </Words>
                      );
                  }
                }}
              />
            </GroupCard>
          </If>
        </If>
      </Group>
      <Group
        title={t('web.settings.builder.queue.title')}
        meta={
          queued() === 1
            ? t('web.settings.builder.queue.count.one', { count: 1 })
            : t('web.settings.builder.queue.count.other', { count: queued() })
        }
        note={
          !overview().more
            ? t('web.settings.builder.queue.note')
            : queued() === 1
              ? t('web.settings.builder.queue.truncated.one', { count: 1 })
              : t('web.settings.builder.queue.truncated.other', {
                  count: queued(),
                })
        }
      >
        <If
          when={queued() > 0}
          else={
            <Said
              icon={IconListCheck}
              text={t('web.settings.builder.queue.empty')}
            />
          }
        >
          <GroupCard>
            <Table<QueuedDeployment>
              bare
              headed
              minWidth={900}
              label={t('web.settings.builder.queue.title')}
              columns={[
                {
                  key: 'position',
                  title: t('web.settings.builder.queue.column.position'),
                  width: 56,
                },
                {
                  key: 'app',
                  title: t('web.settings.builder.queue.column.app'),
                  grow: 1.3,
                },
                { key: 'status', title: t('web.common.status') },
                {
                  key: 'deployment',
                  title: t('web.settings.builder.queue.column.deployment'),
                  grow: 1.5,
                },
                {
                  key: 'requested',
                  title: t('web.settings.builder.queue.column.requested'),
                },
                { key: 'actions', width: 90, end: true },
              ]}
              rows={overview().queue}
              rowKey={(entry) => entry.id}
              cell={(entry, column) => {
                switch (column) {
                  case 'position':
                    return (
                      <Words
                        mono
                        tone={entry().position === null ? 'muted' : 'default'}
                      >
                        {entry().position === null
                          ? '—'
                          : `#${entry().position}`}
                      </Words>
                    );
                  case 'app':
                    return (
                      <AppCell
                        ctx={props.ctx}
                        id={entry().appId}
                        name={entry().appName}
                        slug={entry().appSlug}
                      />
                    );
                  case 'status':
                    return (
                      <View class="items-start gap-0.5">
                        <Badge {...stateBadge(entry().status)} />
                        <Words size="xs" tone="muted">
                          {entry().builderId
                            ? t('web.settings.builder.queue.onBuilder', {
                                id: entry().builderId ?? '',
                              })
                            : entry().build === 'builder'
                              ? t('web.deployments.request.build.builder')
                              : t('web.deployments.request.build.local')}
                        </Words>
                      </View>
                    );
                  case 'deployment':
                    return (
                      <View class="min-w-0 self-stretch">
                        <Words cut>{entry().message}</Words>
                        <Words size="xs" tone="muted" mono>
                          {entry().commit.slice(0, 7)}
                        </Words>
                      </View>
                    );
                  case 'requested':
                    return (
                      <Words tone="muted">{agoText(entry().createdAt)}</Words>
                    );
                  default:
                    return (
                      <If when={canCancel(entry().status)}>
                        <SmallButton
                          label={t('web.deployments.request.cancel')}
                          name={t('web.settings.builder.queue.cancelNamed', {
                            name: entry().appName,
                          })}
                          disabled={props.canceling(entry().id)}
                          onPress={() => props.onCancel(untracked(entry))}
                        />
                      </If>
                    );
                }
              }}
            />
          </GroupCard>
        </If>
      </Group>
    </>
  );
}

const runnerBadge = (state: RunnerStatus['state']): BadgeProps => {
  switch (state) {
    case 'connected':
      return { label: t('web.agentRunner.state.connected'), tone: 'success' };
    case 'offline':
      return { label: t('web.agentRunner.state.offline') };
    case 'attention':
      return { label: t('web.agentRunner.state.attention'), tone: 'warning' };
  }
};

const leaseBadge = (lease: ActiveRun['lease']) => {
  switch (lease) {
    case 'live':
      return {
        label: t('web.agentRunner.lease.live'),
        tone: 'success',
      } as const;
    case 'expired':
      return {
        label: t('web.agentRunner.lease.expired'),
        tone: 'danger',
        hint: t('web.agentRunner.lease.expiredHint'),
      } as const;
    case 'missing':
      return {
        label: t('web.agentRunner.lease.missing'),
        tone: 'warning',
        hint: t('web.agentRunner.lease.missingHint'),
      } as const;
  }
};

function Hinted(props: { hint?: string; children: JSX.Element }) {
  return (
    <If when={props.hint} else={props.children}>
      {(hint) => <Tooltip label={hint()}>{props.children}</Tooltip>}
    </If>
  );
}

export function RunnerCard(props: {
  status: () => RunnerStatus;
  /** The last read failed: this is what was before. */
  stale: boolean;
  refresh: () => Promise<void>;
  openChat: (id: string) => void;
}) {
  const { status } = props;
  const refreshing = signal(false);
  const stats = () => [
    [t('web.agentRunner.stats.connectedRunners'), status().runners.length],
    [t('web.agentRunner.stats.activeRuns'), status().runs.length],
    [t('web.agentRunner.stats.blockedRuns'), status().blockedRuns],
    [t('web.agentRunner.stats.staleLeases'), status().staleLeases],
  ];
  return (
    <GroupCard padded>
      <View class="flex-row items-center justify-between gap-3">
        <View class="min-w-0 flex-row items-center gap-3">
          <Badge {...runnerBadge(status().state)} />
          <If
            when={props.stale}
            else={
              <Words size="xs" tone="muted">
                {t('web.agentRunner.updated', {
                  when: agoText(status().readAt),
                })}
              </Words>
            }
          >
            <Words size="xs" tone="danger">
              {t('web.agentRunner.refreshFailed')}
            </Words>
          </If>
        </View>
        <Button
          size="sm"
          icon={IconRefresh}
          label={t('web.common.refresh')}
          loading={refreshing()}
          onPress={() => {
            refreshing.set(true);
            void props.refresh().finally(() => refreshing.set(false));
          }}
        />
      </View>
      <View class="flex-row gap-5 py-2">
        {/* oxlint-disable-next-line react/jsx-key -- NSH has no key for a list that stays as it is. */}
        {[0, 1, 2, 3].map((index) => (
          <View class="min-w-0 flex-1">
            <Words size="xs" tone="muted">
              {String(stats()[index][0])}
            </Words>
            <Text class="text-title font-heading text-foreground">
              {String(stats()[index][1])}
            </Text>
          </View>
        ))}
      </View>
      <View class="gap-2.5">
        <View class="flex-row flex-wrap items-baseline justify-between gap-3">
          <Words strong>{t('web.agentRunner.runners.title')}</Words>
          <Words size="xs" tone="muted">
            {t('web.agentRunner.runners.timing', {
              heartbeat: durationText(status().heartbeatMs),
              ttl: durationText(status().leaseMs),
            })}
          </Words>
        </View>
        <If
          when={status().runners.length > 0}
          else={
            <View class="flex-row items-center gap-3.5 rounded-(--radius-lg) bg-muted px-4 py-3.5">
              <Icon icon={IconPlugOff} size="lg" />
              <View class="min-w-0 flex-1">
                <Words>{t('web.agentRunner.runners.empty')}</Words>
              </View>
            </View>
          }
        >
          <Table
            bare
            headed
            minWidth={640}
            label={t('web.agentRunner.runners.title')}
            columns={[
              {
                key: 'id',
                title: t('web.agentRunner.runners.id'),
                grow: 1.5,
              },
              {
                key: 'protocol',
                title: t('web.agentRunner.runners.protocol'),
                grow: 0.6,
              },
              { key: 'runs', title: t('web.agentRunner.stats.activeRuns') },
              {
                key: 'since',
                title: t('web.agentRunner.runners.connectedSince'),
              },
              { key: 'seen', title: t('web.agentRunner.runners.lastSeen') },
            ]}
            rows={status().runners}
            rowKey={(runner) => runner.id}
            cell={(runner, column) => {
              switch (column) {
                case 'id':
                  return <Words mono>{runner().id}</Words>;
                case 'protocol':
                  return <Words tone="muted">{`v${runner().protocol}`}</Words>;
                case 'runs':
                  return <Words>{String(runner().activeRuns)}</Words>;
                case 'since':
                  return <When size="md" at={runner().connectedAt} />;
                default:
                  return <When size="md" at={runner().lastSeenAt} />;
              }
            }}
          />
        </If>
      </View>
      <View class="gap-2.5 pt-2">
        <Words strong>{t('web.agentRunner.stats.activeRuns')}</Words>
        <If
          when={status().runs.length > 0}
          else={<Words tone="muted">{t('web.agentRunner.runs.empty')}</Words>}
        >
          <Table<ActiveRun>
            bare
            headed
            minWidth={720}
            label={t('web.agentRunner.stats.activeRuns')}
            columns={[
              {
                key: 'chat',
                title: t('web.agentRunner.runs.chat'),
                grow: 1.6,
              },
              { key: 'status', title: t('web.common.status') },
              {
                key: 'runner',
                title: t('web.agentRunner.runs.runner'),
                grow: 1.4,
              },
              { key: 'lease', title: t('web.agentRunner.runs.lease') },
              { key: 'started', title: t('web.agentRunner.runs.started') },
            ]}
            rows={status().runs}
            rowKey={(run) => run.id}
            cell={(run, column) => {
              switch (column) {
                case 'chat':
                  return (
                    <TextLink
                      label={run().chatTitle || t('runner.untitledChat')}
                      onPress={() => props.openChat(untracked(run).chatId)}
                    />
                  );
                case 'status':
                  return (
                    <Badge
                      tone={run().status === 'blocked' ? 'warning' : 'success'}
                      label={
                        run().status === 'blocked'
                          ? t('web.agentRunner.runStatus.blocked')
                          : t('web.agentRunner.runStatus.running')
                      }
                    />
                  );
                case 'runner':
                  return (
                    <If
                      when={run().runnerId}
                      else={
                        <Words tone="muted">
                          {t('web.agentRunner.runs.dispatching')}
                        </Words>
                      }
                    >
                      {(id) => (
                        <View class="min-w-0 flex-row items-center gap-1.5">
                          <Words mono cut>
                            {id()}
                          </Words>
                          <If when={!run().runnerConnected}>
                            <Tooltip
                              label={t(
                                'web.agentRunner.runs.runnerOfflineHint',
                              )}
                            >
                              <Badge
                                label={t('web.agentRunner.runs.runnerOffline')}
                              />
                            </Tooltip>
                          </If>
                        </View>
                      )}
                    </If>
                  );
                case 'lease': {
                  const lease = () => leaseBadge(run().lease);
                  return (
                    <Hinted
                      hint={
                        'hint' in lease()
                          ? (lease() as { hint: string }).hint
                          : undefined
                      }
                    >
                      <Badge tone={lease().tone} label={lease().label} />
                    </Hinted>
                  );
                }
                default:
                  return <When size="md" at={run().startedAt} />;
              }
            }}
          />
        </If>
      </View>
    </GroupCard>
  );
}
