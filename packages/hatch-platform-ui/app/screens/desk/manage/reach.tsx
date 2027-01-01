/** What an App has to do with others, as sections of its page: the
 * notifications it sends, the models it uses, the devices it runs on and the
 * Apps it works with. */
import { View, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Badge,
  Each,
  IconBell,
  IconSparkles,
  If,
  Select,
  Toast,
} from '@hatch/ui';
import { IconDeviceMobileCog, IconPlugConnected } from '../icons';
import type { Tone } from '@hatch/ui';
import { ACCESS_KINDS, appPartRequests } from '../../../core/app-parts';
import type {
  AccessKind,
  AiAmount,
  AiRole,
  AppAi,
  AppLink,
  AppParts,
  Capability,
  Limits,
} from '../../../core/app-parts';
import type { DetailsTarget } from '../../AppDetails';
import { aiOptions } from '../../app-ai';
import { errorText, isCancelled, relativeTime } from '../../context';
import { MoreButton, createPages } from '../../pages';
import { numberText } from '../../provider-parts';
import { createRead } from '../../read';
import type { Read } from '../../read';
import { SmallButton } from '../kit';
import { PartHeading, Rich, Table, TextLink, When, Words } from '../parts';
import { Failure } from './data';
import type { SectionProps } from './shared';

export function NotificationsSection(
  props: SectionProps & {
    notifications: () => NonNullable<AppParts['notifications']>;
  },
) {
  const { notifications } = props;
  const many = () => notifications().kinds.length;
  const meta = () =>
    notifications().accepts
      ? many() === 1
        ? t('web.ops.notifications.kindsAccepting.one', { count: 1 })
        : t('web.ops.notifications.kindsAccepting.other', { count: many() })
      : many() === 1
        ? t('web.ops.notifications.kinds.one', { count: 1 })
        : t('web.ops.notifications.kinds.other', { count: many() });
  return (
    <>
      <PartHeading
        icon={IconBell}
        title={t('web.ops.notifications.title')}
        meta={
          <Words size="xs" tone="muted">
            {meta()}
          </Words>
        }
      />
      <If when={many() > 0}>
        <View class="flex-row flex-wrap gap-1.5">
          <Each of={notifications().kinds} key={({ kind }) => kind}>
            {(one) => <Badge label={`${one().name} · ${one().kind}`} />}
          </Each>
        </View>
      </If>
      <Rich
        size="xs"
        tone="muted"
        text={
          notifications().accepts
            ? t('web.ops.notifications.routeDestination')
            : t('web.ops.notifications.route')
        }
        links={{ link: () => props.ctx.openHere('/settings/notifications') }}
      />
    </>
  );
}

const amountText = ({ images, inputTokens, outputTokens }: AiAmount) =>
  images > 0
    ? images === 1
      ? t('web.ops.ai.images.one', { count: 1 })
      : t('web.ops.ai.images.other', { count: images })
    : t('web.ops.ai.tokens', {
        input: numberText(inputTokens),
        output: numberText(outputTokens),
      });

const unpicked = ({ model, fromSetting }: AiRole) =>
  !model
    ? t('web.ops.ai.noModel')
    : fromSetting
      ? t('web.ops.ai.defaultModel', { model: model.name })
      : t('web.ops.ai.firstModel', { model: model.name });

