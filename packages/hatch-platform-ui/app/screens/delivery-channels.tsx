/** The notification settings' channels: what other services send through. */
import { View, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Button,
  Each,
  IconButton,
  IconCode,
  IconKey,
  IconPencil,
  IconPlus,
  IconServer,
  IconTrash,
  IconX,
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
import type { MenuEntry } from '@hatch/ui';
import { channelDraft, kindsProblem } from '../core/notification-settings';
import type { Channel, KindDraft } from '../core/notification-settings';
import { MAX_DESCRIPTION, MAX_NAME } from './delivery-destinations';
import type { DeliverySection } from './delivery-parts';
import { ChannelsTable, NothingYet } from './desk/delivery';
import { Note, PushTo } from './desk/Secret';
import type { Ctx } from './context';
import { DeskModeContext } from './desk-mode';
import { AddButton } from './desk/AddButton';
import { SettingsSection } from './desk/settings';
import { OnDesk } from './OnDesk';
import { EditForm, EditWindow } from './EditWindow';
import type { Edit } from './EditWindow';
import { FormDialog } from './FormDialog';
import { UsePart, showOnce, unsure } from './once';

const MAX_KINDS = 100;

/** A request that sends through it; `token: null`: a placeholder in its
 * place. */
function example({ url, kinds }: Channel, token: string | null): string {
  const body = JSON.stringify({
    kind: kinds[0]?.kind ?? 'example',
    title: t('delivery.exampleTitle'),
  });
  return [
    `curl -X POST '${url}' \\`,
    `  -H 'x-hatch-secret: ${token ?? t('delivery.tokenPlaceholder')}' \\`,
    `  -H 'content-type: application/json' \\`,
    // In single quotes, which the title of a language may have.
    `  -d '${body.replaceAll("'", String.raw`'\''`)}'`,
  ].join('\n');
}

const howTo = (channel: Channel, token: string | null) => [
  { label: t('delivery.pushUrl'), text: channel.url, code: true },
  { label: t('delivery.example'), text: example(channel, token), code: true },
  { label: t('delivery.bodyTitle'), text: t('delivery.bodyFields') },
];

const newToken = (channel: Channel, token: string, replaced: boolean) => ({
  title: () => t('delivery.tokenTitle', { name: channel.name }),
  description: () =>
    replaced ? t('delivery.tokenRotated') : t('delivery.tokenOnce'),
  value: token,
  copy: () => t('delivery.copyToken'),
  copied: () => t('delivery.tokenCopied'),
  copyFailed: () => t('once.copyFailed'),
  more: () => howTo(channel, token),
  desk: {
    title: () =>
      replaced
        ? t('web.notifications.channels.newToken')
        : t('web.notifications.channels.created'),
    body: (ctx: Ctx) => (
      <PushTo
        ctx={ctx}
        token={token}
        url={channel.url}
        example={example(channel, token)}
        lead={
          replaced ? (
            <Note tone="neutral">
              {t('web.notifications.channels.tokenRotated')}
            </Note>
          ) : undefined
        }
      />
    ),
  },
});

export function Channels(props: DeliverySection) {
  const windows = DeskModeContext();
  const { control, value } = props;
  const { channels } = control.requests;
  const editing = signal<{ of: Channel | null } | null>(null);
  const reading = signal<Channel | null>(null);

  const rotate = async (channel: Channel) => {
    const sure = await AlertDialog.confirm({
      title: t('delivery.rotateTokenTitle', { name: channel.name }),
      description: t('delivery.rotateTokenText'),
      confirmLabel: t('delivery.rotateToken'),
      destructive: true,
    });
    if (sure)
      await control.change(channel.id, t('delivery.rotateTokenFailed'), () =>
        unsure(
          showOnce(async () =>
            newToken(channel, await channels.newToken(channel.id), true),
          ),
          () => t('delivery.tokenUnsure', { name: channel.name }),
        ),
      );
  };
  const remove = async (channel: Channel) => {
    const sure = await AlertDialog.confirm({
      title: t('delivery.deleteTitle', { name: channel.name }),
      description: t('delivery.deleteChannelText'),
      confirmLabel: t('delivery.deleteChannel'),
      destructive: true,
    });
    if (sure)
      await control.change(
        channel.id,
        t('delivery.deleteFailed'),
        () => channels.remove(channel.id),
        t('web.notifications.channels.deleted'),
      );
  };
  const menu = (channel: Channel): MenuEntry[] => [
    {
      icon: IconCode,
      label: t('delivery.howToPush'),
      onSelect: () => reading.set(channel),
    },
    {
      icon: IconPencil,
      label: t('web.common.edit'),
      onSelect: () => editing.set({ of: channel }),
    },
    {
      icon: IconKey,
      label: t('delivery.rotateToken'),
      onSelect: () => void rotate(channel),
    },
    {
      icon: IconTrash,
      label: t('web.common.delete'),
      destructive: true,
      onSelect: () => void remove(channel),
    },
  ];
  return (
    <SettingsSection
      title={t('delivery.channels')}
      description={t('delivery.channelsText')}
      actions={
        <AddButton
          label={t('delivery.newChannel')}
          onPress={() => editing.set({ of: null })}
        />
      }
    >
      <OnDesk
        desk={() => (
          <If
            when={value().channels.length > 0}
            else={<NothingYet>{t('delivery.noChannels')}</NothingYet>}
          >
            <ChannelsTable
              rows={value().channels}
              menu={menu}
              busy={control.work.busy}
              onSwitch={({ id }, on) =>
                void control.turn('channels', id, on, () =>
                  channels.enable(id, on),
                )
              }
            />
          </If>
        )}
        else={() => (
          <List
            items={value().channels}
            getKey={({ id }) => id}
            empty={t('delivery.noChannels')}
            renderItem={(channel) => (
              <ListItem
                icon={IconServer}
                title={channel().name}
                description={[
                  channel().description,
                  channel()
                    .kinds.map(({ name }) => name)
                    .join(', '),
                ]
                  .filter((line) => line)
                  .join('\n')}
                wrap
                chevron={false}
                disabled={control.work.busy(channel().id)}
                menu={menu(channel())}
                control={
                  <Row gap="xs" align="center">
                    <Switch
                      label={t('delivery.use', { name: channel().name })}
                      labelHidden
                      checked={channel().enabled}
                      disabled={control.work.busy(channel().id)}
                      onChange={(on) =>
                        void control.turn('channels', channel().id, on, () =>
                          channels.enable(channel().id, on),
                        )
                      }
                    />
                    <Menu
                      label={t('delivery.menu', { name: channel().name })}
                      items={menu(channel())}
                    />
                  </Row>
                }
                onPress={() => reading.set(channel())}
              />
            )}
          />
        )}
      />
      <FormDialog
        of={reading()}
        title={() => t('delivery.pushTo')}
        size="lg"
        doneLabel={windows() ? t('web.common.done') : undefined}
        onClose={() => reading.set(null)}
      >
        {(channel) => (
          <OnDesk
            desk={() => (
              <PushTo
                ctx={control.ctx}
                token={null}
                url={channel.url}
                example={example(channel, null)}
              />
            )}
            else={() => (
              <Stack gap="md" align="stretch">
                <Each of={howTo(channel, null)} key="index">
                  {(part) => (
                    <UsePart part={part} copy={control.ctx.host.copy} />
                  )}
                </Each>
              </Stack>
            )}
          />
        )}
      </FormDialog>
      <EditWindow
        of={editing}
        unsaved={control.unsaved}
        title={({ of }) =>
          of ? t('delivery.editChannel') : t('delivery.newChannel')
        }
        size="lg"
      >
        {({ of }, edit) => (
          <ChannelForm
            control={control}
            value={value}
            channel={of}
            edit={edit}
          />
        )}
      </EditWindow>
    </SettingsSection>
  );
}

function ChannelForm(
  props: DeliverySection & {
    channel: Channel | null;
    edit: Edit;
  },
) {
  const { control, channel } = props;
  const { channels } = control.requests;
  const start = channel && channelDraft(channel);
  const kinds = signal<readonly KindDraft[]>(
    start?.kinds ?? [{ kind: '', name: '', description: '' }],
  );
  /** Said once the user tried to save, then as they type. */
  const tried = signal(false);
  const problem = () => (tried() ? kindsProblem(kinds()) : null);
  const problemIn = (row: number, id: boolean) => {
    const found = problem();
    if (found?.row !== row || (found.problem === 'name') === id)
      return undefined;
    switch (found.problem) {
      case 'id':
        return kinds()[row]?.kind
          ? t('web.notifications.kinds.error.invalidId', {
              kind: kinds()[row]?.kind ?? '',
            })
          : t('web.notifications.kinds.error.emptyId');
      case 'twice':
        return t('web.notifications.kinds.error.duplicate', {
          kind: kinds()[row]?.kind ?? '',
        });
      case 'name':
        return t('web.notifications.kinds.error.noName', {
          kind: kinds()[row]?.kind ?? '',
        });
    }
  };
  const change = (row: number, part: Partial<KindDraft>) =>
    kinds.set(
      untracked(kinds).map((kind, index) =>
        index === row ? { ...kind, ...part } : kind,
      ),
    );
  return (
    <EditForm
      id="notification-channel"
      edit={props.edit}
      initialValues={{
        name: start?.name ?? '',
        description: start?.description ?? '',
      }}
      state={kinds}
      needsName
      submitLabel={channel ? t('delivery.save') : t('delivery.createChannel')}
      validate={() => {
        tried.set(true);
        return untracked(problem) ? { kinds: '' } : undefined;
      }}
      onSave={(values) => {
        const draft = {
          name: String(values.name),
          description: String(values.description ?? ''),
          kinds: [...untracked(kinds)],
        };
        return channel
          ? control.save(
              () => channels.change(channel, draft),
              t('web.notifications.channels.updated'),
            )
          : control.add(
              () =>
                showOnce(async () => {
                  const made = await channels.add(draft);
                  return newToken(made.channel, made.token, false);
                }),
              t('delivery.channelUnsure'),
            );
      }}
    >
      <TextField
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- a dialog's first field
        autoFocus
        name="name"
        label={t('delivery.name')}
        placeholder={t('delivery.channelPlaceholder')}
        required
        maxLength={MAX_NAME}
      />
      <TextField
        name="description"
        label={t('delivery.descriptionLabel')}
        maxLength={MAX_DESCRIPTION}
      />
      <Stack gap="md" align="stretch">
        <Stack gap="xs" align="stretch">
          <Text weight="strong">{t('delivery.kinds')}</Text>
          <Text size="sm" tone="muted">
            {t('delivery.kindsText')}
          </Text>
        </Stack>
        <Each of={kinds()} key="index">
          {(kind, index) => (
            <OnDesk
              desk={() => (
                <View class="flex-row items-start gap-2 self-stretch">
                  <View class="min-w-0 flex-1">
                    <TextField
                      kind="code"
                      label={t('delivery.kindId')}
                      labelHidden
                      placeholder="deploy.failed"
                      value={kind().kind}
                      error={problemIn(index(), true)}
                      maxLength={64}
                      onChange={(id) =>
                        change(index(), { kind: id.toLowerCase() })
                      }
                    />
                  </View>
                  <View class="min-w-0 flex-1">
                    <TextField
                      label={t('delivery.kindName')}
                      labelHidden
                      placeholder={t('delivery.kindPlaceholder')}
                      value={kind().name}
                      error={problemIn(index(), false)}
                      maxLength={MAX_NAME}
                      onChange={(name) => change(index(), { name })}
                    />
                  </View>
                  <View class="pt-0.5">
                    <IconButton
                      icon={IconTrash}
                      label={t('delivery.removeKind')}
                      disabled={kinds().length === 1 || props.edit.sending()}
                      onPress={() =>
                        kinds.set(
                          untracked(kinds).filter((_, row) => row !== index()),
                        )
                      }
                    />
                  </View>
                </View>
              )}
              else={() => (
                <Stack gap="sm" align="stretch">
                  <TextField
                    kind="code"
                    label={t('delivery.kindId')}
                    placeholder="deploy.failed"
                    value={kind().kind}
                    error={problemIn(index(), true)}
                    maxLength={64}
                    onChange={(id) =>
                      change(index(), { kind: id.toLowerCase() })
                    }
                  />
                  <TextField
                    label={t('delivery.kindName')}
                    placeholder={t('delivery.kindPlaceholder')}
                    value={kind().name}
                    error={problemIn(index(), false)}
                    maxLength={MAX_NAME}
                    onChange={(name) => change(index(), { name })}
                  />
                  {kinds().length > 1 ? (
                    <Row justify="end">
                      <Button
                        size="sm"
                        icon={IconX}
                        label={t('delivery.removeKind')}
                        disabled={props.edit.sending()}
                        onPress={() =>
                          kinds.set(
                            untracked(kinds).filter(
                              (_, row) => row !== index(),
                            ),
                          )
                        }
                      />
                    </Row>
                  ) : null}
                </Stack>
              )}
            />
          )}
        </Each>
        {kinds().length < MAX_KINDS ? (
          <Row>
            <Button
              size="sm"
              icon={IconPlus}
              label={t('delivery.addKind')}
              disabled={props.edit.sending()}
              onPress={() =>
                kinds.set([
                  ...untracked(kinds),
                  { kind: '', name: '', description: '' },
                ])
              }
            />
          </Row>
        ) : null}
      </Stack>
    </EditForm>
  );
}
