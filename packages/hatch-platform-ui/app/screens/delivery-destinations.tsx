/** The notification settings' destinations, and the groups that join them. */
import { View, signal, untracked } from 'nsh';
import type { Signal } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Checkbox,
  Each,
  Badge,
  Combobox,
  IconApps,
  IconButton,
  IconDeviceMobile,
  IconKey,
  IconLink,
  IconPencil,
  IconSend,
  IconTrash,
  IconUsers,
  If,
  List,
  ListItem,
  Menu,
  Row,
  Stack,
  Switch,
  Text,
  TextField,
} from '@hatch/ui';
import { currentPane } from '@hatch/ui/surfaces';
import type { MenuEntry } from '@hatch/ui';
import { webAddress } from '../core/notification-settings';
import type { Destination, Group } from '../core/notification-settings';
import { destinationOptions } from './delivery-parts';
import type { DeliverySection } from './delivery-parts';
import { SigningSecret } from './desk/Secret';
import { Rich, Words } from './desk/parts';
import type { Ctx } from './context';
import { AddButton } from './desk/AddButton';
import { DestinationsTable, GroupsTable, NothingYet } from './desk/delivery';
import { RedIconButton } from './desk/kit';
import { SettingsSection } from './desk/settings';
import { OnDesk } from './OnDesk';
import { EditForm, EditWindow } from './EditWindow';
import { showOnce, unsure } from './once';

export const MAX_NAME = 80;
export const MAX_DESCRIPTION = 500;
/** Longer than an address can be, to say so rather than cut it. */
const MAX_URL = 4096;

const PLATFORM: Record<string, string> = { ios: 'iOS', android: 'Android' };

/** What it is, in a line. */
function about({ type, device, url, app, edits, answers }: Destination) {
  const parts = device
    ? [
        device.user ?? t('delivery.unknownUser'),
        PLATFORM[device.platform] ?? device.platform,
        device.sandbox && t('delivery.developmentBuild'),
      ]
    : type === 'webhook'
      ? [
          edits
            ? t('web.notifications.destinations.webhookWithEdits', {
                url: url ?? '',
              })
            : url,
        ]
      : app?.accepting
        ? [
            t('web.notifications.destinationType.app'),
            app.slug && `/app/${app.slug}`,
            edits && t('delivery.receivesEdits'),
            answers && t('delivery.acceptsAnswers'),
          ]
        : [t('delivery.notAccepting')];
  return parts.filter((part) => part).join(' · ');
}

/** Why nothing reaches it, as far as the instance knows. */
function problems({ device, lastError }: Destination): string[] {
  const key = () => {
    const topic = device?.topic ?? '';
    switch (device?.key) {
      case 'no_credential':
        return t('delivery.noKey', { topic });
      case 'no_environment_key':
        return device.sandbox
          ? t('delivery.noSandboxKey', { topic })
          : t('delivery.noProductionKey', { topic });
      case 'misconfigured':
        return t('delivery.keyMisconfigured');
      default:
        return null;
    }
  };
  return [key(), lastError].filter((one) => one !== null);
}

const icon = (type: string) =>
  type === 'device' ? IconDeviceMobile : type === 'app' ? IconApps : IconLink;

const secret = (name: string, value: string, replaced: boolean) => ({
  title: () => t('delivery.secretTitle', { name }),
  description: () =>
    replaced ? t('delivery.secretRotated') : t('delivery.secretOnce'),
  value,
  copy: () => t('delivery.copySecret'),
  copied: () => t('delivery.secretCopied'),
  copyFailed: () => t('once.copyFailed'),
  more: () => [
    { label: t('delivery.signingTitle'), text: t('delivery.signing') },
  ],
  desk: {
    title: () =>
      replaced
        ? t('web.notifications.webhook.newSecret')
        : t('web.notifications.webhook.added'),
    body: (ctx: Ctx) => (
      <SigningSecret
        ctx={ctx}
        secret={value}
        lead={
          replaced ? (
            <Words>{t('web.notifications.webhook.secretRotated')}</Words>
          ) : (
            <Rich
              mono={['header']}
              text={t('web.notifications.webhook.signing').replace(
                '<signed/>',
                '<code><x-hatch-timestamp>.<body></code>',
              )}
            />
          )
        }
      />
    ),
  },
});

