import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Checkbox,
  FileInput,
  Group,
  Menu,
  Modal,
  Stack,
  Table,
  Text,
  TextInput,
} from '@mantine/core';
import { modals } from '@mantine/modals';
import { useSuspenseQuery } from '@tanstack/react-query';
import {
  IconAlertCircle,
  IconDotsVertical,
  IconKey,
  IconPlus,
  IconTrash,
} from '@tabler/icons-react';
import { useState, type FormEvent } from 'react';
import { useI18n } from '~i18n';
import { apnsCredentialsQueryOptions } from '~queries/notifications';
import {
  createApnsCredentialFn,
  deleteApnsCredentialFn,
  replaceApnsCredentialFn,
  type ApnsCredentialView,
} from '~server/notifications';
import { SectionTitle } from './section-title';
import { useNotificationMutation } from './use-notification-mutation';

/** Apple names the file it gives `AuthKey_<key id>.p8`. */
function keyIdOf(file: File): string | null {
  return /^AuthKey_([A-Z0-9]{10})\b/.exec(file.name)?.[1] ?? null;
}

/** Apple's file is under 300 bytes; anything this large is another file. */
const MAX_KEY_FILE_BYTES = 4096;

function KeyModal({
  replacing,
  onClose,
}: {
  /** The credential whose key is replaced; null adds a new one. */
  replacing: ApnsCredentialView | null;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [topic, setTopic] = useState('');
  const [teamId, setTeamId] = useState(replacing?.teamId ?? '');
  const [keyId, setKeyId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [production, setProduction] = useState(replacing?.production ?? true);
  const [sandbox, setSandbox] = useState(replacing?.sandbox ?? false);

  const save = useNotificationMutation(
    async (keyFile: File) => {
      const key = {
        teamId,
        keyId,
        privateKey: await keyFile.text(),
        production,
        sandbox,
      };
      return replacing
        ? replaceApnsCredentialFn({ data: { id: replacing.id, ...key } })
        : createApnsCredentialFn({ data: { topic, ...key } });
    },
    {
      success: replacing
        ? t('notifications.apns.replaced')
        : t('notifications.apns.added'),
      onSuccess: () => onClose(),
    },
  );

  const chooseFile = (next: File | null) => {
    setFile(next);
    const named = next && keyIdOf(next);
    if (named) setKeyId(named);
  };
  const wrongFile = file !== null && file.size > MAX_KEY_FILE_BYTES;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (file && !wrongFile) save.mutate(file);
  };

  return (
    <Modal
      opened
      onClose={onClose}
      title={
        replacing
          ? t('notifications.apns.replaceTitle', { topic: replacing.topic })
          : t('notifications.apns.add')
      }
      centered
    >
      <form onSubmit={submit}>
        <Stack gap="md">
          {replacing ? null : (
            <TextInput
              label={t('notifications.apns.topic')}
              description={t('notifications.apns.topicDescription')}
              placeholder="com.example.todo"
              value={topic}
              onChange={(event) => setTopic(event.currentTarget.value)}
              required
              maxLength={155}
              autoCapitalize="none"
              spellCheck={false}
              data-autofocus
            />
          )}
          <FileInput
            label={t('notifications.apns.file')}
            description={t('notifications.apns.fileDescription')}
            placeholder={t('notifications.apns.filePlaceholder')}
            accept=".p8"
            value={file}
            onChange={chooseFile}
            error={
              wrongFile
                ? t('error.notifications.apnsPrivateKeyInvalid')
                : undefined
            }
            leftSection={<IconKey size={16} stroke={1.6} />}
            required
          />
          <Group grow align="flex-start">
            <TextInput
              label={t('notifications.apns.keyId')}
              placeholder="ABC123DEFG"
              value={keyId}
              onChange={(event) => setKeyId(event.currentTarget.value)}
              required
              maxLength={10}
              spellCheck={false}
            />
            <TextInput
              label={t('notifications.apns.teamId')}
              placeholder="DEF123GHIJ"
              value={teamId}
              onChange={(event) => setTeamId(event.currentTarget.value)}
              required
              maxLength={10}
              spellCheck={false}
            />
          </Group>
          <Checkbox.Group
            label={t('notifications.apns.environments')}
            description={t('notifications.apns.environmentsDescription')}
            value={[
              ...(production ? ['production'] : []),
              ...(sandbox ? ['sandbox'] : []),
            ]}
            onChange={(values) => {
              setProduction(values.includes('production'));
              setSandbox(values.includes('sandbox'));
            }}
          >
            <Stack gap="xs" mt="xs">
              <Checkbox
                value="production"
                label={t('notifications.apns.productionOption')}
              />
              <Checkbox
                value="sandbox"
                label={t('notifications.apns.sandboxOption')}
              />
            </Stack>
          </Checkbox.Group>
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              loading={save.isPending}
              disabled={!file || wrongFile || (!production && !sandbox)}
            >
              {replacing
                ? t('notifications.apns.replace')
                : t('notifications.apns.add')}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

type ServedEnvironments = { production: boolean; sandbox: boolean };

function environmentsKey({ production, sandbox }: ServedEnvironments) {
  if (production && sandbox) return 'notifications.apns.environment.both';
  if (production) return 'notifications.apns.environment.production';
  return sandbox ? 'notifications.apns.environment.sandbox' : null;
}

function Environments(served: ServedEnvironments) {
  const { t } = useI18n();
  const key = environmentsKey(served);
  return (
    <Text size="sm" c={key ? undefined : 'red.8'}>
      {t(key ?? 'notifications.apns.noEnvironment')}
    </Text>
  );
}

/** The APNs keys of the instance: the default one, then the stored ones. */
export function ApnsSection() {
  const { t, locale } = useI18n();
  const { data } = useSuspenseQuery(apnsCredentialsQueryOptions);
  const [modal, setModal] = useState<{
    replacing: ApnsCredentialView | null;
  } | null>(null);
  const remove = useNotificationMutation(
    (id: string) => deleteApnsCredentialFn({ data: id }),
    { success: t('notifications.apns.deleted') },
  );
  const number = new Intl.NumberFormat(locale);
  const fallback = data.defaultCredential;
  const overridden = environmentsKey({
    production: fallback.overriddenProduction,
    sandbox: fallback.overriddenSandbox,
  });
  /** The default key may take over some of the devices, or all of them. */
  const deleteBody = ({
    deviceCount,
    devicesWithoutKey,
  }: ApnsCredentialView) => {
    if (deviceCount === 0) return t('notifications.apns.deleteUnusedBody');
    if (devicesWithoutKey === 0)
      return t('notifications.apns.deleteDefaultBody', { count: deviceCount });
    if (devicesWithoutKey === deviceCount)
      return t('notifications.apns.deleteBody', { count: deviceCount });
    return t('notifications.apns.deleteMixedBody', {
      count: devicesWithoutKey,
      total: deviceCount,
    });
  };

  const confirmDelete = (credential: ApnsCredentialView) =>
    modals.openConfirmModal({
      title: t('notifications.apns.deleteTitle', { topic: credential.topic }),
      centered: true,
      children: <Text size="sm">{deleteBody(credential)}</Text>,
      labels: { confirm: t('common.delete'), cancel: t('common.cancel') },
      confirmProps: { color: 'red' },
      onConfirm: () => remove.mutate(credential.id),
    });

  return (
    <Stack gap="md">
      <SectionTitle
        title={t('notifications.apns.title')}
        description={t('notifications.apns.description')}
        action={
          <Button
            variant="default"
            leftSection={<IconPlus size={16} stroke={1.8} />}
            onClick={() => setModal({ replacing: null })}
          >
            {t('notifications.apns.add')}
          </Button>
        }
      />
      {fallback.error ? (
        <Alert
          color="red"
          variant="light"
          icon={<IconAlertCircle size={18} stroke={1.6} />}
        >
          {t('notifications.apns.misconfigured', { error: fallback.error })}
        </Alert>
      ) : null}
      {fallback.error && data.credentials.length === 0 ? null : (
        <Table.ScrollContainer minWidth={560} type="native">
          <Table verticalSpacing="sm" layout="fixed">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t('notifications.apns.column.app')}</Table.Th>
                <Table.Th w={160}>
                  {t('notifications.apns.column.environments')}
                </Table.Th>
                <Table.Th w={80}>
                  {t('notifications.apns.column.devices')}
                </Table.Th>
                <Table.Th w={48} aria-label={t('common.actions')} />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {fallback.topic ? (
                <Table.Tr>
                  <Table.Td>
                    <Group gap={6} wrap="nowrap">
                      <Text
                        size="sm"
                        fw={700}
                        style={{ overflowWrap: 'anywhere' }}
                      >
                        {fallback.topic}
                      </Text>
                      <Badge
                        size="xs"
                        variant="light"
                        color="gray"
                        style={{ flex: 'none' }}
                      >
                        {t('notifications.apns.default')}
                      </Badge>
                    </Group>
                    <Text size="xs" c="dimmed" truncate>
                      {fallback.source === 'builtin'
                        ? t('notifications.apns.builtinKey')
                        : t('notifications.apns.environmentKey', {
                            team: fallback.teamId ?? '',
                          })}
                    </Text>
                    {overridden ? (
                      <Text size="xs" c="dimmed">
                        {t('notifications.apns.overridden', {
                          environments: t(overridden),
                        })}
                      </Text>
                    ) : null}
                  </Table.Td>
                  <Table.Td>
                    <Environments {...fallback} />
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm">{number.format(fallback.deviceCount)}</Text>
                  </Table.Td>
                  <Table.Td />
                </Table.Tr>
              ) : null}
              {data.credentials.map((credential) => (
                <Table.Tr key={credential.id}>
                  <Table.Td>
                    <Text
                      size="sm"
                      fw={700}
                      style={{ overflowWrap: 'anywhere' }}
                    >
                      {credential.topic}
                    </Text>
                    <Text size="xs" c="dimmed" truncate>
                      {t('notifications.apns.keyDetail', {
                        team: credential.teamId,
                        key: credential.keyId,
                      })}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <Environments {...credential} />
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm">
                      {number.format(credential.deviceCount)}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <Menu position="bottom-end" withinPortal>
                      <Menu.Target>
                        <ActionIcon
                          variant="subtle"
                          color="gray"
                          aria-label={t('notifications.actionsFor', {
                            name: credential.topic,
                          })}
                        >
                          <IconDotsVertical size={16} stroke={1.6} />
                        </ActionIcon>
                      </Menu.Target>
                      <Menu.Dropdown>
                        <Menu.Item
                          leftSection={<IconKey size={14} stroke={1.6} />}
                          onClick={() => setModal({ replacing: credential })}
                        >
                          {t('notifications.apns.replace')}
                        </Menu.Item>
                        <Menu.Item
                          color="red"
                          leftSection={<IconTrash size={14} stroke={1.6} />}
                          onClick={() => confirmDelete(credential)}
                        >
                          {t('common.delete')}
                        </Menu.Item>
                      </Menu.Dropdown>
                    </Menu>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
      {modal ? (
        <KeyModal
          key={modal.replacing?.id ?? 'new'}
          replacing={modal.replacing}
          onClose={() => setModal(null)}
        />
      ) : null}
    </Stack>
  );
}
