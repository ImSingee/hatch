/** What starts a task besides the user: its schedules, and the address
 * others call. */
import { signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Button,
  Card,
  Dialog,
  Each,
  IconBolt,
  IconClock,
  IconCopy,
  IconKey,
  IconPlayerPlay,
  If,
  List,
  ListItem,
  Row,
  Section,
  Stack,
  Text,
  Toast,
} from '@hatch/ui';
import type { AppSummary } from '../core/apps';
import type { AppTask } from '../core/tasks';
import { browser } from '../host/browser';
import { errorText, exactTime } from './context';
import type { Ctx } from './context';

function copy(text: string) {
  browser?.copy(text).then(
    () => Toast.success(t('tasks.webhook.copied')),
    () => Toast.error(t('tasks.webhook.copyFailed')),
  );
}

export function TaskTriggers(props: {
  ctx: Ctx;
  app: () => AppSummary;
  task: () => AppTask | null;
}) {
  const { ctx, app, task } = props;
  const schedules = () => task()?.schedules ?? [];
  const address = () => {
    const path = task()?.webhookPath ?? null;
    return path === null ? null : ctx.instance.origin + path;
  };
  /** The address with the secret just made: it is kept here alone. */
  const secretAddress = signal<string | null>(null);
  const making = signal(false);
  const makeSecret = async () => {
    const { id, name } = untracked(app);
    const to = untracked(address);
    if (to === null || untracked(making)) return;
    if (
      !(await AlertDialog.confirm({
        title: t('tasks.webhook.newSecretTitle'),
        description: t('tasks.webhook.newSecretDescription', { app: name }),
        confirmLabel: t('tasks.webhook.newSecret'),
        destructive: true,
      }))
    )
      return;
    making.set(true);
    try {
      const secret = await ctx.instance.newWebhookSecret(id);
      secretAddress.set(`${to}?secret=${encodeURIComponent(secret)}`);
    } catch (error) {
      Toast.error(t('tasks.webhook.newSecretFailed'), errorText(error));
    } finally {
      making.set(false);
    }
  };
  return (
    <>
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
          <If when={address() === null}>
            <ListItem
              icon={IconBolt}
              title={t('tasks.trigger.webhook')}
              description={t('tasks.webhook.off')}
              wrap
            />
          </If>
        </List>
        <If when={address()}>
          {(to) => (
            <Card padding="md">
              <Stack gap="sm" align="stretch">
                <Text weight="strong">{t('tasks.trigger.webhook')}</Text>
                <Text size="sm" mono selectable>
                  {to()}
                </Text>
                <Text size="sm" tone="muted">
                  {t('tasks.webhook.note')}
                </Text>
                <Row gap="sm" wrap>
                  {browser ? (
                    <Button
                      size="sm"
                      icon={IconCopy}
                      label={t('tasks.webhook.copy')}
                      onPress={() => copy(to())}
                    />
                  ) : null}
                  <Button
                    size="sm"
                    icon={IconKey}
                    label={t('tasks.webhook.newSecret')}
                    loading={making()}
                    onPress={() => void makeSecret()}
                  />
                </Row>
              </Stack>
            </Card>
          )}
        </If>
      </Section>
      <Dialog
        open={secretAddress() !== null}
        onOpenChange={(open) => {
          if (!open) secretAddress.set(null);
        }}
        locked
        title={t('tasks.webhook.secretTitle')}
        description={t('tasks.webhook.secretDescription')}
        actions={
          <>
            {browser ? (
              <Button
                icon={IconCopy}
                label={t('tasks.webhook.copy')}
                onPress={() => copy(untracked(secretAddress) ?? '')}
              />
            ) : null}
            <Button
              kind="primary"
              label={t('tasks.webhook.done')}
              onPress={() => secretAddress.set(null)}
            />
          </>
        }
      >
        <Text mono selectable>
          {secretAddress() ?? ''}
        </Text>
      </Dialog>
    </>
  );
}
