/** The Apps an App works with, and the kinds of notifications it sends. */
import { untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Badge,
  Button,
  Card,
  Each,
  EmptyState,
  IconApps,
  IconBell,
  If,
  List,
  ListItem,
  Row,
  Section,
  Stack,
  Text,
} from '@hatch/ui';
import { manageRequests } from '../core/app-manage';
import { ACCESS_KINDS } from '../core/app-parts';
import type { AccessKind, AppLink } from '../core/app-parts';
import type { DetailsTarget } from './AppDetails';
import type { Ctx } from './context';
import { openWebPage } from './manage';
import { createRead } from './read';
import { ReadPage } from './ReadPage';

const KIND: Record<AccessKind, () => string> = {
  rpc: () => t('appReach.rpc'),
  read: () => t('appReach.read'),
  write: () => t('appReach.write'),
  tasks: () => t('appReach.tasks'),
  webhook: () => t('appReach.webhook'),
};

function problemText(problem: NonNullable<AppLink['problem']>): string {
  switch (problem) {
    case 'missing':
      return t('appReach.missing');
    case 'archived':
      return t('appReach.archived');
    case 'undeployed':
      return t('appReach.undeployed');
  }
}

const createAppRead = (ctx: Ctx, appId: string) =>
  createRead(ctx, (stop) => manageRequests(ctx.instance).read(appId, stop));

export function AppReach(props: {
  ctx: Ctx;
  appId: string;
  onApp: (app: DetailsTarget) => void;
}) {
  const { ctx, appId } = props;
  const app = createAppRead(ctx, appId);
  const part = (title: () => string, links: () => AppLink[]) => (
    <If when={links().length > 0}>
      <Section title={title()}>
        <Stack gap="md" align="stretch">
          <Each of={links()} key={({ id, alias }) => `${id} ${alias ?? ''}`}>
            {(link) => <LinkCard link={link} onApp={props.onApp} />}
          </Each>
        </Stack>
      </Section>
    </If>
  );
  return (
    <ReadPage
      title={t('appReach.title')}
      description={t('appReach.description')}
      read={app}
      failedTitle={t('appReach.loadFailed')}
    >
      {(current) => (
        <If
          when={current().parts.access}
          else={<EmptyState icon={IconApps} title={t('appReach.none')} />}
        >
          {(access) => (
            <>
              {part(
                () => t('appReach.outgoing'),
                () => access().outgoing,
              )}
              {part(
                () => t('appReach.incoming'),
                () => access().incoming,
              )}
            </>
          )}
        </If>
      )}
    </ReadPage>
  );
}

function LinkCard(props: {
  link: () => AppLink;
  onApp: (app: DetailsTarget) => void;
}) {
  const { link } = props;
  const lines = () =>
    ACCESS_KINDS.map((kind) => ({
      kind,
      items: link().items[kind],
    })).filter(({ items }) => items.length > 0);
  return (
    <Card padding="md">
      <Stack gap="sm" align="stretch">
        <Row gap="sm" justify="between" wrap>
          <Row gap="sm" wrap>
            <Text weight="strong">{link().name ?? link().id}</Text>
            <If when={link().alias}>
              {(alias) => (
                <Text size="sm" tone="muted">
                  {t('appReach.alias', { alias: alias() })}
                </Text>
              )}
            </If>
            <If when={link().problem}>
              {(problem) => (
                <Badge label={problemText(problem())} tone="danger" />
              )}
            </If>
          </Row>
          <If when={link().slug}>
            {(slug) => (
              <Button
                size="sm"
                label={t('appReach.open')}
                onPress={() =>
                  props.onApp({ appId: untracked(link).id, slug: slug() })
                }
              />
            )}
          </If>
        </Row>
        <Each of={lines()} key={({ kind }) => kind}>
          {(line) => (
            <Text size="sm">
              {t('appReach.line', {
                kind: KIND[line().kind](),
                items: line()
                  .items.map(({ name, there }) =>
                    // Of an App that does not run the instance names none.
                    there || link().problem !== null
                      ? name
                      : t('appReach.gone', { name }),
                  )
                  .join(', '),
              })}
            </Text>
          )}
        </Each>
      </Stack>
    </Card>
  );
}

export function AppNotificationKinds(props: { ctx: Ctx; appId: string }) {
  const { ctx, appId } = props;
  const app = createAppRead(ctx, appId);
  return (
    <ReadPage
      title={t('appNotifications.title')}
      description={t('appNotifications.description')}
      read={app}
      failedTitle={t('appNotifications.loadFailed')}
    >
      {(current) => (
        <If
          when={current().parts.notifications}
          else={
            <EmptyState icon={IconBell} title={t('appNotifications.none')} />
          }
        >
          {(notifications) => (
            <Stack gap="lg" align="stretch">
              <If when={notifications().kinds.length > 0}>
                <List
                  items={notifications().kinds}
                  getKey={({ kind }) => kind}
                  renderItem={(kind) => (
                    <ListItem
                      title={kind().name}
                      description={[kind().kind, kind().description]
                        .filter((part) => part)
                        .join(' · ')}
                      wrap
                    />
                  )}
                />
              </If>
              <If when={notifications().accepts}>
                <Text>{t('appNotifications.accepts')}</Text>
              </If>
              <Row>
                <Button
                  label={t('appNotifications.settings')}
                  onPress={() => openWebPage(ctx, '/settings/notifications')}
                />
              </Row>
            </Stack>
          )}
        </If>
      )}
    </ReadPage>
  );
}
