import { Badge, Button, Group, Stack, Table, Text } from '@mantine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { IconDeviceMobileCog } from '@tabler/icons-react';
import { toast } from 'sonner';
import { useErrorText, useI18n, type PlainTranslationKey } from '~i18n';
import { formatRelativeTime } from '~lib/format';
import { appNativeGrantsQueryPrefix } from '~queries/app-native-grants';
import {
  grantNativeCapabilityFn,
  revokeNativeCapabilityFn,
  type NativeGrantView,
  type NativeGrantsView,
} from '~server/app-native-grants';
import { SectionHeader } from './section-header';

/** Display names of the catalog's capabilities; ids stay as they are. */
const CAPABILITY_LABELS: Record<string, PlainTranslationKey> = {
  'background-task': 'ops.native.capability.backgroundTask',
  'menu-bar': 'ops.native.capability.menuBar',
  'live-activity': 'ops.native.capability.liveActivity',
  media: 'ops.native.capability.media',
  fullscreen: 'ops.native.capability.fullscreen',
  widget: 'ops.native.capability.widget',
  shortcut: 'ops.native.capability.shortcut',
  'device-http': 'ops.native.capability.deviceHttp',
  siri: 'ops.native.capability.siri',
  alarm: 'ops.native.capability.alarm',
  health: 'ops.native.capability.health',
};

const STATE_LABELS: Record<NativeGrantView['state'], PlainTranslationKey> = {
  granted: 'ops.native.state.granted',
  ungranted: 'ops.native.state.ungranted',
  lapsed: 'ops.native.state.lapsed',
  undeclared: 'ops.native.state.undeclared',
};

const STATE_COLORS: Record<NativeGrantView['state'], string> = {
  granted: 'green',
  ungranted: 'gray',
  lapsed: 'orange',
  undeclared: 'orange',
};

/** Params as one line: `types: sleep, steps; capture: camera`. */
function paramText(params: Record<string, string[]>): string {
  return Object.entries(params)
    .map(([name, values]) => `${name}: ${values.join(', ')}`)
    .join('; ');
}

/** Whether the grant covers less than the live deployment declares. */
function grantsLess(entry: NativeGrantView): boolean {
  if (!entry.grant || !entry.declared) return false;
  return Object.entries(entry.declaredParams).some(([name, values]) =>
    values.some(
      (value) => !entry.grant?.effectiveParams[name]?.includes(value),
    ),
  );
}

function CapabilityRow({
  appId,
  entry,
}: {
  appId: string;
  entry: NativeGrantView;
}) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const label = CAPABILITY_LABELS[entry.capability];
  const name = label ? t(label) : entry.capability;
  const change = useMutation({
    mutationFn: (action: 'grant' | 'revoke') =>
      action === 'grant'
        ? grantNativeCapabilityFn({
            data: { id: appId, capability: entry.capability },
          })
        : revokeNativeCapabilityFn({
            data: { id: appId, capability: entry.capability },
          }),
    onSuccess: (_view: NativeGrantsView, action) => {
      // Refetch rather than write this answer: changes to other rows can
      // finish out of order, and an older list would undo theirs.
      void qc.invalidateQueries({
        queryKey: appNativeGrantsQueryPrefix(appId),
      });
      toast.success(
        action === 'grant'
          ? t('ops.native.granted', { capability: name })
          : t('ops.native.revoked', { capability: name }),
      );
    },
    // A failure is toasted, translated, by the app-wide mutation handler.
  });
  const grantedBy = entry.grant
    ? entry.grant.grantedBy === 'agent'
      ? t('ops.native.grantedByAgent')
      : (entry.grant.grantedByName ?? t('ops.native.grantedByDeletedUser'))
    : null;

  const params = paramText(
    entry.declared ? entry.declaredParams : (entry.grant?.params ?? {}),
  );

  return (
    <Table.Tr>
      <Table.Td style={{ verticalAlign: 'top' }}>
        <Stack gap={2}>
          <Group gap={6}>
            <Text size="sm" fw={600}>
              {name}
            </Text>
            <Badge
              size="xs"
              variant="light"
              radius="sm"
              color={STATE_COLORS[entry.state]}
            >
              {t(STATE_LABELS[entry.state])}
            </Badge>
            {entry.sensitive ? (
              <Badge size="xs" variant="light" color="red" radius="sm">
                {t('ops.native.sensitive')}
              </Badge>
            ) : null}
          </Group>
          <Text size="xs" c="dimmed" ff="monospace">
            {params ? `${entry.capability} · ${params}` : entry.capability}
          </Text>
          {entry.grant && grantedBy ? (
            <Text size="xs" c="dimmed">
              {t('ops.native.grantedBy', {
                who: grantedBy,
                when: formatRelativeTime(entry.grant.grantedAt, locale),
              })}
            </Text>
          ) : null}
          {entry.state === 'lapsed' ? (
            <Text size="xs" c="orange">
              {t('ops.native.lapsedGrant')}{' '}
              <Text span ff="monospace" inherit>
                {paramText(entry.grant?.params ?? {})}
              </Text>
            </Text>
          ) : grantsLess(entry) ? (
            <Text size="xs" c="orange">
              {t('ops.native.partialGrant')}{' '}
              <Text span ff="monospace" inherit>
                {paramText(entry.grant?.effectiveParams ?? {}) || '—'}
              </Text>
            </Text>
          ) : null}
        </Stack>
      </Table.Td>
      <Table.Td style={{ verticalAlign: 'top', width: 1 }}>
        <Group gap={6} justify="flex-end" wrap="nowrap">
          {entry.declared &&
          (!entry.grant || entry.state === 'lapsed' || grantsLess(entry)) ? (
            <Button
              size="compact-xs"
              variant="light"
              loading={change.isPending && change.variables === 'grant'}
              disabled={change.isPending}
              onClick={() => change.mutate('grant')}
              aria-label={t('ops.native.grantLabel', { capability: name })}
            >
              {entry.grant ? t('ops.native.grantAll') : t('ops.native.grant')}
            </Button>
          ) : null}
          {entry.grant ? (
            <Button
              size="compact-xs"
              variant="subtle"
              color="red"
              loading={change.isPending && change.variables === 'revoke'}
              disabled={change.isPending}
              onClick={() => change.mutate('revoke')}
              aria-label={t('ops.native.revokeLabel', { capability: name })}
            >
              {t('ops.native.revoke')}
            </Button>
          ) : null}
        </Group>
      </Table.Td>
    </Table.Tr>
  );
}

