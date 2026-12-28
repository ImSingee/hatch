/** The notification settings' iOS push keys. */
import { signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Button,
  Checkbox,
  Form,
  IconFile,
  IconKey,
  IconPencil,
  IconPlus,
  IconTrash,
  If,
  List,
  ListItem,
  Menu,
  Row,
  Section,
  Stack,
  Text,
  TextField,
} from '@hatch/ui';
import type { MenuEntry } from '@hatch/ui';
import {
  MAX_KEY_BYTES,
  apnsKeyProblem,
  keyIdOf,
} from '../core/notification-settings';
import type {
  ApnsKey,
  DefaultApnsKey,
  Environments,
  KeyDraft,
} from '../core/notification-settings';
import { pickText } from '../host/picker';
import { FormEnd } from './delivery-parts';
import type { DeliverySection } from './delivery-parts';
import { FormDialog } from './FormDialog';

const environments = ({ production, sandbox }: Environments) =>
  production && sandbox
    ? t('delivery.bothEnvironments')
    : production
      ? t('delivery.production')
      : sandbox
        ? t('delivery.sandbox')
        : t('delivery.noEnvironment');

const devices = (count: number) =>
  count === 1
    ? t('delivery.deviceCount.one')
    : t('delivery.deviceCount.other', { count: String(count) });

/** What deleting it does to the devices that use it. */
function deleteText({ devices: all, devicesWithout: without }: ApnsKey) {
  const count = String(without || all);
  if (all === 0) return t('delivery.deleteKeyUnused');
  if (without === 0)
    return all === 1
      ? t('delivery.deleteKeyDefault.one')
      : t('delivery.deleteKeyDefault.other', { count });
  if (without === all)
    return all === 1
      ? t('delivery.deleteKeyAll.one')
      : t('delivery.deleteKeyAll.other', { count });
  const total = String(all);
  return without === 1
    ? t('delivery.deleteKeySome.one', { total })
    : t('delivery.deleteKeySome.other', { count, total });
}

function defaultLines(key: DefaultApnsKey): string {
  const { overridden } = key;
  return [
    [
      key.builtIn
        ? t('delivery.builtInKey')
        : t('delivery.serverKey', { team: key.teamId ?? '—' }),
      environments(key),
      devices(key.devices),
    ].join(' · '),
    (overridden.production || overridden.sandbox) &&
      t('delivery.overridden', { environments: environments(overridden) }),
    key.error && t('delivery.keyError', { error: key.error }),
  ]
    .filter((line) => line)
    .join('\n');
}

export function PushKeys(props: DeliverySection) {
  const { control, value } = props;
  const editing = signal<{ of: ApnsKey | null } | null>(null);
  const remove = async (key: ApnsKey) => {
    const sure = await AlertDialog.confirm({
      title: t('delivery.deleteKeyTitle', { topic: key.topic }),
      description: deleteText(key),
      confirmLabel: t('delivery.deleteKey'),
      destructive: true,
    });
    if (sure)
      await control.change(
        key.id,
        t('delivery.deleteFailed'),
        () => control.requests.keys.remove(key.id),
        t('delivery.deleted'),
      );
  };
  const menu = (key: ApnsKey): MenuEntry[] => [
    {
      icon: IconPencil,
      label: t('delivery.replaceKey'),
      onSelect: () => editing.set({ of: key }),
    },
    {
      icon: IconTrash,
      label: t('delivery.deleteKey'),
      destructive: true,
      onSelect: () => void remove(key),
    },
  ];
  return (
    <Section
      title={t('delivery.keys')}
      description={t('delivery.keysText')}
      actions={
        <Button
          size="sm"
          icon={IconPlus}
          label={t('delivery.addKey')}
          onPress={() => editing.set({ of: null })}
        />
      }
    >
      <List>
        <ListItem
          icon={IconKey}
          title={value().defaultKey.topic ?? t('delivery.defaultKey')}
          description={defaultLines(value().defaultKey)}
          wrap
          badge={
            value().defaultKey.error
              ? { label: t('delivery.problem'), tone: 'warning' }
              : { label: t('delivery.defaultKey') }
          }
        />
      </List>
      <If when={value().keys.length > 0}>
        <List
          items={value().keys}
          getKey={({ id }) => id}
          renderItem={(key) => (
            <ListItem
              icon={IconKey}
              title={key().topic}
              description={[
                t('delivery.keyLine', {
                  team: key().teamId,
                  key: key().keyId,
                }),
                [environments(key()), devices(key().devices)].join(' · '),
              ].join('\n')}
              wrap
              disabled={control.work.busy(key().id)}
              menu={menu(key())}
              control={
                <Menu
                  label={t('delivery.menu', { name: key().topic })}
                  items={menu(key())}
                />
              }
            />
          )}
        />
      </If>
      <FormDialog
        of={editing()}
        title={({ of }) =>
          of
            ? t('delivery.replaceKeyOf', { topic: of.topic })
            : t('delivery.addKey')
        }
        onClose={() => editing.set(null)}
      >
        {({ of }, hold) => (
          <KeyForm
            control={control}
            value={value}
            replacing={of}
            onPicked={() => hold(true)}
            onDone={() => editing.set(null)}
          />
        )}
      </FormDialog>
    </Section>
  );
}