export function Destinations(props: DeliverySection) {
  const { control, value } = props;
  const { requests, change } = control;
  const renaming = signal<Destination | null>(null);
  /** `null` inside: a new one. */
  const webhook = signal<{ of: Destination | null } | null>(null);

  const rotate = async (one: Destination) => {
    const sure = await AlertDialog.confirm({
      title: t('delivery.rotateSecretTitle', { name: one.name }),
      description: t('delivery.rotateSecretText'),
      confirmLabel: t('delivery.rotateSecret'),
      destructive: true,
    });
    if (sure)
      await change(one.id, t('delivery.rotateSecretFailed'), () =>
        unsure(
          showOnce(async () =>
            secret(
              one.name,
              await requests.destinations.newSecret(one.id),
              true,
            ),
          ),
          () => t('delivery.secretUnsure', { name: one.name }),
        ),
      );
  };
  const remove = async (one: Destination) => {
    const sure = await AlertDialog.confirm({
      title: t('delivery.removeTitle', { name: one.name }),
      description:
        one.type === 'device'
          ? t('delivery.removeDevice')
          : t('delivery.removeWebhook'),
      confirmLabel: t('delivery.remove'),
      destructive: true,
    });
    if (sure)
      await change(
        one.id,
        t('delivery.removeFailed'),
        () => requests.destinations.remove(one.id),
        t('web.notifications.destinations.removed'),
      );
  };
  const menu = (one: Destination): MenuEntry[] => [
    {
      icon: IconSend,
      label: t('delivery.test'),
      disabled: !one.enabled,
      onSelect: () =>
        void change(
          one.id,
          t('delivery.testFailed'),
          () => requests.destinations.test(one.id),
          t('delivery.testSent'),
        ),
    },
    ...(one.type === 'device'
      ? [
          {
            icon: IconPencil,
            label: t('web.common.rename'),
            onSelect: () => renaming.set(one),
          },
        ]
      : []),
    ...(one.type === 'webhook'
      ? [
          {
            icon: IconPencil,
            label: t('web.common.edit'),
            onSelect: () => webhook.set({ of: one }),
          },
          {
            icon: IconKey,
            label: t('delivery.rotateSecret'),
            onSelect: () => void rotate(one),
          },
        ]
      : []),
    // An App is one as long as its version says so.
    ...(one.type === 'app'
      ? []
      : [
          {
            icon: IconTrash,
            label: t('delivery.remove'),
            destructive: true,
            onSelect: () => void remove(one),
          },
        ]),
  ];

  const pane = currentPane();
  return (
    <SettingsSection
      title={t('delivery.destinations')}
      description={t('delivery.destinationsText')}
      actions={
        <AddButton
          label={t('delivery.addWebhook')}
          onPress={() => webhook.set({ of: null })}
        />
      }
    >
      <OnDesk
        desk={() => (
          <If
            when={value().destinations.length > 0}
            else={<NothingYet>{t('delivery.noDestinations')}</NothingYet>}
          >
            <DestinationsTable
              rows={value().destinations}
              about={about}
              problems={problems}
              menu={menu}
              busy={control.work.busy}
              onSwitch={({ id }, on) =>
                void control.turn('destinations', id, on, () =>
                  requests.destinations.enable(id, on),
                )
              }
            />
          </If>
        )}
        else={() => (
          <List
            items={value().destinations}
            getKey={({ id }) => id}
            empty={t('delivery.noDestinations')}
            renderItem={(one) => (
              <ListItem
                icon={icon(one().type)}
                title={one().name}
                // What is wrong comes first: a phone has room for six lines.
                description={[
                  ...problems(one()),
                  about(one()),
                  one().device?.onlyApp &&
                    t('delivery.onlyApp', { app: one().device?.onlyApp ?? '' }),
                ]
                  .filter((line) => line)
                  .join('\n')}
                wrap
                badge={
                  pane.width() >= 640 && problems(one()).length > 0
                    ? { label: t('delivery.problem'), tone: 'warning' }
                    : undefined
                }
                disabled={control.work.busy(one().id)}
                menu={menu(one())}
                control={
                  <Row gap="xs" align="center">
                    <Switch
                      label={t('delivery.use', { name: one().name })}
                      labelHidden
                      checked={one().enabled}
                      disabled={control.work.busy(one().id)}
                      onChange={(on) =>
                        void control.turn('destinations', one().id, on, () =>
                          requests.destinations.enable(one().id, on),
                        )
                      }
                    />
                    <Menu
                      label={t('delivery.menu', { name: one().name })}
                      items={menu(one())}
                    />
                  </Row>
                }
              />
            )}
          />
        )}
      />
      <EditWindow
        of={renaming}
        unsaved={control.unsaved}
        title={() => t('delivery.rename')}
        size="sm"
      >
        {(one, edit) => (
          <EditForm
            id="rename-device"
            edit={edit}
            initialValues={{ name: one.name }}
            needsName
            submitLabel={t('delivery.save')}
            onSave={(values) =>
              control.save(
                () => requests.destinations.rename(one, String(values.name)),
                t('delivery.renamed'),
              )
            }
          >
            <TextField
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- a dialog's only field
              autoFocus
              name="name"
              label={t('delivery.name')}
              description={t('delivery.renameText')}
              required
              maxLength={MAX_NAME}
            />
          </EditForm>
        )}
      </EditWindow>
      <EditWindow
        of={webhook}
        unsaved={control.unsaved}
        title={({ of }) =>
          of ? t('delivery.editWebhook') : t('delivery.addWebhook')
        }
      >
        {({ of }, edit) => (
          <EditForm
            id="webhook-destination"
            edit={edit}
            initialValues={{
              name: of?.name ?? '',
              url: of?.url ?? '',
              edits: of?.edits ?? false,
            }}
            needsName
            validate={({ url }) => {
              const address = webAddress(String(url));
              // One the instance has stays as it is.
              if ('href' in address || url === of?.url) return undefined;
              return {
                url:
                  address.problem === 'address'
                    ? t('delivery.urlInvalid')
                    : t('delivery.urlCharacters'),
              };
            }}
            submitLabel={of ? t('delivery.save') : t('delivery.addWebhook')}
            onSave={(values) => {
              const draft = {
                name: String(values.name),
                url: String(values.url),
                edits: values.edits === true,
              };
              return of
                ? control.save(
                    () => requests.destinations.changeWebhook(of, draft),
                    t('web.notifications.webhook.updated'),
                  )
                : control.add(
                    () =>
                      showOnce(async () =>
                        secret(
                          draft.name,
                          await requests.destinations.addWebhook(draft),
                          false,
                        ),
                      ),
                    t('delivery.webhookUnsure'),
                  );
            }}
          >
            <TextField
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- a dialog's first field
              autoFocus
              name="name"
              label={t('delivery.name')}
              placeholder={t('delivery.webhookPlaceholder')}
              required
              maxLength={MAX_NAME}
            />
            <TextField
              name="url"
              kind="url"
              label={t('delivery.url')}
              description={t('delivery.urlText')}
              placeholder="https://example.com/hooks/hatch"
              required
              maxLength={MAX_URL}
            />
            <Checkbox
              name="edits"
              label={t('delivery.sendEdits')}
              description={t('delivery.sendEditsText')}
            />
          </EditForm>
        )}
      </EditWindow>
    </SettingsSection>
  );
}

