/** What else an App has, on its page: a row each, which opens its page. */
import { t } from 'nsh/i18n';
import {
  Each,
  IconApps,
  IconBell,
  IconChecklist,
  IconCode,
  IconClock,
  IconDeviceMobile,
  IconExternalLink,
  IconFileText,
  IconKey,
  IconLink,
  IconRocket,
  IconSettings,
  IconSparkles,
  List,
  ListItem,
  Section,
} from '@hatch/ui';
import type { IconData } from '@hatch/ui';
import type { AppManage } from '../core/app-manage';
import { appPartRequests } from '../core/app-parts';
import type { AppPart } from './AppDetails';
import type { ManagedApp } from './managed-app';
import { openManage, openWebPage } from './manage';
import { numberText } from './provider-parts';
import { createRead } from './read';

type PartRow = {
  id: string;
  icon: IconData;
  title: string;
  value?: string;
  description?: string;
  disabled?: boolean;
  onPress: () => void;
};

export function AppPartsList(props: {
  managed: ManagedApp;
  app: () => AppManage;
  onOpen: (part: AppPart) => void;
}) {
  const { ctx } = props.managed;
  const { app } = props;
  // Not of the App's own answer: what was granted stays when the live
  // version declares it no longer.
  const grants = createRead(
    ctx,
    appPartRequests(ctx.instance, app().id).capabilities,
  );
  const rows = (): PartRow[] => {
    const { parts, slug, status } = app();
    const part = (
      id: AppPart,
      icon: IconData,
      title: string,
      value?: string,
    ): PartRow => ({ id, icon, title, value, onPress: () => props.onOpen(id) });
    const count = (many: number) => numberText(many);
    const capabilities = grants.value();
    const native =
      capabilities === null ? parts.native : capabilities.length > 0;
    const archived = status === 'archived';
    return [
      part(
        'deployments',
        IconRocket,
        t('appDeployments.title'),
        count(app().releases.length),
      ),
      parts.jobs?.length
        ? part(
            'schedules',
            IconClock,
            t('appJobs.title'),
            count(parts.jobs.length),
          )
        : null,
      parts.tasks
        ? {
            id: 'tasks',
            icon: IconChecklist,
            title: t('appDetails.tasks'),
            value: count(parts.tasks),
            onPress: () =>
              openWebPage(ctx, `/app/${encodeURIComponent(slug)}/tasks`),
          }
        : null,
      parts.webhook ? part('webhook', IconLink, t('appWebhook.title')) : null,
      parts.keys === null
        ? null
        : {
            ...part('kv', IconKey, t('appKeys.title'), count(parts.keys)),
            // The instance answers for none of an archived App's.
            ...(archived
              ? { disabled: true, description: t('appKeys.archived') }
              : {}),
          },
      parts.aiRoles
        ? part(
            'ai',
            IconSparkles,
            t('appAi.title'),
            count(parts.aiRoles.length),
          )
        : null,
      parts.notifications
        ? part(
            'notifications',
            IconBell,
            t('appNotifications.title'),
            count(parts.notifications.kinds.length),
          )
        : null,
      native
        ? part(
            'native-capabilities',
            IconDeviceMobile,
            t('capabilities.title'),
            capabilities
              ? t('capabilities.summary', {
                  granted: count(
                    capabilities.filter(({ state }) => state === 'granted')
                      .length,
                  ),
                  all: count(capabilities.length),
                })
              : undefined,
          )
        : null,
      parts.access
        ? part(
            'app-access',
            IconApps,
            t('appReach.title'),
            count(
              new Set(
                [...parts.access.outgoing, ...parts.access.incoming].map(
                  ({ id }) => id,
                ),
              ).size,
            ),
          )
        : null,
      parts.api
        ? {
            ...part('api', IconCode, t('appApi.title')),
            // Nobody can call it either.
            ...(archived
              ? { disabled: true, description: t('appApi.archived') }
              : {}),
          }
        : null,
      parts.docs && !archived
        ? part('docs', IconFileText, t('appDocs.title'), count(parts.docs))
        : null,
      {
        id: 'web',
        icon: ctx.host.apps?.openPage ? IconSettings : IconExternalLink,
        title: t('appDetails.manageOnWeb'),
        description: t('appDetails.manageDescription'),
        onPress: () => openManage(ctx, slug),
      },
    ].filter((row): row is PartRow => row !== null);
  };
  return (
    <Section title={t('appDetails.manage')}>
      <List>
        <Each of={rows()} key={(row) => row.id}>
          {(row) => (
            <ListItem
              icon={row().icon}
              title={row().title}
              value={row().value}
              description={row().description}
              disabled={row().disabled}
              onPress={() => row().onPress()}
            />
          )}
        </Each>
      </List>
    </Section>
  );
}