export function AiSection(props: SectionProps) {
  const { ctx, app } = props;
  const requests = appPartRequests(ctx.instance, untracked(app).id);
  const ai = createRead(ctx, requests.ai);
  const usage = createPages(ctx, requests.usage);
  props.managed.also(() => {
    void ai.follow();
    void usage.read.follow();
  });
  /** What is being saved: the field shows it already. */
  const saving = signal<{ role: string; model: string | null } | null>(null);
  const save = async (role: string, model: string | null) => {
    if (untracked(saving)) return;
    saving.set({ role, model });
    try {
      await requests.setModel(role, model);
      Toast.success(t('web.ops.ai.modelSaved', { role }));
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(t('appAi.saveFailed'), errorText(error));
    } finally {
      await ai.follow();
      saving.set(null);
    }
  };
  const field = (role: () => AiRole, all: () => AppAi) => {
    const value = () => {
      const job = saving();
      if (job?.role === role().name) return job.model;
      return role().picked ? (role().model?.id ?? null) : null;
    };
    return (
      <View class="gap-1 self-stretch">
        <Select
          label={t('web.ops.ai.modelFor', { role: role().name })}
          labelHidden
          options={aiOptions(role(), all())}
          value={value()}
          placeholder={unpicked(role())}
          searchable
          clearable
          disabled={
            saving() !== null ||
            (!role().picked && all().models[role().kind].length === 0)
          }
          onChange={(model) => void save(untracked(role).name, model)}
        />
        <If when={role().unavailable}>
          <Words size="xs" tone="danger">
            {role().picked
              ? t('web.ops.ai.unavailable')
              : t('web.ops.ai.defaultUnavailable')}
          </Words>
        </If>
        <If when={role().needsReasoning}>
          <Words size="xs" tone="warning">
            {t('web.ops.ai.missingReasoning')}
          </Words>
        </If>
      </View>
    );
  };
  return (
    <>
      <PartHeading
        icon={IconSparkles}
        title={t('web.ops.ai.title')}
        meta={
          <If when={ai.value()}>
            {(all) => (
              <Words size="xs" tone="muted">
                {all().roles.length === 1
                  ? t('web.ops.ai.roles.one', { count: 1 })
                  : t('web.ops.ai.roles.other', { count: all().roles.length })}
              </Words>
            )}
          </If>
        }
      />
      <Rich
        size="xs"
        tone="muted"
        text={t('web.ops.ai.description')}
        links={{ link: () => ctx.openHere('/settings/providers') }}
      />
      <If when={ai.failed()}>
        {(error) => (
          <Failure
            error={error()}
            asked={ai.asked()}
            retry={() => void ai.refresh()}
          />
        )}
      </If>
      <If when={ai.value()}>
        {(all) => (
          <Table
            label={t('web.ops.ai.title')}
            rows={all().roles}
            rowKey={(role) => role.name}
            columns={[{ key: 'role' }, { key: 'model' }]}
            cell={(role, column) =>
              column === 'role' ? (
                <View class="gap-0.5">
                  <View class="flex-row flex-wrap items-center gap-1.5">
                    <Words strong mono>
                      {role().name}
                    </Words>
                    <Badge
                      label={
                        role().kind === 'chat'
                          ? t('web.ops.ai.kind.chat')
                          : t('web.ops.ai.kind.image')
                      }
                    />
                  </View>
                  <Words size="xs" tone="muted">
                    {role().description}
                  </Words>
                </View>
              ) : (
                field(role, all)
              )
            }
          />
        )}
      </If>
      <If when={usage.read.value()}>
        {(shown) => (
          <>
            <Words size="xs" strong tone="muted">
              {t('web.ops.ai.thisMonth')}
            </Words>
            <If
              when={shown().first.month.length > 0}
              else={
                <Words size="xs" tone="muted">
                  {t('web.ops.ai.noCalls')}
                </Words>
              }
            >
              <Table
                label={t('web.ops.ai.thisMonth')}
                headed
                rows={shown().first.month}
                rowKey={({ role, model, provider }) =>
                  JSON.stringify([role, model, provider])
                }
                columns={[
                  { key: 'role', title: t('web.ops.ai.column.role') },
                  {
                    key: 'model',
                    title: t('web.ops.ai.column.model'),
                    grow: 2,
                  },
                  {
                    key: 'calls',
                    title: t('web.ops.ai.column.calls'),
                    width: 60,
                    end: true,
                  },
                  {
                    key: 'tokens',
                    title: t('web.ops.ai.column.tokens'),
                    grow: 1.4,
                    end: true,
                  },
                ]}
                cell={(row, column) => (
                  <Words size="xs" mono={column === 'role'}>
                    {column === 'role'
                      ? row().role
                      : column === 'model'
                        ? `${row().provider} / ${row().model}`
                        : column === 'calls'
                          ? numberText(row().calls)
                          : amountText(row())}
                  </Words>
                )}
              />
            </If>
            <If when={shown().items.length > 0}>
              <Words size="xs" strong tone="muted">
                {t('web.ops.ai.recentCalls')}
              </Words>
              <Table
                label={t('web.ops.ai.recentCalls')}
                rows={shown().items}
                rowKey={(call) => call.id}
                columns={[
                  { key: 'when', width: 90 },
                  { key: 'role' },
                  { key: 'model', grow: 1.5 },
                  { key: 'status', width: 74 },
                  { key: 'tokens', grow: 1.5, end: true },
                ]}
                cell={(call, column) =>
                  column === 'when' ? (
                    <When at={call().createdAt} />
                  ) : column === 'status' ? (
                    <Badge
                      tone={
                        call().status === 'ok'
                          ? 'success'
                          : call().status === 'aborted'
                            ? 'neutral'
                            : 'danger'
                      }
                      label={
                        call().status === 'ok'
                          ? t('web.ops.ai.status.ok')
                          : call().status === 'aborted'
                            ? t('web.ops.ai.status.aborted')
                            : t('web.ops.ai.status.error')
                      }
                    />
                  ) : (
                    <Words
                      size="xs"
                      mono={column === 'role'}
                      tone={column === 'tokens' ? 'muted' : 'default'}
                    >
                      {column === 'role'
                        ? call().role
                        : column === 'model'
                          ? call().model
                          : amountText(call())}
                    </Words>
                  )
                }
              />
              <MoreButton pages={usage} label={t('appAi.older')} />
            </If>
          </>
        )}
      </If>
    </>
  );
}