export function Groups(props: DeliverySection) {
  const { control, value } = props;
  const { requests, change } = control;
  const editing = signal<{ of: Group | null } | null>(null);
  const members = (group: Group) =>
    group.members
      .map(
        (id) =>
          value().destinations.find((one) => one.id === id)?.name ??
          t('delivery.removedDestination'),
      )
      .join(', ') || t('delivery.noMembers');
  const remove = async (group: Group) => {
    const sure = await AlertDialog.confirm({
      title: t('delivery.deleteTitle', { name: group.name }),
      description: t('delivery.deleteGroupText'),
      confirmLabel: t('delivery.deleteGroup'),
      destructive: true,
    });
    if (sure)
      await change(
        group.id,
        t('delivery.deleteFailed'),
        () => requests.groups.remove(group.id),
        t('web.notifications.groups.deleted'),
      );
  };
  const menu = (group: Group): MenuEntry[] => [
    {
      icon: IconPencil,
      label: t('delivery.editGroup'),
      onSelect: () => editing.set({ of: group }),
    },
    {
      icon: IconTrash,
      label: t('delivery.deleteGroup'),
      destructive: true,
      onSelect: () => void remove(group),
    },
  ];
  return (
    <SettingsSection
      title={t('delivery.groups')}
      description={t('delivery.groupsText')}
      actions={
        <AddButton
          label={t('delivery.newGroup')}
          onPress={() => editing.set({ of: null })}
        />
      }
    >
      <OnDesk
        desk={() => (
          <If
            when={value().groups.length > 0}
            else={<NothingYet>{t('delivery.noGroups')}</NothingYet>}
          >
            <GroupsTable
              rows={value().groups}
              nameOf={(id) =>
                value().destinations.find((one) => one.id === id)?.name
              }
              busy={control.work.busy}
              actions={(group) => (
                <View class="flex-row items-center gap-1">
                  <IconButton
                    size="sm"
                    icon={IconPencil}
                    label={t('web.notifications.editName', {
                      name: group().name,
                    })}
                    onPress={() => editing.set({ of: untracked(group) })}
                  />
                  <RedIconButton
                    icon={IconTrash}
                    label={t('web.notifications.deleteName', {
                      name: group().name,
                    })}
                    disabled={control.work.busy(group().id)}
                    onPress={() => void remove(untracked(group))}
                  />
                </View>
              )}
            />
          </If>
        )}
        else={() => (
          <List
            items={value().groups}
            getKey={({ id }) => id}
            empty={t('delivery.noGroups')}
            renderItem={(group) => (
              <ListItem
                icon={IconUsers}
                title={group().name}
                description={[
                  group().description,
                  members(group()),
                  group().addsDevices && t('delivery.addsDevices'),
                ]
                  .filter((line) => line)
                  .join('\n')}
                wrap
                chevron={false}
                disabled={control.work.busy(group().id)}
                menu={menu(group())}
                control={
                  <Menu
                    label={t('delivery.menu', { name: group().name })}
                    items={menu(group())}
                  />
                }
                onPress={() => editing.set({ of: group() })}
              />
            )}
          />
        )}
      />
      <EditWindow
        of={editing}
        unsaved={control.unsaved}
        title={({ of }) =>
          of ? t('delivery.editGroup') : t('delivery.newGroup')
        }
      >
        {({ of }, edit) => {
          const chosen = signal<readonly string[]>(of?.members ?? []);
          return (
            <EditForm
              id="notification-group"
              edit={edit}
              initialValues={{
                name: of?.name ?? '',
                description: of?.description ?? '',
                addsDevices: of?.addsDevices ?? false,
              }}
              state={chosen}
              needsName
              submitLabel={of ? t('delivery.save') : t('delivery.createGroup')}
              onSave={(values) => {
                const save = () =>
                  requests.groups.save(of, {
                    name: String(values.name),
                    description: String(values.description ?? ''),
                    members: [...untracked(chosen)],
                    addsDevices: values.addsDevices === true,
                  });
                return of
                  ? control.save(save, t('web.notifications.groups.updated'))
                  : control.add(
                      save,
                      t('delivery.addUnsure'),
                      t('web.notifications.groups.created'),
                    );
              }}
            >
              <TextField
                // oxlint-disable-next-line jsx-a11y/no-autofocus -- a dialog's first field
                autoFocus
                name="name"
                label={t('delivery.name')}
                placeholder={t('delivery.groupPlaceholder')}
                required
                maxLength={MAX_NAME}
              />
              <TextField
                name="description"
                label={t('delivery.descriptionLabel')}
                maxLength={MAX_DESCRIPTION}
              />
              <Members value={value} chosen={chosen} />
              <Switch
                name="addsDevices"
                label={t('delivery.addDevices')}
                description={t('delivery.addDevicesText')}
              />
            </EditForm>
          );
        }}
      </EditWindow>
    </SettingsSection>
  );
}

