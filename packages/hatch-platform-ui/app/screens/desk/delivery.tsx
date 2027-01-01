/** The settings of notifications on a desk: a table for each list of what the
 * instance does with them. */
import { View, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Badge,
  Each,
  Icon,
  IconArrowRight,
  IconDeviceMobile,
  IconTrash,
  If,
  Menu,
  Switch,
} from '@hatch/ui';
import { IconAppWindow, IconWebhook } from './icons';
import type { MenuEntry } from '@hatch/ui';
import type {
  ApnsKey,
  Channel,
  DefaultApnsKey,
  Destination,
  Environments,
  Group,
} from '../../core/notification-settings';
import { typeName } from '../delivery-parts';
import { numberText } from '../provider-parts';
import { RedIconButton } from './kit';
import { Table, Words } from './parts';
import type { Column } from './parts';

const ENABLED = (): Column => ({
  key: 'enabled',
  title: t('web.common.enabled'),
  width: 90,
});
const ACTIONS: Column = { key: 'actions', width: 36, end: true };

/** What a section with nothing in it says. */
export function NothingYet(props: { children: string }) {
  return (
    <View class="py-4">
      <Words tone="muted">{props.children}</Words>
    </View>
  );
}

type RowControls<T> = {
  busy: (id: string) => boolean;
  onSwitch: (row: T, on: boolean) => void;
};

function Turn(props: {
  label: string;
  on: boolean;
  busy: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <Switch
      label={props.label}
      labelHidden
      checked={props.on}
      disabled={props.busy}
      onChange={props.onChange}
    />
  );
}

export function DestinationsTable(
  props: RowControls<Destination> & {
    rows: readonly Destination[];
    about: (one: Destination) => string;
    problems: (one: Destination) => readonly string[];
    menu: (one: Destination) => MenuEntry[];
  },
) {
  return (
    <Table
      label={t('web.notifications.destinations.title')}
      headed
      bare
      minWidth={620}
      columns={[
        {
          key: 'destination',
          title: t('web.notifications.destinations.column.destination'),
        },
        ENABLED(),
        ACTIONS,
      ]}
      rows={props.rows}
      rowKey={(one) => one.id}
      cell={(one, column) => {
        switch (column) {
          case 'destination':
            return (
              <View class="min-w-0 flex-row items-start gap-3 self-stretch py-1">
                <View class="pt-0.5">
                  <Icon
                    icon={
                      one().type === 'device'
                        ? IconDeviceMobile
                        : one().type === 'webhook'
                          ? IconWebhook
                          : IconAppWindow
                    }
                    tone="muted"
                  />
                </View>
                <View class="min-w-0 flex-1">
                  <View class="min-w-0 flex-row items-center gap-1.5">
                    <Words strong cut>
                      {one().name}
                    </Words>
                    <Badge label={typeName(one().type)} />
                  </View>
                  <Words size="xs" tone="muted" cut>
                    {props.about(one())}
                  </Words>
                  <If when={one().device?.onlyApp}>
                    {(app) => (
                      <Words size="xs" tone="muted">
                        {t('delivery.onlyApp', { app: app() })}
                      </Words>
                    )}
                  </If>
                  <Each of={props.problems(one())} key="index">
                    {(problem) => (
                      <Words size="xs" tone="danger">
                        {problem()}
                      </Words>
                    )}
                  </Each>
                </View>
              </View>
            );
          case 'enabled':
            return (
              <Turn
                label={t('delivery.use', { name: one().name })}
                on={one().enabled}
                busy={props.busy(one().id)}
                onChange={(on) => props.onSwitch(untracked(one), on)}
              />
            );
          default:
            return (
              <Menu
                label={t('delivery.menu', { name: one().name })}
                items={props.menu(one())}
              />
            );
        }
      }}
    />
  );
}

