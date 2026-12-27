/** Settings, About: the source the instance was built from. */
import { appInfo, cleanup, signal } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Button,
  Card,
  If,
  List,
  ListItem,
  Row,
  Section,
  Stack,
  Text,
} from '@hatch/ui';
import { browser } from '../host/browser';
import type { Ctx } from './context';
import { exactTime } from './context';
import { createRead } from './read';
import { ReadPage } from './ReadPage';

export function AboutHatch(props: { ctx: Ctx }) {
  const { ctx } = props;
  const read = createRead(ctx, (stop) => ctx.instance.serverBuild(stop));
  /** This page is of an earlier build than the instance has now. */
  const outdated = signal(false);
  let left = false;
  cleanup(() => {
    left = true;
  });
  void browser?.isOutdated().then((is) => {
    if (!left) outdated.set(is);
  });
  return (
    <ReadPage
      title={t('about.title')}
      description={t('about.description')}
      read={read}
      failedTitle={t('about.loadFailed')}
    >
      {(build) => (
        <>
          <If when={outdated()}>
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
            <Text mono selectable>
              {build().commit ?? t('me.unknown')}
            </Text>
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