/**
 * Whether the App's page shows the native capabilities section: when the
 * grants list has entries (also for a web App that keeps grants from a
 * native deployment), or when the read failed for an App whose live
 * deployment runs a native frontend or declares `app.native`. A web App that
 * never declared any shows nothing, not an error.
 */
export function nativeSectionShown(
  view: NativeGrantsView | null | undefined,
  readFailed: boolean,
  app: { runtime?: string; native?: readonly unknown[] } | null | undefined,
): boolean {
  if (view?.capabilities.length) return true;
  return (
    readFailed && (app?.runtime === 'native' || Boolean(app?.native?.length))
  );
}

/** Native capabilities the App declares, and which of them are granted. */
export function NativeSection({
  appId,
  view,
}: {
  appId: string;
  view: NativeGrantsView;
}) {
  const { t } = useI18n();
  const granted = view.capabilities.filter(
    (entry) => entry.state === 'granted',
  ).length;
  return (
    <Stack gap="sm">
      <SectionHeader
        icon={<IconDeviceMobileCog size={16} stroke={1.8} />}
        title={t('ops.native.title')}
        meta={
          <Text size="xs" c="dimmed">
            {t('ops.native.summary', {
              granted,
              count: view.capabilities.filter((entry) => entry.declared).length,
            })}
          </Text>
        }
      />
      <Text size="xs" c="dimmed">
        {t('ops.native.description')}
      </Text>
      <Table withTableBorder verticalSpacing={6}>
        <Table.Tbody>
          {view.capabilities.map((entry) => (
            <CapabilityRow key={entry.capability} appId={appId} entry={entry} />
          ))}
        </Table.Tbody>
      </Table>
    </Stack>
  );
}

/**
 * The grants could not be read, with a way to retry: the whole section, or
 * (`withTitle` false) a line under a list kept from an earlier read.
 */
export function NativeSectionError({
  error,
  retrying,
  onRetry,
  withTitle = true,
}: {
  error: Error;
  retrying: boolean;
  onRetry: () => void;
  withTitle?: boolean;
}) {
  const { t } = useI18n();
  const errorText = useErrorText();
  return (
    <Stack gap="sm" mt={withTitle ? 0 : 'sm'}>
      {withTitle ? (
        <SectionHeader
          icon={<IconDeviceMobileCog size={16} stroke={1.8} />}
          title={t('ops.native.title')}
        />
      ) : null}
      <Group gap="sm" justify="space-between" wrap="nowrap">
        <Text size="sm" c="red" role="alert">
          {t('ops.native.loadFailed', {
            message: errorText(error, 'error.generic'),
          })}
        </Text>
        <Button
          size="compact-xs"
          variant="light"
          loading={retrying}
          onClick={onRetry}
        >
          {t('common.retry')}
        </Button>
      </Group>
    </Stack>
  );
}
