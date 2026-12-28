/**
 * An App's page: its icon, name and description, Open, its address and icon,
 * its page for a phone's home screen, its theme, backend, database and files,
 * its tasks, and pinning, archiving and deleting it. The rest of the web's
 * management page (its data, schedules, webhooks, API and deployments) is a link there.
 * Reached from a Desk pin, from the Apps list and by `/app/<slug>/manage`.
 * Open works for an App with nothing deployed too: Apps then says why it does
 * not run.
 */
import { cleanup, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  IconAlertTriangle,
  IconArchive,
  IconButton,
  IconDownload,
  IconExternalLink,
  IconHistory,
  IconListCheck,
  IconPin,
  IconPlayerPlay,
  IconRefresh,
  IconSettings,
  IconSparkles,
  IconTrash,
  If,
  List,
  ListItem,
  Menu,
  Page,
  Row,
  Section,
  Skeleton,
  Stack,
  Text,
  Toast,
} from '@hatch/ui';
import { UnsettledError, manageRequests } from '../core/app-manage';
import type { AppManage, Compatibility } from '../core/app-manage';
import type { AppSummary } from '../core/apps';
import type { DeskChange } from '../core/desk';
import { UiError } from '../core/errors';
import { ApplicationSection } from './Application';
import {
  AppBackendPart,
  AppDataTablesPart,
  AppDatabasePart,
  AppStoragePart,
} from './app-backend';
import { AppFacts, AppIcon } from './app-basics';
import { AppHomeActions } from './app-home-actions';
import { AppShortcutPart } from './app-shortcut';
import { AppThemeSection } from './AppTheme';
import type { Ctx } from './context';
import { DataTables } from './DataTables';
import { errorText, isCancelled } from './context';
import { openManage } from './manage';
import { changeErrorText } from './managed-app';
import type { ManagedApp } from './managed-app';
import { createPicture } from './picture-state';
import { createRead } from './read';
import { RetryNote } from './RetryNote';

/** The App whose details show: by its id, or by its slug from a link, as
 * `GetApp` takes either. */
export type DetailsTarget = { appId: string; slug: string };

/** A page of its own under the details. */
export type AppPart = 'data-tables';
export type PartTarget = DetailsTarget & { part: AppPart };

const isGone = (error: unknown) =>
  error instanceof UiError && error.code === 'not_found';

