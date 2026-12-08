/**
 * An App's details, as the Mobile app's App page shows them: its icon,
 * name and description, whether it is pinned, Open, its status and dates,
 * and a link to manage it on the web (its data, schedules, webhooks, API
 * and deployments). Reached from a Desk pin and from the Apps list.
 */
import { cleanup, locale } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Avatar,
  Badge,
  Button,
  EmptyState,
  IconAlertTriangle,
  IconExternalLink,
  IconPlayerPlay,
  If,
  List,
  ListItem,
  Page,
  Row,
  Section,
  Skeleton,
  Stack,
  Text,
  Toast,
  signal,
} from '@hatch/ui';
import type { AppSummary } from '../core/apps';
import type { Ctx } from './context';
import { errorText, isCancelled } from './context';

/** An App's status in words. */
export function appStatusText(status: string): string {
  switch (status) {
    case 'draft':
      return t('appDetails.status.draft');
    case 'building':
      return t('appDetails.status.building');
    case 'deployed':
      return t('appDetails.status.deployed');
    case 'failed':
      return t('appDetails.status.failed');
    case 'archived':
      return t('appDetails.status.archived');
    default:
      return status;
  }
}

export function AppDetails(props: {
  ctx: Ctx;
  appId: string;
  /** Opens the App, where the screen that pushed this page opens Apps. */
  onOpen: (app: AppSummary) => void;
}) {
  const { ctx } = props;
  const controller = new AbortController();
  cleanup(() => controller.abort());
  const app = signal<AppSummary | null>(null);
  const failed = signal<unknown>(null);
  const pinned = signal(false);
  const icon = signal<string | null>(null);

  const read = () => {
    failed.set(null);
    ctx.instance.app(props.appId, controller.signal).then(
      (found) => {
        app.set(found);
        if (found.iconPath)
          ctx.instance
            .appIcon(found.iconPath, 128, controller.signal)
            .then(icon.set, () => undefined);
      },
      (error) => {
        if (!isCancelled(error)) failed.set(error);
      },
    );
    // Without the pins, the page shows no Pinned mark.
    ctx.instance.listPins(controller.signal).then(
      (pins) => pinned.set(pins.some((pin) => pin.appId === props.appId)),
      () => undefined,
    );
  };
  read();

  const when = (iso: string) =>
    iso
      ? new Intl.DateTimeFormat(locale(), {
          dateStyle: 'medium',
          timeStyle: 'short',
        }).format(new Date(iso))
      : '';

  const manage = (current: AppSummary) =>
    void ctx.host
      .openUrl(
        `${ctx.instance.origin}/app/${encodeURIComponent(current.slug)}/manage`,
      )
      .catch((error) => {
        if (!isCancelled(error))
          Toast.error(t('appDetails.manageFailed'), errorText(error));
      });

  return (
    <Page title={app()?.name ?? t('appDetails.title')} width="narrow">
      <If
        when={app()}
        else={
          failed() ? (
            <EmptyState
              icon={IconAlertTriangle}
              title={t('appDetails.loadFailed')}
              description={errorText(failed())}
              action={{ label: t('app.retry'), onPress: read }}
            />
          ) : (
            <Skeleton lines={4} />
          )
        }
      >
        {(current) => (
          <Stack gap="xl" align="stretch">
            <Row gap="md" align="center">
              <Avatar
                name={current().name}
                src={icon() ?? undefined}
                colorKey={current().id}
                shape="tile"
                size="xl"
                decorative
              />
              <Stack gap="xs" grow>
                <Text size="lg" weight="strong">
                  {current().name}
                </Text>
                <Text size="sm" tone="muted">
                  {current().description || t('appDetails.noDescription')}
                </Text>
                <If when={pinned()}>
                  <Row gap="xs">
                    <Badge label={t('appDetails.pinned')} tone="accent" />
                  </Row>
                </If>
              </Stack>
            </Row>
            <Button
              label={t('apps.open')}
              icon={IconPlayerPlay}
              kind="primary"
              disabled={!current().live}
              onPress={() => props.onOpen(current())}
            />
            <Section title={t('appDetails.atAGlance')}>
              <List>
                <ListItem
                  title={t('appDetails.statusTitle')}
                  value={appStatusText(current().status)}
                />
                <ListItem
                  title={t('appDetails.updated')}
                  value={when(current().updatedAt)}
                />
                <ListItem
                  title={t('appDetails.created')}
                  value={when(current().createdAt)}
                />
              </List>
            </Section>
            <Section title={t('appDetails.manage')}>
              <List>
                <ListItem
                  icon={IconExternalLink}
                  title={t('appDetails.manageOnWeb')}
                  description={t('appDetails.manageDescription')}
                  onPress={() => manage(current())}
                />
              </List>
            </Section>
            <Text size="sm" tone="muted" mono selectable>
              {`${current().slug} · ${current().id}`}
            </Text>
          </Stack>
        )}
      </If>
    </Page>
  );
}