export function GroupsTable(props: {
  rows: readonly Group[];
  nameOf: (id: string) => string | undefined;
  busy: (id: string) => boolean;
  actions: (group: () => Group) => JSX.Element;
}) {
  return (
    <Table
      label={t('web.notifications.groups.title')}
      headed
      bare
      minWidth={620}
      columns={[
        {
          key: 'group',
          title: t('web.notifications.groups.column.group'),
          grow: 1,
        },
        {
          key: 'members',
          title: t('web.notifications.destinations.title'),
          grow: 2,
        },
        { key: 'actions', width: 76, end: true },
      ]}
      rows={props.rows}
      rowKey={(group) => group.id}
      cell={(group, column) => {
        switch (column) {
          case 'group':
            return (
              <View class="min-w-0 self-stretch py-1">
                <Words strong cut>
                  {group().name}
                </Words>
                {group().description ? (
                  <Words size="xs" tone="muted" cut>
                    {group().description}
                  </Words>
                ) : null}
                {group().addsDevices ? (
                  <Words size="xs" tone="muted">
                    {t('delivery.addsDevices')}
                  </Words>
                ) : null}
              </View>
            );
          case 'members':
            return (
              <Chips
                names={group().members.map(
                  (id) =>
                    props.nameOf(id) ??
                    t('web.notifications.groups.removedMember'),
                )}
                none={t('web.notifications.groups.emptyMembers')}
              />
            );
          default:
            return props.actions(group);
        }
      }}
    />
  );
}

function Chips(props: { names: readonly string[]; none?: string }) {
  return (
    <If
      when={props.names.length > 0}
      else={<Words tone="muted">{props.none ?? ''}</Words>}
    >
      <View class="min-w-0 flex-row flex-wrap gap-1.5">
        <Each of={props.names} key="index">
          {(name) => <Badge label={name()} />}
        </Each>
      </View>
    </If>
  );
}

export type RouteLine = {
  id: string;
  name: string | null;
  enabled: boolean;
  from: string;
  to: string;
  more?: string | null;
  stale?: string;
};

/** The routes of either sort: what they match, and where that goes. */
export function RoutesTable(
  props: RowControls<RouteLine> & {
    label: string;
    from: string;
    to: string;
    switchLabel: string;
    deleteLabel: string;
    rows: readonly RouteLine[];
    onDelete: (row: RouteLine) => void;
  },
) {
  return (
    <Table
      label={props.label}
      headed
      bare
      minWidth={620}
      columns={[
        { key: 'from', title: props.from, grow: 1.6 },
        { key: 'to', title: props.to, grow: 1 },
        ENABLED(),
        ACTIONS,
      ]}
      rows={props.rows}
      rowKey={(route) => route.id}
      cell={(route, column) => {
        switch (column) {
          case 'from':
            return (
              <View class="min-w-0 self-stretch py-1">
                <Words strong cut>
                  {route().from}
                </Words>
                {route().name ? (
                  <Words size="xs" tone="muted" cut>
                    {route().name ?? ''}
                  </Words>
                ) : null}
              </View>
            );
          case 'to':
            return (
              <View class="min-w-0 flex-row items-center gap-1.5 self-stretch">
                <Icon icon={IconArrowRight} size="sm" tone="muted" />
                <View class="min-w-0 flex-1">
                  <Words cut>{route().to}</Words>
                  {route().more ? (
                    <Words size="xs" tone="muted" cut>
                      {route().more ?? ''}
                    </Words>
                  ) : null}
                  {route().stale ? (
                    <Words size="xs" tone="danger">
                      {route().stale ?? ''}
                    </Words>
                  ) : null}
                </View>
              </View>
            );
          case 'enabled':
            return (
              <Turn
                label={props.switchLabel}
                on={route().enabled}
                busy={props.busy(route().id)}
                onChange={(on) => props.onSwitch(untracked(route), on)}
              />
            );
          default:
            return (
              <RedIconButton
                icon={IconTrash}
                label={props.deleteLabel}
                disabled={props.busy(route().id)}
                onPress={() => props.onDelete(untracked(route))}
              />
            );
        }
      }}
    />
  );
}