const CAPABILITY: Readonly<Record<string, () => string>> = {
  'background-task': () => t('web.ops.native.capability.backgroundTask'),
  'menu-bar': () => t('web.ops.native.capability.menuBar'),
  'live-activity': () => t('web.ops.native.capability.liveActivity'),
  media: () => t('web.ops.native.capability.media'),
  fullscreen: () => t('web.ops.native.capability.fullscreen'),
  widget: () => t('web.ops.native.capability.widget'),
  'device-http': () => t('web.ops.native.capability.deviceHttp'),
  actions: () => t('web.ops.native.capability.actions'),
  alarm: () => t('web.ops.native.capability.alarm'),
  health: () => t('web.ops.native.capability.health'),
};
const capabilityText = (id: string) =>
  Object.hasOwn(CAPABILITY, id) ? CAPABILITY[id]() : id;

const STATE: Record<Capability['state'], { label: () => string; tone: Tone }> =
  {
    granted: {
      label: () => t('web.ops.native.state.granted'),
      tone: 'success',
    },
    ungranted: {
      label: () => t('web.ops.native.state.ungranted'),
      tone: 'neutral',
    },
    lapsed: { label: () => t('web.ops.native.state.lapsed'), tone: 'warning' },
    undeclared: {
      label: () => t('web.ops.native.state.undeclared'),
      tone: 'warning',
    },
  };

function summary(all: readonly Capability[]): string {
  const granted = all.filter(({ state }) => state === 'granted').length;
  const count = all.filter(({ declared }) => declared).length;
  return count === 1
    ? t('web.ops.native.summary.one', { granted, count })
    : t('web.ops.native.summary.other', { granted, count });
}

/** On one line: `read: sleep, steps; write: weight`. */
const limitsText = (limits: Limits) =>
  limits.map(({ name, values }) => `${name}: ${values.join(', ')}`).join('; ');

