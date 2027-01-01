/** Settings, Builder: the Builders of the instance, and the deployments of
 * every App that have not finished. */
import { signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  IconX,
  If,
  List,
  ListItem,
  Section,
  Stack,
  Text,
  Toast,
} from '@hatch/ui';
import { managePath } from '../core/links';
import { canCancel } from '../core/status';
import type { BuilderOverview, QueuedDeployment } from '../core/status';
import type { Ctx } from './context';
import { BuilderGroups } from './desk/StatusPages';
import { agoText, errorText, isCancelled } from './context';
import { deploymentBadge } from './deployment-words';
import { OnDesk } from './OnDesk';
import { createRead } from './read';
import { ReadPage } from './ReadPage';

/** As often as the web's page reads it: more while something builds. */
const READ_AGAIN_MS = 10_000;
const READ_BUSY_MS = 3000;

const whereText = (entry: QueuedDeployment) =>
  entry.builderId
    ? t('builder.onBuilder', { id: entry.builderId })
    : entry.build === 'local'
      ? t('builder.local')
      : t('builder.onAny');

export function Builder(props: { ctx: Ctx }) {
  const { ctx } = props;
  const read = createRead(ctx, (stop) => ctx.instance.builderOverview(stop), {
    every: (now) =>
      now && now.queue.length > 0 ? READ_BUSY_MS : READ_AGAIN_MS,
  });
  /** The deployments being canceled. */
  const canceling = signal<readonly string[]>([]);
  const cancel = (entry: QueuedDeployment) => {
    if (untracked(canceling).includes(entry.id)) return;
    canceling.set([...untracked(canceling), entry.id]);
    ctx.instance
      .cancelDeployment(entry.appId, entry.id)
      .then(
        () => Toast.success(t('builder.canceled'), entry.appName),
        (error: unknown) => {
          if (!isCancelled(error))
            Toast.error(t('builder.cancelFailed'), errorText(error));
        },
      )
      .then(read.follow)
      .finally(() =>
        canceling.set(untracked(canceling).filter((id) => id !== entry.id)),
      );
  };
  return (
    <ReadPage
      title={t('builder.title')}
      description={t('builder.description')}
      read={read}
      failedTitle={t('builder.loadFailed')}
    >
      {(overview) => (
        <OnDesk
          desk={() => (
            <BuilderGroups
              ctx={ctx}
              overview={overview}
              canceling={(id) => canceling().includes(id)}
              onCancel={cancel}
            />
          )}
          else={() => (
            <>
              <Section title={t('builder.builders')}>
                <Builders overview={overview} />
              </Section>
              <Section
                title={t('builder.queue')}
                description={t('builder.queueDescription')}
              >
                <List
                  items={overview().queue}
                  getKey={(entry) => entry.id}
                  empty={t('builder.queueEmpty')}
                  renderItem={(entry) => (
                    <ListItem
                      avatar={{
                        name: entry().appName,
                        shape: 'tile',
                        colorKey: entry().appId,
                      }}
                      title={entry().appName}
                      // The message last: it can be long, and is cut first.
                      description={[
                        agoText(entry().createdAt),
                        whereText(entry()),
                        entry().commit.slice(0, 7),
                        entry().message.split('\n')[0],
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                      wrap
                      value={
                        entry().position === null
                          ? undefined
                          : `#${entry().position}`
                      }
                      badge={deploymentBadge(entry().status)}
                      onPress={() =>
                        ctx.openHere(
                          managePath(entry().appSlug, {
                            part: 'deployment-activity',
                            item: entry().id,
                          }),
                        )
                      }
                      actions={
                        canCancel(entry().status)
                          ? [
                              {
                                label: t('builder.cancel', {
                                  name: entry().appName,
                                }),
                                icon: IconX,
                                disabled: canceling().includes(entry().id),
                                onPress: () => cancel(entry()),
                              },
                            ]
                          : []
                      }
                    />
                  )}
                />
                <If when={overview().more}>
                  <Text size="sm" tone="muted">
                    {t('builder.queueMore', { count: overview().queue.length })}
                  </Text>
                </If>
              </Section>
            </>
          )}
        />
      )}
    </ReadPage>
  );
}

function Builders(props: { overview: () => BuilderOverview }) {
  const { overview } = props;
  return (
    <If
      when={overview().configured}
      else={
        <List>
          <ListItem
            title={t('builder.notConfigured')}
            description={t('builder.notConfiguredDescription')}
          />
        </List>
      }
    >
      <Stack gap="sm" align="stretch">
        <If when={!overview().builders.some((builder) => builder.online)}>
          <Text size="sm" tone="warning">
            {t('builder.offline')}
          </Text>
        </If>
        <If when={overview().builders.length > 0}>
          <List
            items={overview().builders}
            getKey={(builder) => builder.id}
            renderItem={(builder) => (
              <ListItem
                title={builder().id}
                description={[
                  t('builder.slots', {
                    running: builder().running,
                    concurrency: builder().concurrency,
                  }),
                  t('builder.seen', { when: agoText(builder().lastSeenAt) }),
                ].join(' · ')}
                wrap
                badge={
                  builder().online
                    ? {
                        label: t('builder.online'),
                        tone: 'success',
                        dot: true,
                      }
                    : { label: t('builder.offlineBadge'), dot: true }
                }
              />
            )}
          />
        </If>
      </Stack>
    </If>
  );
}