export function ChannelsTable(
  props: RowControls<Channel> & {
    rows: readonly Channel[];
    menu: (channel: Channel) => MenuEntry[];
  },
) {
  return (
    <Table
      label={t('web.notifications.channels.title')}
      headed
      bare
      minWidth={620}
      columns={[
        {
          key: 'channel',
          title: t('web.notifications.channels.column.channel'),
          grow: 1,
        },
        { key: 'kinds', title: t('web.notifications.kinds.title'), grow: 1.4 },
        ENABLED(),
        ACTIONS,
      ]}
      rows={props.rows}
      rowKey={(channel) => channel.id}
      cell={(channel, column) => {
        switch (column) {
          case 'channel':
            return (
              <View class="min-w-0 self-stretch py-1">
                <Words strong cut>
                  {channel().name}
                </Words>
                {channel().description ? (
                  <Words size="xs" tone="muted" cut>
                    {channel().description}
                  </Words>
                ) : null}
              </View>
            );
          case 'kinds':
            return <Chips names={channel().kinds.map(({ name }) => name)} />;
          case 'enabled':
            return (
              <Turn
                label={t('delivery.use', { name: channel().name })}
                on={channel().enabled}
                busy={props.busy(channel().id)}
                onChange={(on) => props.onSwitch(untracked(channel), on)}
              />
            );
          default:
            return (
              <Menu
                label={t('delivery.menu', { name: channel().name })}
                items={props.menu(channel())}
              />
            );
        }
      }}
    />
  );
}

type KeyLine =
  | { id: 'default'; of: DefaultApnsKey; key: null }
  | { id: string; of: ApnsKey; key: ApnsKey };

export function KeysTable(props: {
  defaultKey: DefaultApnsKey;
  rows: readonly ApnsKey[];
  environments: (of: Environments) => string;
  overridden: string | null;
  menu: (key: ApnsKey) => MenuEntry[];
}) {
  const lines = (): KeyLine[] => [
    ...(props.defaultKey.topic
      ? [{ id: 'default' as const, of: props.defaultKey, key: null }]
      : []),
    ...props.rows.map((key) => ({ id: key.id, of: key, key })),
  ];
  return (
    <Table
      label={t('web.notifications.apns.title')}
      headed
      bare
      minWidth={560}
      columns={[
        { key: 'app', title: t('web.notifications.apns.column.app') },
        {
          key: 'environments',
          title: t('web.notifications.apns.column.environments'),
          width: 160,
        },
        {
          key: 'devices',
          title: t('web.notifications.apns.column.devices'),
          width: 80,
        },
        ACTIONS,
      ]}
      rows={lines()}
      rowKey={(line) => line.id}
      cell={(line, column) => {
        switch (column) {
          case 'app':
            return (
              <View class="min-w-0 self-stretch py-1">
                <View class="min-w-0 flex-row items-center gap-1.5">
                  <Words strong>{line().of.topic ?? ''}</Words>
                  {line().key ? null : (
                    <Badge label={t('delivery.defaultKey')} />
                  )}
                </View>
                <Words size="xs" tone="muted" cut>
                  {keyText(line(), props.defaultKey)}
                </Words>
                {line().key === null && props.overridden ? (
                  <Words size="xs" tone="muted">
                    {props.overridden}
                  </Words>
                ) : null}
              </View>
            );
          case 'environments':
            return (
              <Words
                tone={
                  line().of.production || line().of.sandbox
                    ? 'default'
                    : 'danger'
                }
              >
                {props.environments(line().of)}
              </Words>
            );
          case 'devices':
            return <Words>{numberText(line().of.devices)}</Words>;
          default:
            return (
              <If when={line().key}>
                {(key) => (
                  <Menu
                    label={t('delivery.menu', { name: key().topic })}
                    items={props.menu(key())}
                  />
                )}
              </If>
            );
        }
      }}
    />
  );
}

const keyText = ({ key }: KeyLine, standing: DefaultApnsKey) =>
  key
    ? t('delivery.keyLine', { team: key.teamId, key: key.keyId })
    : standing.builtIn
      ? t('delivery.builtInKey')
      : t('delivery.serverKey', { team: standing.teamId ?? '' });