export function NativeSection(
  props: SectionProps & { capabilities: Read<Capability[]> },
) {
  const { ctx, app, capabilities: read } = props;
  const requests = appPartRequests(ctx.instance, untracked(app).id);
  const busy = signal(false);
  const change = async (id: string, grant: boolean) => {
    if (untracked(busy)) return;
    busy.set(true);
    const capability = capabilityText(id);
    try {
      await (grant ? requests.grant(id) : requests.revoke(id));
      Toast.success(
        grant
          ? t('web.ops.native.granted', { capability })
          : t('web.ops.native.revoked', { capability }),
      );
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(
          grant
            ? t('capabilities.grantFailed')
            : t('capabilities.revokeFailed'),
          errorText(error),
        );
    } finally {
      await read.follow();
      busy.set(false);
    }
  };
  const words = (one: () => Capability) => {
    const limits = () =>
      limitsText(one().declared ? one().limits : (one().grant?.limits ?? []));
    const by = () => {
      const grant = one().grant;
      if (!grant) return null;
      return t('web.ops.native.grantedBy', {
        who: !grant.by
          ? t('web.ops.native.grantedByDeletedUser')
          : 'agent' in grant.by
            ? t('web.ops.native.grantedByAgent')
            : grant.by.name,
        when: relativeTime(grant.at),
      });
    };
    return (
      <View class="gap-0.5 self-stretch">
        <View class="flex-row flex-wrap items-center gap-1.5">
          <Words strong>{capabilityText(one().id)}</Words>
          <Badge
            label={STATE[one().state].label()}
            tone={STATE[one().state].tone}
          />
          <If when={one().sensitive}>
            <Badge tone="danger" label={t('web.ops.native.sensitive')} />
          </If>
        </View>
        <Words size="xs" tone="muted" mono>
          {[one().id, limits()].filter(Boolean).join(' · ')}
        </Words>
        <If when={by()}>
          {(text) => (
            <Words size="xs" tone="muted">
              {text()}
            </Words>
          )}
        </If>
        <If when={one().state === 'lapsed' || one().partial}>
          <Words size="xs" tone="warning">
            {one().state === 'lapsed'
              ? `${t('web.ops.native.lapsedGrant')} ${limitsText(one().grant?.limits ?? [])}`
              : `${t('web.ops.native.partialGrant')} ${limitsText(one().grant?.effective ?? []) || '—'}`}
          </Words>
        </If>
      </View>
    );
  };
  return (
    <>
      <PartHeading
        icon={IconDeviceMobileCog}
        title={t('web.ops.native.title')}
        meta={
          <If when={read.value()}>
            {(all) => (
              <Words size="xs" tone="muted">
                {summary(all())}
              </Words>
            )}
          </If>
        }
      />
      <If when={read.value()}>
        {(all) => (
          <>
            <Words size="xs" tone="muted">
              {t('web.ops.native.description')}
            </Words>
            <Table
              label={t('web.ops.native.title')}
              rows={all()}
              rowKey={({ id }) => id}
              columns={[{ key: 'what' }, { key: 'do', width: 150, end: true }]}
              cell={(one, column) =>
                column === 'what' ? (
                  words(one)
                ) : (
                  <View class="flex-row gap-1.5">
                    <If
                      when={
                        one().declared &&
                        (!one().grant ||
                          one().state === 'lapsed' ||
                          one().partial)
                      }
                    >
                      <SmallButton
                        label={
                          one().grant
                            ? t('web.ops.native.grantAll')
                            : t('web.ops.native.grant')
                        }
                        name={t('web.ops.native.grantLabel', {
                          capability: capabilityText(one().id),
                        })}
                        disabled={busy()}
                        onPress={() => void change(untracked(one).id, true)}
                      />
                    </If>
                    <If when={one().grant}>
                      <SmallButton
                        label={t('web.ops.native.revoke')}
                        name={t('web.ops.native.revokeLabel', {
                          capability: capabilityText(one().id),
                        })}
                        disabled={busy()}
                        onPress={() => void change(untracked(one).id, false)}
                      />
                    </If>
                  </View>
                )
              }
            />
          </>
        )}
      </If>
      <If when={read.failed()}>
        {(error) => (
          <Failure
            error={error()}
            text={t('web.ops.native.loadFailed', {
              message: errorText(error()),
            })}
            asked={read.asked()}
            retry={() => void read.refresh()}
          />
        )}
      </If>
    </>
  );
}

