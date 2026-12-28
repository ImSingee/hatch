/**
 * An App's details, as the Mobile app's App page shows them: its icon,
 * name and description, whether it is pinned, Open, its status and dates,
 * its tasks, and a link to manage it on the web (its data, schedules, webhooks, API
 * and deployments), with the App's files to download where the host saves
 * them. Reached from a Desk pin and from the Apps list. Open
 * works for an App with nothing deployed too: Apps then says why it does
 * not run.
 */
import { cleanup, locale, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Avatar,
  Badge,
  Button,
  EmptyState,
  IconAlertTriangle,
  IconButton,
  IconDownload,
  IconExternalLink,
  IconHistory,
  IconListCheck,
  IconPlayerPlay,
  IconPlus,
  IconRefresh,
  IconSettings,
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
import { newestAnswers, oneAtATime } from '../core/promises';
import type { HostAppAction } from '../host/contract';
import { ApplicationSection } from './Application';
import { AppThemeSection } from './AppTheme';
import { shownPins } from '../core/desk';
import type { Ctx } from './context';
import { errorText, isCancelled } from './context';
import { RetryNote } from './RetryNote';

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

/** The App whose details show: by its id, or by its slug from a link, as
 * `GetApp` takes either. */
export type DetailsTarget = { appId: string; slug: string };

export function AppDetails(props: {
  ctx: Ctx;
  appId: string;
  slug: string;
  /** Opens the App, where the screen that pushed this page opens Apps. */
  onOpen: (app: AppSummary) => void;
  /** Shows its tasks. */
  onTasks: () => void;
}) {
  const { ctx } = props;
  const controller = new AbortController();
  cleanup(() => controller.abort());
  const app = signal<AppSummary | null>(null);
  ctx.showsAt(() => ({
    path: `/app/${encodeURIComponent(app()?.slug ?? props.slug)}/manage`,
    of: `details:${props.appId}`,
  }));
  const failed = signal<unknown>(null);
  /** The pinned Apps' ids. The page may be asked for by slug (a link):
   * it compares the id the App answered with. */
  const pinnedIds = signal<readonly string[]>([]);
  const pinned = () => pinnedIds().includes(app()?.id ?? props.appId);
  const icon = signal<string | null>(null);
  const refreshing = signal(false);
  /** The icon shown, so a refresh reads it again only when it changed
   * (or when it could not be read). */
  const iconPath = signal<string | null>(null);
  /** The icon being read, so a refresh does not read it twice and only the
   * latest one's answer shows. */
  const iconReading = signal<string | null>(null);

  /** What the App offers to run from the home screen, as the host reads it. */
  const actions = signal<readonly HostAppAction[]>([]);
  const actionsFailed = signal<unknown>(null);
  const newestActions = newestAnswers(
    async () =>
      (await ctx.host.actions?.list(untracked(app)?.id ?? props.appId)) ?? [],
  );
  /** Reads them again; a failed read keeps what showed. */
  const readActions = () =>
    newestActions().then(
      (offered) => {
        // Null: a later read answered before this one.
        if (!offered) return;
        actions.set(offered);
        actionsFailed.set(null);
      },
      (error) => {
        if (!isCancelled(error)) actionsFailed.set(error);
      },
    );

  /** Reads the App and the pins; a failed read keeps what showed, with a
   * note to try again. */
  const readAll = () => {
    refreshing.set(true);
    failed.set(null);
    const reading = ctx.instance
      // By its id once known: a slug may be renamed on the web.
      .app(untracked(app)?.id ?? props.appId, controller.signal)
      .then(
        (found) => {
          app.set(found);
          void readActions();
          const path = found.iconPath;
          if (!path) {
            iconPath.set(null);
            iconReading.set(null);
            icon.set(null);
          } else if (path !== iconPath() && path !== iconReading()) {
            iconReading.set(path);
            ctx.instance.appIcon(path, 128, controller.signal).then(
              (image) => {
                // An older icon answers after a newer one was asked for.
                if (iconReading() !== path) return;
                iconPath.set(path);
                iconReading.set(null);
                icon.set(image);
              },
              // The next refresh tries again.
              () => {
                if (iconReading() === path) iconReading.set(null);
              },
            );
          }
        },
        (error) => {
          if (!isCancelled(error)) failed.set(error);
        },
      )
      .finally(() => refreshing.set(false));
    // Without the pins, the page shows no Pinned mark.
    ctx.instance.listPins(controller.signal).then(
      (pins) => pinnedIds.set(shownPins(pins).map((pin) => pin.appId)),
      () => undefined,
    );
    return reading;
  };
  /** One at a time: what changed while a read was out shows with the next. */
  const load = oneAtATime(readAll);
  const read = () => {
    if (!refreshing()) void load();
  };
  read();
  // Managed on the web: its name, icon and deployment may have changed.
  cleanup(ctx.onPageLeft(() => void load()));

  const when = (iso: string) =>
    iso
      ? new Intl.DateTimeFormat(locale(), {
          dateStyle: 'medium',
          timeStyle: 'short',
        }).format(new Date(iso))
      : '';

  const manage = (current: AppSummary) =>
    void ctx
      .openUrl(
        `${ctx.instance.origin}/app/${encodeURIComponent(current.slug)}/manage`,
      )
      .catch((error) => {
        if (!isCancelled(error))
          Toast.error(t('appDetails.manageFailed'), errorText(error));
      });

  const pin = async (current: AppSummary, action: HostAppAction) => {
    try {
      // Once the launcher asks, it says the rest itself.
      if (await ctx.host.actions?.pin({ appId: current.id, name: action.name }))
        return;
      // The launcher did not take it, or there is no such action to take.
      await readActions();
      const unread = untracked(actionsFailed);
      if (unread) throw unread;
      if (untracked(actions).some((offered) => offered.name === action.name))
        Toast.error(t('appDetails.addActionRefused'));
      else
        Toast.error(
          t('appDetails.actionGone', {
            app: current.name,
            action: action.title,
          }),
        );
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(t('appDetails.addActionFailed'), errorText(error));
    }
  };

  const { download } = ctx.host;
  const save = (current: AppSummary, mode: 'source' | 'repo') =>
    void download?.(
      `${ctx.instance.origin}/api/app/${encodeURIComponent(current.id)}/download?mode=${mode}`,
    ).catch((error) => {
      if (!isCancelled(error))
        Toast.error(t('appDetails.downloadFailed'), errorText(error));
    });

  return (
    <Page
      title={app()?.name ?? t('appDetails.title')}
      width="narrow"
      onRefresh={load}
      actions={
        <IconButton
          icon={IconRefresh}
          label={t('appDetails.refresh')}
          disabled={refreshing()}
          onPress={read}
        />
      }
    >
      <If
        when={app()}
        else={
          failed() ? (
            <Stack gap="xl" align="stretch">
              <EmptyState
                icon={IconAlertTriangle}
                title={t('appDetails.loadFailed')}
                description={errorText(failed())}
                action={{ label: t('app.retry'), onPress: read }}
              />
              {/* An App that is gone leaves its application behind. */}
              {ctx.host.standalone ? (
                <ApplicationSection
                  host={ctx.host.standalone}
                  app={{ id: props.appId }}
                />
              ) : null}
            </Stack>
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
              onPress={() => props.onOpen(current())}
            />
            <If when={failed()}>
              {(error) => (
                <RetryNote
                  title={t('appDetails.refreshFailed')}
                  description={errorText(error())}
                  onRetry={read}
                />
              )}
            </If>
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
            <If when={actions().length > 0 || actionsFailed() !== null}>
              <Section
                title={t('appDetails.actions')}
                description={t('appDetails.actionsDescription')}
              >
                <If when={actionsFailed()}>
                  {(error) => (
                    <RetryNote
                      title={t('appDetails.actionsFailed')}
                      description={errorText(error())}
                      onRetry={() => void readActions()}
                    />
                  )}
                </If>
                <List
                  items={actions()}
                  getKey={(action) => action.name}
                  renderItem={(action) => (
                    <ListItem
                      icon={IconPlus}
                      title={action().title}
                      description={t('appDetails.addAction')}
                      onPress={() => void pin(current(), action())}
                    />
                  )}
                />
              </Section>
            </If>
            {ctx.host.themeChanged && current().runtime === 'native' ? (
              <AppThemeSection ctx={ctx} app={current()} />
            ) : null}
            <Section title={t('appDetails.manage')}>
              <List>
                <If when={current().hasTasks}>
                  <ListItem
                    icon={IconListCheck}
                    title={t('appDetails.tasks')}
                    description={t('appDetails.tasksDescription')}
                    onPress={props.onTasks}
                  />
                </If>
                <ListItem
                  icon={
                    ctx.host.apps?.openPage ? IconSettings : IconExternalLink
                  }
                  title={t('appDetails.manageOnWeb')}
                  description={t('appDetails.manageDescription')}
                  onPress={() => manage(current())}
                />
              </List>
            </Section>
            {ctx.host.standalone ? (
              <ApplicationSection host={ctx.host.standalone} app={current()} />
            ) : null}
            {download ? (
              <Section title={t('appDetails.download')}>
                <List>
                  <ListItem
                    icon={IconDownload}
                    title={t('appDetails.downloadSource')}
                    description={t('appDetails.downloadSourceDescription')}
                    onPress={() => save(current(), 'source')}
                  />
                  <ListItem
                    icon={IconHistory}
                    title={t('appDetails.downloadRepo')}
                    description={t('appDetails.downloadRepoDescription')}
                    onPress={() => save(current(), 'repo')}
                  />
                </List>
              </Section>
            ) : null}
            <Text size="sm" tone="muted" mono selectable>
              {`${current().slug} · ${current().id}`}
            </Text>
          </Stack>
        )}
      </If>
    </Page>
  );
}