function KeyForm(
  props: DeliverySection & {
    replacing: ApnsKey | null;
    onPicked: () => void;
    onDone: () => void;
  },
) {
  const { control, value, replacing } = props;
  const draft = signal<KeyDraft>({
    topic: replacing?.topic ?? '',
    teamId: replacing?.teamId ?? '',
    keyId: '',
    file: null,
    production: replacing?.production ?? true,
    sandbox: replacing?.sandbox ?? false,
  });
  const change = (part: Partial<KeyDraft>) =>
    draft.set({ ...untracked(draft), ...part });
  const file = signal<string | null>(null);
  /** Said once the user tried to save, then as they go on. */
  const tried = signal(false);
  const problem = () =>
    tried() ? apnsKeyProblem(draft(), value(), replacing?.id ?? null) : null;
  const said = (field: string) => {
    const found = problem();
    if (found?.field !== field) return undefined;
    switch (found.field) {
      case 'topic':
        return found.problem === 'taken'
          ? t('delivery.keyTaken')
          : t('delivery.topicInvalid');
      case 'file':
        return found.problem === 'missing'
          ? t('delivery.keyFileMissing')
          : t('error.apnsKeyInvalid');
      case 'keyId':
        return t('delivery.appleIdInvalid');
      case 'teamId':
        return found.problem === 'other'
          ? t('delivery.teamOther', { team: found.team })
          : t('delivery.appleIdInvalid');
      case 'environments':
        return t('delivery.environmentMissing');
    }
  };
  const pick = async () => {
    const picked = await pickText(MAX_KEY_BYTES).catch(() => ({
      name: '',
      text: null,
    }));
    if (!picked) return;
    const { keyId } = untracked(draft);
    file.set(picked.name);
    change({
      // What is no key at all is told from one not chosen yet.
      file: picked.text ?? '',
      keyId: keyIdOf(picked.name) ?? keyId,
    });
    props.onPicked();
  };
  return (
    <Form
      id="apns-key"
      saveDraft={false}
      validate={() => {
        tried.set(true);
        const found = untracked(problem);
        return found ? { [found.field]: said(found.field) ?? '' } : undefined;
      }}
      onSubmit={async () => {
        await control.save(
          () =>
            control.requests.keys.save(replacing?.id ?? null, untracked(draft)),
          t('delivery.saved'),
        );
        props.onDone();
      }}
    >
      {replacing ? null : (
        <TextField
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- a dialog's first field
          autoFocus
          kind="code"
          label={t('delivery.topic')}
          description={t('delivery.topicText')}
          placeholder="com.example.todo"
          value={draft().topic}
          error={said('topic')}
          maxLength={155}
          onChange={(topic) => change({ topic })}
        />
      )}
      <Stack gap="sm" align="stretch">
        <Text weight="strong">{t('delivery.keyFile')}</Text>
        <Text size="sm" tone="muted">
          {t('delivery.keyFileText')}
        </Text>
        <Row gap="sm" align="center" wrap>
          <Button
            icon={IconFile}
            label={t('delivery.chooseKeyFile')}
            onPress={() => void pick()}
          />
          <Text size="sm">{file() ?? ''}</Text>
        </Row>
        <Problem text={said('file')} />
      </Stack>
      <TextField
        kind="code"
        label={t('delivery.keyId')}
        value={draft().keyId}
        error={said('keyId')}
        maxLength={10}
        onChange={(keyId) => change({ keyId: keyId.toUpperCase() })}
      />
      <TextField
        kind="code"
        label={t('delivery.teamId')}
        value={draft().teamId}
        error={said('teamId')}
        maxLength={10}
        onChange={(teamId) => change({ teamId: teamId.toUpperCase() })}
      />
      <Stack gap="sm" align="stretch">
        <Text weight="strong">{t('delivery.environments')}</Text>
        <Text size="sm" tone="muted">
          {t('delivery.environmentsText')}
        </Text>
        <Checkbox
          label={t('delivery.productionOption')}
          checked={draft().production}
          onChange={(production) => change({ production })}
        />
        <Checkbox
          label={t('delivery.sandboxOption')}
          checked={draft().sandbox}
          onChange={(sandbox) => change({ sandbox })}
        />
        <Problem text={said('environments')} />
      </Stack>
      <FormEnd
        label={replacing ? t('delivery.replaceKey') : t('delivery.addKey')}
        onCancel={props.onDone}
      />
    </Form>
  );
}

function Problem(props: { text?: string }) {
  return (
    <If when={props.text}>
      {(text) => (
        <Text size="sm" tone="danger">
          {text()}
        </Text>
      )}
    </If>
  );
}