/** The destinations of a group, by type. */
function Members(props: {
  value: DeliverySection['value'];
  chosen: Signal<readonly string[]>;
}) {
  const { chosen } = props;
  const options = () => destinationOptions(props.value().destinations);
  const types = () => [...new Set(options().map(({ group }) => group ?? ''))];
  const nameOf = (id: string) =>
    options().find((one) => one.value === id)?.label ??
    t('web.notifications.groups.removedMember');
  return (
    <OnDesk
      desk={() => (
        <View class="gap-2 self-stretch">
          <Combobox
            label={t('delivery.destinations')}
            multiple
            placeholder={t('web.notifications.groups.chooseDestinations')}
            options={options()}
            value={chosen()}
            onChange={chosen.set}
          />
          <If when={chosen().length > 0}>
            <View class="flex-row flex-wrap gap-1.5">
              <Each of={chosen()} key={(id) => id}>
                {(id) => <Badge label={nameOf(id())} />}
              </Each>
            </View>
          </If>
        </View>
      )}
      else={() => (
        <Stack gap="md" align="stretch">
          <Text weight="strong">{t('delivery.destinations')}</Text>
          {types().length > 0 ? null : (
            <Text size="sm" tone="muted">
              {t('delivery.noTargets')}
            </Text>
          )}
          <Each of={types()} key={(type) => type}>
            {(type) => (
              <Stack gap="sm" align="stretch">
                <Text size="sm" tone="muted">
                  {type()}
                </Text>
                <Each
                  of={options().filter(({ group }) => group === type())}
                  key={({ value }) => value}
                >
                  {(one) => (
                    <Checkbox
                      label={one().label}
                      disabled={one().disabled}
                      checked={chosen().includes(one().value)}
                      onChange={(on) => {
                        const id = untracked(one).value;
                        const others = untracked(chosen).filter(
                          (it) => it !== id,
                        );
                        chosen.set(on ? [...others, id] : others);
                      }}
                    />
                  )}
                </Each>
              </Stack>
            )}
          </Each>
        </Stack>
      )}
    />
  );
}
