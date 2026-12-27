/** Settings, About: the source the instance was built from. */
import { appInfo } from 'nsh';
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
} from '@hatch/ui';
import { browser } from '../host/browser';
import type { Ctx } from './context';
import { exactTime } from './context';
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
    </ReadPage>
  );
}
