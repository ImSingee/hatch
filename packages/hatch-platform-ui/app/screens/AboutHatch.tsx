/** Settings, About: the source the instance was built from. */
import { View, appInfo, untracked } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import {
  Button,
  Card,
  IconButton,
  IconCopy,
  If,
  List,
  ListItem,
  Row,
  Section,
  Stack,
  Text,
  Toast,
  Tooltip,
} from '@hatch/ui';
import { browser } from '../host/browser';
import type { Ctx } from './context';
import { exactTime } from './context';
import { GroupCard } from './desk/kit';
import { Words } from './desk/parts';
import { OnDesk } from './OnDesk';
import { createRead } from './read';
import { ReadPage } from './ReadPage';

export function AboutHatch(props: { ctx: Ctx }) {
  const { ctx } = props;
  const read = createRead(ctx, async (stop) => {
    const [build, outdated] = await Promise.all([
      ctx.instance.serverBuild(stop),
      browser?.isOutdated() ?? false,
    ]);
    // `outdated`: this page is of an earlier build than the instance has now.
    return { ...build, outdated };
  });
  const copy = (commit: string) => {
    ctx.host.copy?.(commit).then(
      () => Toast.success(t('about.copied')),
      () => Toast.error(t('about.copyFailed')),
    );
  };
  return (
    <ReadPage
      title={t('about.title')}
      description={t('about.description')}
      read={read}
      failedTitle={t('about.loadFailed')}
    >
      {(build) => (
        <OnDesk
          desk={() => (
            <GroupCard padded>
              <If when={build().outdated}>
                <View class="items-start gap-2.5 rounded-(--radius-lg) bg-warning-tint px-4 py-3.5">
                  <Words strong>{t('web.settings.about.outdatedTitle')}</Words>
                  <Words>{t('app.updatedDescription')}</Words>
                  <Button
                    size="sm"
                    label={t('web.settings.about.reload')}
                    onPress={() => browser?.reload()}
                  />
                </View>
              </If>
              <View class="gap-2.5 pb-3">
                <Words strong>{t('web.settings.about.commit')}</Words>
                <If
                  when={build().commit}
                  else={<Words mono>{t('web.common.unknown')}</Words>}
                >
                  {(commit) => (
                    <Tooltip label={t('web.settings.about.copyCommit')}>
                      <BaseButton
                        class="self-start rounded-(--radius-xs) focus-visible:outline-2 focus-visible:outline-ring"
                        accessibilityLabel={t(
                          'web.settings.about.copyCommitName',
                          {
                            commit: commit(),
                          },
                        )}
                        onPress={() => copy(untracked(commit))}
                      >
                        <Text mono>{commit()}</Text>
                      </BaseButton>
                    </Tooltip>
                  )}
                </If>
              </View>
              <View class="gap-2.5">
                <Words strong>{t('web.settings.about.commitTime')}</Words>
                <Words>{build().commitTime ?? t('web.common.unknown')}</Words>
              </View>
            </GroupCard>
          )}
          else={() => (
            <>
              <If when={build().outdated}>
                <Card padding="md">
                  <Row gap="sm" justify="between" wrap>
                    <Stack gap="xs" grow>
                      <Text weight="strong">{t('app.updatedTitle')}</Text>
                      <Text size="sm" tone="muted">
                        {t('app.updatedDescription')}
                      </Text>
                    </Stack>
                    <Button
                      label={t('app.reload')}
                      onPress={() => browser?.reload()}
                    />
                  </Row>
                </Card>
              </If>
              <Section title={t('about.commit')}>
                <Row gap="sm" align="center" justify="between">
                  {/* On a phone the commit wraps, and the button stays in view. */}
                  <Stack grow>
                    <Text mono selectable>
                      {build().commit ?? t('me.unknown')}
                    </Text>
                  </Stack>
                  <If when={ctx.host.copy ? build().commit : null}>
                    {(commit) => (
                      <IconButton
                        icon={IconCopy}
                        label={t('about.copy')}
                        onPress={() => copy(commit())}
                      />
                    )}
                  </If>
                </Row>
              </Section>
              <List>
                <ListItem
                  title={t('about.commitTime')}
                  value={
                    build().commitTime
                      ? exactTime(build().commitTime as string)
                      : t('me.unknown')
                  }
                />
                <ListItem
                  title={t('me.interfaceVersion')}
                  value={appInfo().version ?? ''}
                />
              </List>
            </>
          )}
        />
      )}
    </ReadPage>
  );
}