const KIND: Record<AccessKind, () => string> = {
  rpc: () => t('web.ops.appAccess.kind.rpc'),
  read: () => t('web.ops.appAccess.kind.dataRead'),
  write: () => t('web.ops.appAccess.kind.dataWrite'),
  tasks: () => t('web.ops.appAccess.kind.tasks'),
  webhook: () => t('web.ops.appAccess.kind.webhook'),
};

const problemText = (problem: NonNullable<AppLink['problem']>) =>
  problem === 'missing'
    ? t('web.ops.appAccess.status.missing')
    : problem === 'archived'
      ? t('web.ops.appAccess.status.archived')
      : t('web.ops.appAccess.status.undeployed');

export function AccessSection(
  props: SectionProps & {
    access: () => NonNullable<AppParts['access']>;
    onApp: (app: DetailsTarget) => void;
  },
) {
  const entry = (link: () => AppLink) => (
    <View class="gap-1">
      <View class="flex-row flex-wrap items-center gap-2">
        <If
          when={link().slug}
          else={
            <Words strong mono>
              {link().id}
            </Words>
          }
        >
          {(slug) => (
            <TextLink
              label={link().name ?? slug()}
              onPress={() =>
                props.onApp({
                  appId: untracked(link).id,
                  slug: untracked(slug),
                })
              }
            />
          )}
        </If>
        <If when={link().alias}>
          {(alias) => (
            <Words size="xs" tone="muted" mono>
              {t('web.ops.appAccess.alias', { alias: alias() })}
            </Words>
          )}
        </If>
        <If when={link().problem}>
          {(problem) => <Badge tone="warning" label={problemText(problem())} />}
        </If>
      </View>
      <Each
        of={ACCESS_KINDS.filter((kind) => link().items[kind].length > 0)}
        key={(kind) => kind}
      >
        {(kind) => (
          <View class="flex-row items-baseline gap-4">
            <View class="w-24 shrink-0">
              <Words tone="muted">{KIND[kind()]()}</Words>
            </View>
            <View class="min-w-0 flex-1 flex-row flex-wrap gap-1.5">
              <Each of={link().items[kind()]} key={({ name }) => name}>
                {(item) => (
                  <Badge
                    tone={item().there ? 'accent' : 'neutral'}
                    label={
                      item().there
                        ? item().name
                        : `${item().name} · ${t('web.ops.appAccess.itemMissing')}`
                    }
                  />
                )}
              </Each>
            </View>
          </View>
        )}
      </Each>
    </View>
  );
  const part = (title: () => string, links: () => AppLink[]) => (
    <If when={links().length > 0}>
      <View class="gap-2">
        <Words size="xs" strong tone="muted">
          {title()}
        </Words>
        <Each of={links()} key={({ id, alias }) => `${id} ${alias ?? ''}`}>
          {entry}
        </Each>
      </View>
    </If>
  );
  return (
    <>
      <PartHeading
        icon={IconPlugConnected}
        title={t('web.ops.appAccess.title')}
      />
      <Words size="xs" tone="muted">
        {t('web.ops.appAccess.body')}
      </Words>
      {part(
        () => t('web.ops.appAccess.outgoing'),
        () => props.access().outgoing,
      )}
      {part(
        () => t('web.ops.appAccess.incoming'),
        () => props.access().incoming,
      )}
    </>
  );
}
