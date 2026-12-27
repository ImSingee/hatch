/** What starts a task besides the user: its schedules, and the address
 * others call. */
import { t } from 'nsh/i18n';
import {
  Each,
  IconBolt,
  IconClock,
  IconPlayerPlay,
  If,
  List,
  ListItem,
  Section,
} from '@hatch/ui';
import type { AppSummary } from '../core/apps';
import type { AppTask } from '../core/tasks';
import { exactTime } from './context';
import type { Ctx } from './context';
import { WebhookAddress } from './webhook-address';

export function TaskTriggers(props: {
  ctx: Ctx;
  app: () => AppSummary;
  task: () => AppTask | null;
}) {
  const { ctx, app, task } = props;
  const schedules = () => task()?.schedules ?? [];
  const path = () => task()?.webhookPath ?? null;
  return (
    <Section title={t('tasks.triggers')}>
      <List>
        <ListItem
          icon={IconPlayerPlay}
          title={t('tasks.trigger.manual')}
          description={t('tasks.manualNote')}
          wrap
        />
        <If
          when={schedules().length > 0}
          else={
            <ListItem
              icon={IconClock}
              title={t('tasks.trigger.cron')}
              description={t('tasks.noSchedules')}
              wrap
            />
          }
        >
          <Each of={schedules()} key={(job) => job.name}>
            {(job) => (
              <ListItem
                icon={IconClock}
                title={job().name}
                description={[
                  job().schedule,
                  job().nextRun
                    ? t('tasks.nextRun', { when: exactTime(job().nextRun!) })
                    : t('tasks.notScheduled'),
                ].join(' · ')}
                wrap
              />
            )}
          </Each>
        </If>
        <If when={path() === null}>
          <ListItem
            icon={IconBolt}
            title={t('tasks.trigger.webhook')}
            description={t('tasks.webhook.off')}
            wrap
          />
        </If>
      </List>
      <If when={path()}>
        {(to) => (
          <WebhookAddress
            ctx={ctx}
            app={app}
            title={t('tasks.trigger.webhook')}
            path={to()}
            note={t('tasks.webhook.note')}
          />
        )}
      </If>
    </Section>
  );
}
