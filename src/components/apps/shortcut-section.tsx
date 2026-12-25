import {
  ActionIcon,
  Button,
  FileButton,
  Group,
  Image,
  Stack,
  Switch,
  Text,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import { modals } from '@mantine/modals';
import {
  IconExternalLink,
  IconPhotoUp,
  IconRefresh,
  IconTrash,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import copy from 'copy-to-clipboard';
import { toast } from 'sonner';
import { GroupBlock, GroupCard, Row, Section } from '~components/page/page';
import { useErrorText, useI18n } from '~i18n';
import { ICON_FILE_ACCEPT, iconFileBase64 } from '~lib/icon-file';
import { appShortcutQueryOptions } from '~queries/app-shortcut';
import {
  type AppShortcutChange,
  changeAppShortcutFn,
  uploadAppShortcutIconFn,
} from '~server/app-shortcuts';

/**
 * The page an App's icon on a phone's home screen opens: on or off, its
 * address, a new address, and the icon's picture.
 */
export function ShortcutSection({ appId }: { appId: string }) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const queryClient = useQueryClient();
  const options = appShortcutQueryOptions(appId);
  const { data, error } = useQuery(options);
  // A failure is toasted, translated, by the app-wide mutation handler.
  const change = useMutation({
    mutationFn: (kind: AppShortcutChange) =>
      changeAppShortcutFn({ data: { id: appId, change: kind } }),
    onSuccess: (view, kind) => {
      queryClient.setQueryData(options.queryKey, view);
      if (kind === 'rotate') toast.success(t('appShortcut.rotated'));
      if (kind === 'clearIcon') toast.success(t('appShortcut.pictureRemoved'));
    },
    onError: () => queryClient.invalidateQueries(options),
  });
  const upload = useMutation({
    mutationFn: async (file: File) =>
      uploadAppShortcutIconFn({
        data: { id: appId, imageBase64: await iconFileBase64(file) },
      }),
    onSuccess: (view) => {
      queryClient.setQueryData(options.queryKey, view);
      toast.success(t('appShortcut.pictureUpdated'));
    },
  });
  const busy = change.isPending || upload.isPending;

  const confirmDisable = () =>
    modals.openConfirmModal({
      title: t('appShortcut.disableTitle'),
      centered: true,
      children: <Text size="sm">{t('appShortcut.disableBody')}</Text>,
      labels: {
        confirm: t('appShortcut.disable'),
        cancel: t('common.cancel'),
      },
      confirmProps: { color: 'red' },
      onConfirm: () => change.mutate('disable'),
    });
  const confirmRotate = () =>
    modals.openConfirmModal({
      title: t('appShortcut.rotateTitle'),
      centered: true,
      children: <Text size="sm">{t('appShortcut.rotateBody')}</Text>,
      labels: {
        confirm: t('appShortcut.rotate'),
        cancel: t('common.cancel'),
      },
      confirmProps: { color: 'red' },
      onConfirm: () => change.mutate('rotate'),
    });

  return (
    <Section id="home-screen" title={t('appManage.section.homeScreen')}>
      <GroupCard>
        <GroupBlock>
          <Text size="sm">{t('appShortcut.intro')}</Text>
          {error ? (
            <Text size="sm" c="red" role="alert">
              {errorText(error, 'error.generic')}
            </Text>
          ) : null}
        </GroupBlock>
        <Row label={t('appShortcut.enabled')}>
          <Switch
            aria-label={t('appShortcut.enabled')}
            checked={data?.enabled ?? false}
            disabled={!data || busy}
            onChange={(event) =>
              event.currentTarget.checked
                ? change.mutate('enable')
                : confirmDisable()
            }
          />
        </Row>
        {data?.url && data.iconPath ? (
          <>
            <Row label={t('appShortcut.address')} stack>
              <Stack gap={6}>
                <Group gap="xs" wrap="nowrap">
                  <Tooltip label={t('common.copy')} withArrow position="top">
                    <UnstyledButton
                      ff="monospace"
                      fz="xs"
                      style={{ overflowWrap: 'anywhere' }}
                      onClick={() => {
                        void copy(data.url!);
                        toast.success(t('common.copied'));
                      }}
                    >
                      {data.url}
                    </UnstyledButton>
                  </Tooltip>
                  <Tooltip
                    label={t('appShortcut.open')}
                    withArrow
                    position="top"
                  >
                    <ActionIcon
                      component="a"
                      href={data.url}
                      target="_blank"
                      rel="noreferrer"
                      variant="subtle"
                      color="gray"
                      aria-label={t('appShortcut.open')}
                    >
                      <IconExternalLink size={15} />
                    </ActionIcon>
                  </Tooltip>
                </Group>
                <Text size="xs" c="dimmed">
                  {t('appShortcut.addressHint')}
                </Text>
                <Group>
                  <Button
                    size="xs"
                    variant="default"
                    disabled={busy}
                    leftSection={<IconRefresh size={14} stroke={1.8} />}
                    onClick={confirmRotate}
                  >
                    {t('appShortcut.rotate')}
                  </Button>
                </Group>
              </Stack>
            </Row>
            <Row label={t('appShortcut.picture')} stack>
              <Group gap="md" align="center" wrap="nowrap">
                <Image
                  src={data.iconPath}
                  alt=""
                  w={48}
                  h={48}
                  radius="md"
                  flex="none"
                />
                <Stack gap={6}>
                  <Group gap="xs">
                    <FileButton
                      accept={ICON_FILE_ACCEPT}
                      onChange={(file) => file && upload.mutate(file)}
                    >
                      {(props) => (
                        <Button
                          {...props}
                          size="xs"
                          variant="default"
                          disabled={change.isPending}
                          loading={upload.isPending}
                          leftSection={<IconPhotoUp size={14} stroke={1.8} />}
                        >
                          {t('appIcon.upload')}
                        </Button>
                      )}
                    </FileButton>
                    {data.iconSource === 'shortcut' ? (
                      <Button
                        size="xs"
                        variant="subtle"
                        color="gray"
                        disabled={busy}
                        leftSection={<IconTrash size={14} stroke={1.8} />}
                        onClick={() => change.mutate('clearIcon')}
                      >
                        {t('common.remove')}
                      </Button>
                    ) : null}
                  </Group>
                  <Text size="xs" c="dimmed">
                    {t('appShortcut.pictureHint')}
                  </Text>
                </Stack>
              </Group>
            </Row>
          </>
        ) : null}
      </GroupCard>
    </Section>
  );
}
