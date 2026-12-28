/** The notification settings' destinations, and the groups that join them. */
import { signal, untracked } from 'nsh';
import type { Signal } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Button,
  Checkbox,
  Each,
  Form,
  IconApps,
  IconDeviceMobile,
  IconKey,
  IconLink,
  IconPencil,
  IconPlus,
  IconSend,
  IconTrash,
  IconUsers,
  List,
  ListItem,
  Menu,
  Row,
  Section,
  Stack,
  Switch,
  Text,
  TextArea,
  TextField,
} from '@hatch/ui';
import { currentPane } from '@hatch/ui/surfaces';
import type { MenuEntry } from '@hatch/ui';
import { webAddress } from '../core/notification-settings';
import type { Destination, Group } from '../core/notification-settings';
import { FormEnd, destinationOptions } from './delivery-parts';
import type { DeliverySection } from './delivery-parts';
import { FormDialog } from './FormDialog';
import { showOnce, unsure } from './once';

export const MAX_NAME = 80;
export const MAX_DESCRIPTION = 500;
const MAX_URL = 2048;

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
      ? [url, edits && t('delivery.edits')]
      : app?.accepting
        ? [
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

const secret = (value: string, description: () => string) => ({
  title: () => t('delivery.secretTitle'),
  description,
  value,
  copy: () => t('delivery.copySecret'),
  copied: () => t('delivery.secretCopied'),
  copyFailed: () => t('once.copyFailed'),
  more: () => [
    { label: t('delivery.signingTitle'), text: t('delivery.signing') },
  ],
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
            secret(await requests.destinations.newSecret(one.id), () =>
              t('delivery.secretRotated'),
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
        t('delivery.removed'),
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
            label: t('delivery.rename'),
            onSelect: () => renaming.set(one),
          },
        ]
      : []),
    ...(one.type === 'webhook'
      ? [
          {
            icon: IconPencil,
            label: t('delivery.editWebhook'),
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
    <Section
      title={t('delivery.destinations')}
      description={t('delivery.destinationsText')}
      actions={
        <Button
          size="sm"
          icon={IconPlus}
          label={t('delivery.addWebhook')}
          onPress={() => webhook.set({ of: null })}
        />
      }
    >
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
                    void change(one().id, t('delivery.changeFailed'), () =>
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
      <FormDialog
        of={renaming()}
        title={() => t('delivery.rename')}
        description={() => t('delivery.renameText')}
        size="sm"
        onClose={() => renaming.set(null)}
      >
        {(one) => (
          <Form
            id="rename-device"
            saveDraft={false}
            initialValues={{ name: one.name }}
            onSubmit={async (values) => {
              await control.save(
                () => requests.destinations.rename(one.id, String(values.name)),
                t('delivery.renamed'),
              );
              renaming.set(null);
            }}
          >
            <TextField
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- a dialog's only field
              autoFocus
              name="name"
              label={t('delivery.name')}
              required
              maxLength={MAX_NAME}
            />
            <FormEnd
              label={t('delivery.save')}
              onCancel={() => renaming.set(null)}
            />
          </Form>
        )}
      </FormDialog>
      <FormDialog
        of={webhook()}
        title={({ of }) =>
          of ? t('delivery.editWebhook') : t('delivery.addWebhook')
        }
        onClose={() => webhook.set(null)}
      >
        {({ of }) => (
          <Form
            id="webhook-destination"
            saveDraft={false}
            initialValues={{
              name: of?.name ?? '',
              url: of?.url ?? '',
              edits: of?.edits ?? false,
            }}
            validate={(values) =>
              webAddress(String(values.url))
                ? undefined
                : { url: t('delivery.urlInvalid') }
            }
            onSubmit={async (values) => {
              const draft = {
                name: String(values.name),
                url: String(values.url),
                edits: values.edits === true,
              };
              await control.save(
                of
                  ? () => requests.destinations.changeWebhook(of.id, draft)
                  : () =>
                      showOnce(async () =>
                        secret(
                          await requests.destinations.addWebhook(draft),
                          () => t('delivery.secretOnce'),
                        ),
                      ),
                of ? t('delivery.saved') : undefined,
              );
              webhook.set(null);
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
            <Switch
              name="edits"
              label={t('delivery.sendEdits')}
              description={t('delivery.sendEditsText')}
            />
            <FormEnd
              label={of ? t('delivery.save') : t('delivery.addWebhook')}
              onCancel={() => webhook.set(null)}
            />
          </Form>
        )}
      </FormDialog>
    </Section>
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
        t('delivery.deleted'),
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
    <Section
      title={t('delivery.groups')}
      description={t('delivery.groupsText')}
      actions={
        <Button
          size="sm"
          icon={IconPlus}
          label={t('delivery.newGroup')}
          onPress={() => editing.set({ of: null })}
        />
      }
    >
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
      <FormDialog
        of={editing()}
        title={({ of }) =>
          of ? t('delivery.editGroup') : t('delivery.newGroup')
        }
        onClose={() => editing.set(null)}
      >
        {({ of }, hold) => {
          const chosen = signal<readonly string[]>(
            (of?.members ?? []).filter((id) =>
              value().destinations.some((one) => one.id === id),
            ),
          );
          return (
            <Form
              id="notification-group"
              saveDraft={false}
              initialValues={{
                name: of?.name ?? '',
                description: of?.description ?? '',
                addsDevices: of?.addsDevices ?? false,
              }}
              onSubmit={async (values) => {
                await control.save(
                  () =>
                    requests.groups.save(of?.id ?? null, {
                      name: String(values.name),
                      description: String(values.description ?? ''),
                      members: [...untracked(chosen)],
                      addsDevices: values.addsDevices === true,
                    }),
                  t('delivery.saved'),
                );
                editing.set(null);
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
              <TextArea
                name="description"
                label={t('delivery.descriptionLabel')}
                maxLength={MAX_DESCRIPTION}
              />
              <Members
                value={value}
                chosen={chosen}
                onChanged={() => hold(true)}
              />
              <Switch
                name="addsDevices"
                label={t('delivery.addDevices')}
                description={t('delivery.addDevicesText')}
              />
              <FormEnd
                label={of ? t('delivery.save') : t('delivery.createGroup')}
                onCancel={() => editing.set(null)}
              />
            </Form>
          );
        }}
      </FormDialog>
    </Section>
  );
}

/** The destinations of a group, by type. */
function Members(props: {
  value: DeliverySection['value'];
  chosen: Signal<readonly string[]>;
  onChanged: () => void;
}) {
  const { chosen } = props;
  const options = () => destinationOptions(props.value().destinations);
  const types = () => [...new Set(options().map(({ group }) => group ?? ''))];
  return (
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
                    const others = untracked(chosen).filter((it) => it !== id);
                    chosen.set(on ? [...others, id] : others);
                    props.onChanged();
                  }}
                />
              )}
            </Each>
          </Stack>
        )}
      </Each>
    </Stack>
  );
}
