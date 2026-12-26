/**
 * What the user of this device allowed Apps to use here, and taking it back
 * (`hatch.host.consents.*`). The host keeps it, on this device alone; the
 * instance only names the Apps.
 */
import { cleanup, effect, locale, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Button,
  Dialog,
  Each,
  EmptyState,
  IconAlertTriangle,
  IconShield,
  If,
  List,
  ListItem,
  Page,
  Skeleton,
  Stack,
  Text,
  Toast,
  onScreen,
  signal,
} from '@hatch/ui';
import type { AppSummary } from '../core/apps';
import { oneAtATime } from '../core/promises';
import type { HostConsents } from '../host/api';
import type { HostConsent } from '../host/contract';
import { errorText, isCancelled } from './context';
import type { Ctx } from './context';
import { createIcons } from './icons';
import { RetryNote } from './notification-parts';

/** A capability in the user's words; one this UI does not know (a newer
 * host's) by its id, so it can be taken back all the same. */
function capabilityName(capability: string): string {
  if (capability === 'alarm') return t('me.permissions.alarm');
  if (capability === 'health') return t('me.permissions.health');
  return capability;
}

/** What of the capability was allowed, where the host says it and this UI
 * knows its words. */
function covered({ capability, params }: HostConsent): string[] {
  if (capability !== 'health') return [];
  const types = (values: string[] = []) =>
    values
      .map((type) => {
        const key = `me.permissions.healthTypes.${type}`;
        const name = t(key as 'me.permissions.healthTypes.steps');
        // A newer host's type, by its id.
        return name.endsWith(key) ? type : name;
      })
      .join(t('me.permissions.healthSeparator'));
  const read = types(params?.read);
  const write = types(params?.write);
  return [
    ...(read ? [t('me.permissions.healthRead', { types: read })] : []),
    ...(write ? [t('me.permissions.healthWrite', { types: write })] : []),
  ];
}

function withdrawn(capability: string): string {
  if (capability === 'alarm') return t('me.permissions.withdrawAlarm');
  if (capability === 'health') return t('me.permissions.withdrawHealth');
  return t('me.permissions.withdrawOther');
}

const keyOf = (consent: HostConsent) =>
  JSON.stringify([consent.appId, consent.capability]);

