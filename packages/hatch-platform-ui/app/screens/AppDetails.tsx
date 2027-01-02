/**
 * An App's page: its icon, name and description, Open, its address and icon,
 * its page for a phone's home screen, its theme, backend, database and files,
 * and pinning, archiving and deleting it. Its data, schedules, tasks, webhook,
 * AI and grants are pages of their own (`AppPart.tsx`). The rest of the web's
 * management page (its API and deployments) is a link there.
 * Reached from a Desk pin, from the Apps list and by `/app/<slug>/manage`.
 * Open works for an App with nothing deployed too: Apps then says why it does
 * not run.
 */
import { Text as BaseText, View, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  IconAlertTriangle,
  IconArchive,
  IconButton,
  IconDownload,
  IconHistory,
  IconPin,
  IconPlayerPlay,
  IconRefresh,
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
} from '@hatch/ui';
import { DrawnAvatar, deskPhone } from '@hatch/ui/surfaces';
import type { JSX } from 'nsh';
import { managePath } from '../core/links';
import type { AppPartPlace } from '../core/links';
import type { AppSummary } from '../core/apps';
import type { DeskChange } from '../core/desk';
import { ApplicationSection } from './Application';
import {
  AppBackendPart,
  AppDataTablesPart,
  AppDatabasePart,
  AppStoragePart,
} from './app-backend';
import { AppFacts, AppIcon, appStatusText } from './app-basics';
import { AppHomeActions } from './app-home-actions';
import { AppPartsList } from './app-parts-list';
import { AppShortcutPart } from './app-shortcut';
import { AppThemeSection } from './AppTheme';
import { CompatibilityNote } from './CompatibilityNote';
import type { Ctx } from './context';
import { errorText, exactTime } from './context';
import { createAppDetails } from './app-details-state';
import { RetryNote } from './RetryNote';

/** The App whose details show: by its id, or by its slug from a link, as
 * `GetApp` takes either. */
export type DetailsTarget = { appId: string; slug: string };

/** The page of a part of them. */
export type PartTarget = DetailsTarget & AppPartPlace;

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
  const {
    app,
    busy,
    failed,
    icon,
    managed,
    pin,
    pinCount,
    pinned,
    pins,
    read,
    refresh,
    archive,
    remove,
    save,
    agent,
    themed,
  } = createAppDetails(props);
  ctx.showsAt(() => ({
    path: managePath(app()?.slug ?? props.slug),
    of: `details:${props.appId}`,
  }));
  return (
    <Page
      title={app()?.name ?? t('appDetails.title')}
      // The App's icon and name are its heading there.
      hideTitle={deskPhone && app() !== null}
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
            {/* No title above it on a phone: its own room under the bar. */}
            <View class={deskPhone ? 'pt-4' : ''}>
              <Row gap="md" align="center">
                <DrawnAvatar
                  name={current().name}
                  src={icon() ?? undefined}
                  colorKey={current().id}
                  shape="tile"
                  size={deskPhone ? '3xl' : 'xl'}
                  decorative
                />
                <Stack gap="xs" grow>
                  {deskPhone ? (
                    <BaseText
                      // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
                      role="header"
                      accessibilityLevel={1}
                      maxFontSizeMultiplier={1.6}
                      class="line-clamp-3 text-ios-title-1 font-heading text-foreground"
                    >
                      {current().name}
                    </BaseText>
                  ) : (
                    <Text size="lg" weight="strong">
                      {current().name}
                    </Text>
                  )}
                  <Text size="sm" tone="muted">
                    {current().description || t('appDetails.noDescription')}
                  </Text>
                  {/* An archived App's too: no list shows it, and only this page
                    can take it off. */}
                  <If when={pinned() || deskPhone}>
                    <Row gap="xs" wrap>
                      {deskPhone ? (
                        <Badge
                          label={appStatusText(current().status)}
                          tone={current().live ? 'success' : 'neutral'}
                          dot
                        />
                      ) : null}
                      <If when={pinned()}>
                        <Badge label={t('appDetails.pinned')} tone="accent" />
                      </If>
                    </Row>
                  </If>
                </Stack>
              </Row>
            </View>
            <ActionRow>
              <If when={current().hasPage || !current().live}>
                <Button
                  label={t('apps.open')}
                  icon={IconPlayerPlay}
                  kind="primary"
                  size={deskPhone ? 'lg' : undefined}
                  fullWidth={deskPhone}
                  disabled={current().status === 'archived'}
                  onPress={() => props.onOpen(current())}
                />
              </If>
              <Button
                label={t('appDetails.editWithAgent')}
                icon={IconSparkles}
                fullWidth={deskPhone}
                onPress={agent}
              />
            </ActionRow>
            <If when={failed()}>
              {(error) => (
                <RetryNote
                  title={t('appDetails.refreshFailed')}
                  description={errorText(error())}
                  onRetry={() => void refresh()}
                />
              )}
            </If>
            <If when={current().test}>
              {(test) => (
                <Card padding="md">
                  <Stack gap="xs">
                    <Text weight="strong">{t('web.testApp.title')}</Text>
                    <Text size="sm">
                      {t('web.testApp.body', {
                        name: test().name,
                        time: exactTime(test().expiresAt),
                      })}
                    </Text>
                  </Stack>
                </Card>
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
            <AppPartsList
              managed={managed}
              app={current}
              onTasks={props.onTasks}
              onOpen={(part) =>
                props.onPart({
                  appId: untracked(current).id,
                  slug: untracked(current).slug,
                  part,
                })
              }
            />
            {ctx.host.standalone ? (
              <ApplicationSection host={ctx.host.standalone} app={current()} />
            ) : null}
            <If when={save !== null && current().hasSource}>
              <Section title={t('appDetails.download')}>
                <List>
                  <ListItem
                    icon={IconDownload}
                    title={t('appDetails.downloadSource')}
                    description={t('appDetails.downloadSourceDescription')}
                    onPress={() => save?.(current(), 'source')}
                  />
                  <ListItem
                    icon={IconHistory}
                    title={t('appDetails.downloadRepo')}
                    description={t('appDetails.downloadRepoDescription')}
                    onPress={() => save?.(current(), 'repo')}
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

/** What is done with the App: one under the other on a phone, each as wide
 * as the page. */
function ActionRow(props: { children: JSX.Element }) {
  return deskPhone ? (
    <Stack gap="sm" align="stretch">
      {props.children}
    </Stack>
  ) : (
    <Row gap="sm" wrap>
      {props.children}
    </Row>
  );
}
