/** The notification settings' channels: what other services send through. */
import { signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Button,
  Each,
  Form,
  IconInfoCircle,
  IconKey,
  IconPencil,
  IconPlus,
  IconServer,
  IconTrash,
  IconX,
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
import type { MenuEntry } from '@hatch/ui';
import { kindsProblem } from '../core/notification-settings';
import type { Channel, KindDraft } from '../core/notification-settings';
import { MAX_DESCRIPTION, MAX_NAME } from './delivery-destinations';
import { FormEnd } from './delivery-parts';
import type { DeliverySection } from './delivery-parts';
import { FormDialog } from './FormDialog';
import { UsePart, showOnce, unsure } from './once';

const MAX_KINDS = 100;

/** How to send through it; `token: null`: a placeholder in its place. */
function howTo({ url, kinds }: Channel, token: string | null) {
  const body = JSON.stringify({
    kind: kinds[0]?.kind ?? 'example',
    title: t('delivery.exampleTitle'),
  });
  return [
    { label: t('delivery.pushUrl'), text: url, code: true },
    {
      label: t('delivery.example'),
      text: [
        `curl -X POST '${url}' \\`,
        `  -H 'x-hatch-secret: ${token ?? t('delivery.tokenPlaceholder')}' \\`,
        `  -H 'content-type: application/json' \\`,
        // In single quotes, which the title of a language may have.
        `  -d '${body.replaceAll("'", String.raw`'\''`)}'`,
      ].join('\n'),
      code: true,
    },
    { label: t('delivery.bodyTitle'), text: t('delivery.bodyFields') },
  ];
}

const newToken = (
  channel: Channel,
  token: string,
  description: () => string,
) => ({
  title: () => t('delivery.tokenTitle'),
  description,
  value: token,
  copy: () => t('delivery.copyToken'),
  copied: () => t('delivery.tokenCopied'),
  copyFailed: () => t('once.copyFailed'),
  more: () => howTo(channel, token),
});

export function Channels(props: DeliverySection) {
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
            newToken(channel, await channels.newToken(channel.id), () =>
              t('delivery.tokenRotated'),
            ),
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
        t('delivery.deleted'),
      );
  };
  const menu = (channel: Channel): MenuEntry[] => [
    {
      icon: IconInfoCircle,
      label: t('delivery.howToPush'),
      onSelect: () => reading.set(channel),
    },
    {
      icon: IconPencil,
      label: t('delivery.editChannel'),
      onSelect: () => editing.set({ of: channel }),
    },
    {
      icon: IconKey,
      label: t('delivery.rotateToken'),
      onSelect: () => void rotate(channel),
    },
    {
      icon: IconTrash,
      label: t('delivery.deleteChannel'),
      destructive: true,
      onSelect: () => void remove(channel),
    },
  ];
  return (
    <Section
      title={t('delivery.channels')}
      description={t('delivery.channelsText')}
      actions={
        <Button
          size="sm"
          icon={IconPlus}
          label={t('delivery.newChannel')}
          onPress={() => editing.set({ of: null })}
        />
      }
    >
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
                    void control.change(
                      channel().id,
                      t('delivery.changeFailed'),
                      () => channels.enable(channel().id, on),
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
      <FormDialog
        of={reading()}
        title={(channel) => t('delivery.pushTo', { name: channel.name })}
        size="lg"
        onClose={() => reading.set(null)}
      >
        {(channel) => (
          <Stack gap="md" align="stretch">
            <Each of={howTo(channel, null)} key="index">
              {(part) => <UsePart part={part} copy={control.ctx.host.copy} />}
            </Each>
          </Stack>
        )}
      </FormDialog>
      <FormDialog
        of={editing()}
        title={({ of }) =>
          of ? t('delivery.editChannel') : t('delivery.newChannel')
        }
        onClose={() => editing.set(null)}
      >
        {({ of }, hold) => (
          <ChannelForm
            control={control}
            value={value}
            channel={of}
            onChanged={() => hold(true)}
            onDone={() => editing.set(null)}
          />
        )}
      </FormDialog>
    </Section>
  );
}

function ChannelForm(
  props: DeliverySection & {
    channel: Channel | null;
    onChanged: () => void;
    onDone: () => void;
  },
) {
  const { control, channel } = props;
  const { channels } = control.requests;
  const kinds = signal<readonly KindDraft[]>(
    channel?.kinds.map((kind) => ({
      kind: kind.kind,
      name: kind.name,
      description: kind.description ?? '',
    })) ?? [{ kind: '', name: '', description: '' }],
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
        return t('delivery.kindIdInvalid');
      case 'twice':
        return t('delivery.kindTwice');
      case 'name':
        return t('common.required');
    }
  };
  const setKinds = (next: readonly KindDraft[]) => {
    kinds.set(next);
    props.onChanged();
  };
  const change = (row: number, part: Partial<KindDraft>) =>
    setKinds(
      untracked(kinds).map((kind, index) =>
        index === row ? { ...kind, ...part } : kind,
      ),
    );
  return (
    <Form
      id="notification-channel"
      saveDraft={false}
      initialValues={{
        name: channel?.name ?? '',
        description: channel?.description ?? '',
      }}
      validate={() => {
        tried.set(true);
        return untracked(problem) ? { kinds: '' } : undefined;
      }}
      onSubmit={async (values) => {
        const draft = {
          name: String(values.name),
          description: String(values.description ?? ''),
          kinds: [...untracked(kinds)],
        };
        await control.save(
          channel
            ? () => channels.change(channel.id, draft)
            : () =>
                showOnce(async () => {
                  const made = await channels.add(draft);
                  return newToken(made.channel, made.token, () =>
                    t('delivery.tokenOnce'),
                  );
                }),
          channel ? t('delivery.saved') : undefined,
        );
        props.onDone();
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
      <TextArea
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
            <Stack gap="sm" align="stretch">
              <TextField
                kind="code"
                label={t('delivery.kindId')}
                placeholder="deploy.failed"
                value={kind().kind}
                error={problemIn(index(), true)}
                maxLength={64}
                onChange={(id) => change(index(), { kind: id.toLowerCase() })}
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
                    onPress={() =>
                      setKinds(
                        untracked(kinds).filter((_, row) => row !== index()),
                      )
                    }
                  />
                </Row>
              ) : null}
            </Stack>
          )}
        </Each>
        {kinds().length < MAX_KINDS ? (
          <Row>
            <Button
              size="sm"
              icon={IconPlus}
              label={t('delivery.addKind')}
              onPress={() =>
                setKinds([
                  ...untracked(kinds),
                  { kind: '', name: '', description: '' },
                ])
              }
            />
          </Row>
        ) : null}
      </Stack>
      <FormEnd
        label={channel ? t('delivery.save') : t('delivery.createChannel')}
        onCancel={props.onDone}
      />
    </Form>
  );
}