export function Permissions(props: {
  ctx: Pick<Ctx, 'instance'>;
  consents: HostConsents;
}) {
  const { ctx, consents } = props;
  const controller = new AbortController();
  cleanup(() => controller.abort());
  const list = signal<HostConsent[] | null>(null);
  const failed = signal<unknown>(null);
  const apps = signal<ReadonlyMap<string, AppSummary> | null>(null);
  const appsFailed = signal<unknown>(null);
  const withdrawing = signal<string | null>(null);
  /** The one the dialog shows, and still shows while it closes. */
  const opened = signal<HostConsent | null>(null);
  const open = signal(false);
  const icons = createIcons(ctx.instance);
  cleanup(() => icons.dispose());

  const read = oneAtATime(async () => {
    failed.set(null);
    try {
      list.set(await consents.list());
    } catch (error) {
      failed.set(error);
    }
  });
  const readApps = oneAtATime(async () => {
    appsFailed.set(null);
    try {
      const all = await ctx.instance.listApps(controller.signal);
      apps.set(new Map(all.map((app) => [app.id, app])));
      const shown = new Set(untracked(list)?.map((entry) => entry.appId));
      icons.read(all.filter((app) => shown.has(app.id)));
    } catch (error) {
      if (!isCancelled(error)) appsFailed.set(error);
    }
  });
  // Again each time the user comes back to it: an App may have been allowed
  // something in between.
  const shown = onScreen();
  effect(() => {
    if (shown()) untracked(() => void read().then(readApps));
  });

  /** An App is unknown only once the Apps were read, or could not be. */
  const appName = (consent: HostConsent) =>
    apps()?.get(consent.appId)?.name ??
    (apps() || appsFailed() ? t('me.permissions.unknownApp') : '…');

  const withdraw = async (consent: HostConsent) => {
    if (untracked(withdrawing) !== null) return;
    const app = untracked(() => appName(consent));
    const sure = await AlertDialog.confirm({
      title: t('me.permissions.withdrawTitle', {
        app,
        permission: capabilityName(consent.capability),
      }),
      description: withdrawn(consent.capability),
      confirmLabel: t('me.permissions.withdraw'),
      destructive: true,
    });
    // Another user signed in while it asked: their consents are not these.
    if (!sure || controller.signal.aborted) return;
    withdrawing.set(keyOf(consent));
    try {
      if (!(await consents.withdraw(consent)))
        Toast.error(t('me.permissions.withdrawFailed'));
    } catch (error) {
      if (!controller.signal.aborted)
        Toast.error(t('me.permissions.withdrawFailed'), errorText(error));
    } finally {
      await read();
      withdrawing.set(null);
    }
  };

  const description = (consent: HostConsent) => {
    const name = capabilityName(consent.capability);
    if (consent.at === null) return name;
    const date = new Intl.DateTimeFormat(locale(), {
      dateStyle: 'medium',
    }).format(new Date(consent.at));
    return t('me.permissions.allowed', { permission: name, date });
  };

  return (
    <Page title={t('me.permissions.title')} width="narrow">
      <Stack gap="lg" align="stretch">
        <Text size="sm" tone="muted">
          {t('me.permissions.description')}
        </Text>
        <If when={list() ? failed() : null}>
          {(error) => (
            <RetryNote
              title={t('me.permissions.readFailed')}
              description={errorText(error())}
              onRetry={() => void read().then(readApps)}
            />
          )}
        </If>
        <If
          when={list()}
          else={
            failed() ? (
              <EmptyState
                icon={IconAlertTriangle}
                title={t('me.permissions.readFailed')}
                description={errorText(failed())}
                action={{
                  label: t('app.retry'),
                  onPress: () => void read().then(readApps),
                }}
              />
            ) : (
              <Skeleton />
            )
          }
        >
          {(entries) => (
            <If
              when={entries().length > 0}
              else={
                <EmptyState
                  icon={IconShield}
                  title={t('me.permissions.emptyTitle')}
                  description={t('me.permissions.emptyDescription')}
                />
              }
            >
              <List
                items={entries()}
                getKey={keyOf}
                renderItem={(entry) => {
                  const app = () => apps()?.get(entry().appId);
                  const iconPath = () => app()?.iconPath;
                  return (
                    <ListItem
                      avatar={{
                        name: appName(entry()),
                        src: icons.icons()[iconPath() ?? ''] ?? undefined,
                        shape: 'tile',
                        colorKey: entry().appId,
                      }}
                      title={appName(entry())}
                      description={description(entry())}
                      onPress={() => {
                        opened.set(entry());
                        open.set(true);
                      }}
                      control={
                        <Button
                          size="sm"
                          label={t('me.permissions.withdraw')}
                          loading={withdrawing() === keyOf(entry())}
                          onPress={() => void withdraw(entry())}
                        />
                      }
                    />
                  );
                }}
              />
            </If>
          )}
        </If>
        <If when={list()?.length ? appsFailed() : null}>
          {(error) => (
            <RetryNote
              title={t('me.permissions.namesFailed')}
              description={errorText(error())}
              onRetry={() => void readApps()}
            />
          )}
        </If>
      </Stack>
      {/* A row has one line, which the types of health data overflow. */}
      <If when={opened()}>
        {(consent) => (
          <Dialog
            open={open()}
            onOpenChange={(next) => open.set(next)}
            title={appName(consent())}
            description={description(consent())}
          >
            <Stack gap="sm" align="stretch">
              <Each of={covered(consent())}>
                {(line) => <Text>{line()}</Text>}
              </Each>
            </Stack>
          </Dialog>
        )}
      </If>
    </Page>
  );
}