export function AppDetails(props: {
  ctx: Ctx;
  appId: string;
  slug: string;
  /** Opens the App, where the screen that pushed this page opens Apps. */
  onOpen: (app: AppSummary) => void;
  /** Goes on to one of its pages. */
  onPart: (target: PartTarget) => void;
  /** The App was deleted: the page has nothing to show any more. */
  onGone: () => void;
  /** Hears what the instance's events say of the Apps and the pins. */
  onChanged: (listener: (what: DeskChange) => void) => () => void;
  /** Shows its tasks. */
  onTasks: () => void;
}) {
  const { ctx } = props;
  const requests = manageRequests(ctx.instance);
  /** Its id once read: its slug may change. */
  const id = signal(untracked(() => props.appId));
  const read = createRead(ctx, async (stop) => {
    const found = await requests.read(untracked(id), stop);
    id.set(found.id);
    return found;
  });
  const pins = createRead(ctx, requests.pinned);
  const busy = signal<string | null>(null);
  /** Nothing once the App is gone, as when it was deleted elsewhere. While
   * this page deletes it, the answer decides. */
  const app = () =>
    isGone(read.failed()) && busy() === null ? null : read.value();
  cleanup(
    props.onChanged((what) => {
      if (what === 'pins' || what === 'all') void pins.follow();
      if (what === 'apps' || what === 'all') void read.follow();
    }),
  );
  ctx.showsAt(() => ({
    path: `/app/${encodeURIComponent(app()?.slug ?? props.slug)}/manage`,
    of: `details:${props.appId}`,
  }));
  /** The page may be asked for by slug (a link): the pins have the id the App
   * answered with. */
  const pinCount = () => pins.value()?.get(id()) ?? 0;
  const pinned = () => pinCount() > 0;
  const icon = createPicture(
    () => app()?.iconPath ?? null,
    (path, stop) => ctx.instance.appIcon(path, 128, stop),
  );
  const refresh = async () => {
    void pins.follow();
    await read.refresh();
  };
  const managed: ManagedApp = {
    ctx,
    requests,
    busy,
    async changed() {
      await read.follow();
      const now = untracked(app);
      if (now) ctx.appChanged(now);
    },
  };
  const failed = () => (read.asked() ? null : read.failed());

  /** One change of the menu's, with what to say of it. */
  const act = async (failedTitle: string, work: () => Promise<void>) => {
    if (untracked(busy)) return;
    busy.set('menu');
    try {
      await work();
    } catch (error) {
      if (error instanceof UnsettledError)
        Toast.show({
          title: t('appDetails.unsettledTitle'),
          description: changeErrorText(error),
          tone: 'warning',
        });
      else if (!isCancelled(error)) Toast.error(failedTitle, errorText(error));
      void read.follow();
    } finally {
      busy.set(null);
    }
  };
  const pin = (current: AppManage) => {
    const on = !untracked(pinned);
    return act(t('appDetails.pinFailed'), async () => {
      if (on) await requests.pin(current.id);
      else await requests.unpin(current.id);
      await pins.follow();
      ctx.appChanged(current);
      Toast.success(on ? t('appDetails.pinDone') : t('appDetails.unpinDone'));
    });
  };
  const archive = (current: AppManage) => {
    const archived = current.status !== 'archived';
    return act(
      archived ? t('appDetails.archiveFailed') : t('appDetails.restoreFailed'),
      async () => {
        const complete = await requests.archive(current.id, archived);
        ctx.appChanged(current, archived);
        await read.follow();
        if (!complete)
          Toast.show({
            title: archived
              ? t('appDetails.archivePartlyTitle')
              : t('appDetails.restorePartlyTitle'),
            description: archived
              ? t('appDetails.archivePartly')
              : t('appDetails.restorePartly'),
            tone: 'warning',
          });
        else
          Toast.success(
            archived
              ? t('appDetails.archiveDone')
              : t('appDetails.restoreDone'),
          );
      },
    );
  };
  const remove = async (current: AppManage) => {
    if (
      !(await AlertDialog.confirm({
        title: t('appDetails.deleteTitle', { name: current.name }),
        description: t('appDetails.deleteDescription'),
        confirmLabel: t('appDetails.delete'),
        destructive: true,
      }))
    )
      return;
    await act(t('appDetails.deleteFailed'), async () => {
      const complete = await requests.remove(current.id);
      ctx.appChanged(current, true);
      const title = t('appDetails.deleted', { name: current.name });
      if (complete) Toast.success(title);
      else
        Toast.show({
          title,
          description: t('appDetails.deletePartly'),
          tone: 'warning',
        });
      props.onGone();
    });
  };

  const { download } = ctx.host;
  const save = (current: AppSummary, mode: 'source' | 'repo') =>
    void download?.(
      `${ctx.instance.origin}/api/app/${encodeURIComponent(current.id)}/download?mode=${mode}`,
    ).catch((error) => {
      if (!isCancelled(error))
        Toast.error(t('appDetails.downloadFailed'), errorText(error));
    });
  const agent = () => {
    const current = untracked(app);
    if (current) ctx.openHere(`/agent?appId=${encodeURIComponent(current.id)}`);
  };
  /** Only an App the host draws takes a theme, and only while it can run. */
  const themed = (current: AppManage) =>
    ctx.host.themeChanged !== undefined &&
    current.runtime === 'native' &&
    current.status !== 'archived' &&
    current.compatibility?.supported !== false;

  return (
    <Page
      title={app()?.name ?? t('appDetails.title')}
      width="narrow"
      onRefresh={refresh}
      actions={
        <Row gap="xs">
          <IconButton
            icon={IconRefresh}
            label={t('appDetails.refresh')}
            disabled={read.asked()}
            onPress={() => void refresh()}
          />
          <If when={app()}>
            {(current) => (
              <Menu
                label={t('appDetails.more')}
                items={[
                  {
                    label:
                      pinCount() > 1
                        ? t('apps.unpinAll', { count: pinCount() })
                        : pinned()
                          ? t('appDetails.unpin')
                          : t('appDetails.pin'),
                    icon: IconPin,
                    // Which of the two is not known before the pins are read.
                    disabled: busy() !== null || pins.value() === null,
                    onSelect: () => void pin(current()),
                  },
                  {
                    label:
                      current().status === 'archived'
                        ? t('appDetails.restore')
                        : t('appDetails.archive'),
                    icon: IconArchive,
                    disabled: busy() !== null,
                    onSelect: () => void archive(current()),
                  },
                  'separator',
                  {
                    label: t('appDetails.delete'),
                    icon: IconTrash,
                    destructive: true,
                    disabled: busy() !== null,
                    onSelect: () => void remove(current()),
                  },
                ]}
              />
            )}
          </If>
        </Row>
      }
    >
      <If
        when={app()}
        else={
          failed() !== null ? (
            <Stack gap="xl" align="stretch">
              <EmptyState
                icon={IconAlertTriangle}
                title={t('appDetails.loadFailed')}
                description={errorText(failed())}
                action={{
                  label: t('app.retry'),
                  onPress: () => void refresh(),
                }}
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
                {/* An archived App's too: no list shows it, and only this page
                    can take it off. */}
                <If when={pinned()}>
                  <Row gap="xs">
                    <Badge label={t('appDetails.pinned')} tone="accent" />
                  </Row>
                </If>
              </Stack>
            </Row>
            <Row gap="sm" wrap>
              <If when={current().hasPage || !current().live}>
                <Button
                  label={t('apps.open')}
                  icon={IconPlayerPlay}
                  kind="primary"
                  disabled={current().status === 'archived'}
                  onPress={() => props.onOpen(current())}
                />
              </If>
              <Button
                label={t('appDetails.editWithAgent')}
                icon={IconSparkles}
                onPress={agent}
              />
            </Row>
            <If when={failed()}>
              {(error) => (
                <RetryNote
                  title={t('appDetails.refreshFailed')}
                  description={errorText(error())}
                  onRetry={() => void refresh()}
                />
              )}
            </If>
            <If when={current().compatibility}>
              {(compatibility) => (
                <CompatibilityNote of={compatibility} onAgent={agent} />
              )}
            </If>
            <AppFacts managed={managed} app={current} />
            <AppIcon managed={managed} app={current} icon={icon} />
            <AppShortcutPart managed={managed} app={current} />
            {ctx.host.actions ? (
              <AppHomeActions host={ctx.host.actions} app={current} />
            ) : null}
            <If when={themed(current())}>
              <AppThemeSection ctx={ctx} app={current()} />
            </If>
            <If when={current().backend}>
              {(backend) => (
                <AppBackendPart
                  managed={managed}
                  app={current}
                  backend={backend}
                />
              )}
            </If>
            <If
              when={current().database.on || current().database.name !== null}
            >
              <AppDatabasePart managed={managed} app={current} />
            </If>
            <If
              when={
                current().dataTables.on || current().dataTables.name !== null
              }
            >
              <AppDataTablesPart
                managed={managed}
                app={current}
                onOpen={() =>
                  props.onPart({
                    appId: current().id,
                    slug: current().slug,
                    part: 'data-tables',
                  })
                }
              />
            </If>
            <If when={current().storage}>
              <AppStoragePart />
            </If>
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
                  onPress={() => openManage(ctx, current().slug)}
                />
              </List>
            </Section>
            {ctx.host.standalone ? (
              <ApplicationSection host={ctx.host.standalone} app={current()} />
            ) : null}
            <If when={download !== null && current().hasSource}>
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
            </If>
          </Stack>
        )}
      </If>
    </Page>
  );
}

