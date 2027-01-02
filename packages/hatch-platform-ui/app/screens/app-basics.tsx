/** An App's address, id and icon on its management page. */
import { signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Avatar,
  Button,
  IconCopy,
  IconPencil,
  IconUpload,
  If,
  List,
  ListItem,
  Row,
  Section,
  Stack,
  Text,
  Toast,
} from '@hatch/ui';
import { deskPhone } from '@hatch/ui/surfaces';
import {
  MAX_APP_PICTURE_BYTES,
  SLUG_MAX_LENGTH,
  isSlug,
} from '../core/app-manage';
import type { AppManage } from '../core/app-manage';
import { appPath } from '../core/apps';
import { UiError } from '../core/errors';
import { AskText } from './AskText';
import { exactTime, isCancelled } from './context';
import { copier } from './copy';
import { changeErrorText } from './managed-app';
import type { ManagedApp } from './managed-app';
import { pickedPicture, pictureFailed } from './picture';
import { RowButtons } from './RowButtons';

/** An App's status in words. */
export function appStatusText(status: string): string {
  switch (status) {
    case 'draft':
      return t('appDetails.status.draft');
    case 'building':
      return t('appDetails.status.building');
    case 'deployed':
      return t('appDetails.status.deployed');
    case 'failed':
      return t('appDetails.status.failed');
    case 'archived':
      return t('appDetails.status.archived');
    default:
      return status;
  }
}

export function AppFacts(props: { managed: ManagedApp; app: () => AppManage }) {
  const { app } = props;
  const renaming = signal(false);
  const { ctx, requests, changed } = untracked(() => props.managed);
  const copyText = copier(ctx.host);
  const copy = (label: string, text: () => string) =>
    copyText
      ? [{ icon: IconCopy, label, onPress: () => copyText(text()) }]
      : [];
  const { origin } = ctx.instance;
  const rename = async (slug: string) => {
    if (slug === untracked(app).slug) return;
    // Also after a failure: it may have changed all the same.
    await requests.rename(untracked(app).id, slug).finally(changed);
    Toast.success(t('appDetails.address.changed'));
  };
  return (
    <Section title={t('appDetails.atAGlance')}>
      <List>
        <ListItem
          title={t('appDetails.statusTitle')}
          value={appStatusText(app().status)}
        />
        <ListItem
          title={t('appDetails.address.title')}
          description={appPath(app().slug, '')}
          wrap
          control={
            <RowButtons
              items={[
                ...copy(
                  t('appDetails.address.copy'),
                  () => origin + appPath(app().slug, ''),
                ),
                {
                  icon: IconPencil,
                  label: t('appDetails.address.change'),
                  onPress: () => renaming.set(true),
                },
              ]}
            />
          }
        />
        <ListItem
          title={t('appDetails.id')}
          description={app().id}
          control={
            <RowButtons items={copy(t('appDetails.copyId'), () => app().id)} />
          }
        />
        <If when={app().updatedAt}>
          {(at) => (
            <ListItem title={t('appDetails.updated')} value={exactTime(at())} />
          )}
        </If>
        <If when={app().createdAt}>
          {(at) => (
            <ListItem title={t('appDetails.created')} value={exactTime(at())} />
          )}
        </If>
      </List>
      <AskText
        open={renaming()}
        onClose={() => renaming.set(false)}
        title={t('appDetails.address.change')}
        description={t('appDetails.address.description')}
        label={t('appDetails.address.title')}
        hint={t('appDetails.address.hint')}
        initial={app().slug}
        maxLength={SLUG_MAX_LENGTH}
        problem={(slug) =>
          isSlug(slug) ? undefined : t('appDetails.address.invalid')
        }
        ready={isSlug}
        action={t('appDetails.address.save')}
        onAnswer={rename}
        failure={(error) =>
          error instanceof UiError && error.code === 'conflict'
            ? t('appDetails.address.taken')
            : changeErrorText(error)
        }
      />
    </Section>
  );
}

/** Uploading an icon or removing it; making one is the Agent's. */
export function AppIcon(props: {
  managed: ManagedApp;
  app: () => AppManage;
  icon: () => string | null;
}) {
  const { managed, app } = props;
  const change = async (
    what: 'upload' | 'remove',
    work: () => Promise<boolean>,
  ) => {
    if (managed.busy()) return;
    managed.busy.set(`icon:${what}`);
    try {
      if (!(await work())) return;
      await managed.changed();
      Toast.success(
        what === 'upload'
          ? t('appDetails.icon.changed')
          : t('appDetails.icon.removed'),
      );
    } catch (error) {
      // Changed all the same, or elsewhere.
      void managed.changed();
      if (!isCancelled(error))
        pictureFailed(
          t('appDetails.icon.failed'),
          t('appDetails.icon.hint'),
          error,
        );
    } finally {
      managed.busy.set(null);
    }
  };
  const upload = () =>
    change('upload', async () => {
      const picture = await pickedPicture(MAX_APP_PICTURE_BYTES);
      if (!picture) return false;
      await managed.requests.setIcon(untracked(app).id, picture);
      return true;
    });
  const remove = () =>
    change('remove', async () => {
      await managed.requests.clearIcon(untracked(app).id);
      return true;
    });
  return (
    <Section title={t('appDetails.icon.title')}>
      <Row gap="md" align={deskPhone ? 'start' : 'center'}>
        <Avatar
          name={app().name}
          src={props.icon() ?? undefined}
          colorKey={app().id}
          shape="tile"
          size="lg"
          decorative
        />
        <Stack gap="sm" grow>
          <Row gap="sm" wrap>
            <Button
              label={
                app().iconPath
                  ? t('appDetails.icon.replace')
                  : t('appDetails.icon.upload')
              }
              icon={IconUpload}
              loading={managed.busy() === 'icon:upload'}
              disabled={managed.busy() !== null}
              onPress={() => void upload()}
            />
            <If when={app().iconPath}>
              <Button
                label={t('appDetails.icon.remove')}
                kind={deskPhone ? 'default' : 'subtle'}
                loading={managed.busy() === 'icon:remove'}
                disabled={managed.busy() !== null}
                onPress={() => void remove()}
              />
            </If>
          </Row>
          <Text size="sm" tone="muted">
            {t('appDetails.icon.hint')}
          </Text>
        </Stack>
      </Row>
    </Section>
  );
}