/** The page of one `AppPart`. */
export function AppPartPage(props: { ctx: Ctx; target: PartTarget }) {
  const { appId, slug, part } = untracked(() => props.target);
  switch (part) {
    case 'data-tables':
      return <DataTables ctx={props.ctx} appId={appId} slug={slug} />;
  }
}

/** Why the App's version does not run on this platform, or soon may not. */
function CompatibilityNote(props: {
  of: () => Compatibility;
  onAgent: () => void;
}) {
  const kind = () => {
    const { supported, isLatest, version, latest } = props.of();
    if (version > latest) return 'platform';
    if (!supported) return 'app';
    return isLatest ? null : 'available';
  };
  const words = () => {
    const { version, latest, minimum } = props.of();
    switch (kind()) {
      case 'platform':
        return {
          title: t('appDetails.compatibility.platformTitle'),
          text: t('appDetails.compatibility.platform', { version, latest }),
        };
      case 'app':
        return {
          title: t('appDetails.compatibility.appTitle'),
          text: t('appDetails.compatibility.app', { version, minimum }),
        };
      default:
        return {
          title: t('appDetails.compatibility.availableTitle'),
          text: t('appDetails.compatibility.available', { version, latest }),
        };
    }
  };
  return (
    <If when={kind() !== null}>
      <Card padding="md">
        <Row gap="sm" justify="between" wrap>
          <Stack gap="xs" grow>
            <Text
              weight="strong"
              tone={kind() === 'available' ? undefined : 'danger'}
            >
              {words().title}
            </Text>
            <Text size="sm">{words().text}</Text>
          </Stack>
          <If when={kind() !== 'platform'}>
            <Button
              label={t('appDetails.compatibility.agent')}
              onPress={props.onAgent}
            />
          </If>
        </Row>
      </Card>
    </If>
  );
}
