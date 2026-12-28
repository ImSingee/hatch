/** The page an App's icon on a phone's home screen opens: on or off, its
 * address and its picture. */
import { effect, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Avatar,
  Button,
  IconCopy,
  IconExternalLink,
  IconRefresh,
  IconUpload,
  If,
  List,
  ListItem,
  Row,
  Stack,
  Switch,
  Text,
  Toast,
} from '@hatch/ui';
import { MAX_APP_PICTURE_BYTES } from '../core/app-manage';
import type {
  AppManage,
  AppShortcut,
  ShortcutChange,
} from '../core/app-manage';
import { errorText, isCancelled } from './context';
import { copier } from './copy';
import type { ManagedApp } from './managed-app';
import { pickedPicture, pictureFailed } from './picture';
import { createPicture } from './picture-state';
import { createRead } from './read';
import { ReadPart } from './ReadPart';
import { RowButtons } from './RowButtons';

type Work = ShortcutChange | 'upload';

export function AppShortcutPart(props: {
  managed: ManagedApp;
  app: () => AppManage;
}) {
  const { ctx, requests } = props.managed;
  const { id } = untracked(props.app);
  const copyText = copier(ctx.host);
  const read = createRead(ctx, (stop) => requests.shortcut(id, stop));
  // Refreshed with the page: the App's icon is its picture too.
  let first = true;
  effect(() => {
    props.app();
    if (!first) void untracked(read.follow);
    first = false;
  });
  const picture = createPicture(
    () => read.value()?.picture ?? null,
    requests.shortcutPicture,
  );
  const busy = signal<Work | null>(null);
  const run = async (
    what: Work,
    work: () => Promise<AppShortcut | null>,
    done: string | null,
    failed: (error: unknown) => void,
  ) => {
    if (untracked(busy)) return;
    busy.set(what);
    try {
      const answer = await work();
      if (!answer) return;
      read.put(answer);
      if (done) Toast.success(done);
    } catch (error) {
      if (isCancelled(error)) return;
      failed(error);
      // Changed elsewhere, perhaps.
      void read.follow();
    } finally {
      busy.set(null);
    }
  };
  const change = (what: ShortcutChange, done: string | null = null) =>
    run(
      what,
      () => requests.changeShortcut(id, what),
      done,
      (error) => Toast.error(t('appDetails.home.failed'), errorText(error)),
    );
  const turn = async (on: boolean) => {
    if (on) await change('enable');
    else if (
      await AlertDialog.confirm({
        title: t('appDetails.home.offTitle'),
        description: t('appDetails.home.offDescription'),
        confirmLabel: t('appDetails.home.off'),
        destructive: true,
      })
    )
      await change('disable');
  };
  const rotate = async () => {
    if (
      await AlertDialog.confirm({
        title: t('appDetails.home.rotateTitle'),
        description: t('appDetails.home.rotateDescription'),
        confirmLabel: t('appDetails.home.rotate'),
        destructive: true,
      })
    )
      await change('rotate', t('appDetails.home.rotated'));
  };
  const upload = () =>
    run(
      'upload',
      async () => {
        const picked = await pickedPicture(MAX_APP_PICTURE_BYTES);
        return picked ? requests.setShortcutPicture(id, picked) : null;
      },
      t('appDetails.home.pictureChanged'),
      (error) =>
        pictureFailed(
          t('appDetails.home.pictureFailed'),
          t('appDetails.home.pictureHint'),
          error,
        ),
    );
  const open = (url: string) =>
    // In the browser, also from an app: that is what adds the icon.
    void ctx.host.openUrl(url).catch((error: unknown) => {
      if (!isCancelled(error))
        Toast.error(t('appDetails.home.openFailed'), errorText(error));
    });
  return (
    // An App that lost its page keeps this while its address is on, so that
    // it can be turned off here.
    <If when={props.app().hasPage || read.value()?.on === true}>
      <ReadPart
        title={t('appDetails.home.title')}
        description={t('appDetails.home.description')}
        read={read}
        failedTitle={t('appDetails.home.loadFailed')}
      >
        {(shortcut) => (
          <>
            <List>
              <ListItem
                title={t('appDetails.home.on')}
                control={
                  <Switch
                    label={t('appDetails.home.on')}
                    labelHidden
                    checked={
                      busy() === 'enable' ||
                      (busy() !== 'disable' && shortcut().on)
                    }
                    disabled={busy() !== null}
                    onChange={(on) => void turn(on)}
                  />
                }
              />
              <If when={shortcut().url}>
                {(url) => (
                  <ListItem
                    title={t('appDetails.home.address')}
                    description={url()}
                    wrap
                    control={
                      <RowButtons
                        items={[
                          ...(copyText
                            ? [
                                {
                                  icon: IconCopy,
                                  label: t('appDetails.home.copy'),
                                  onPress: () => copyText(url()),
                                },
                              ]
                            : []),
                          {
                            icon: IconExternalLink,
                            label: t('appDetails.home.open'),
                            onPress: () => open(url()),
                          },
                        ]}
                      />
                    }
                  />
                )}
              </If>
            </List>
            <If when={shortcut().url}>
              <Stack gap="lg" align="stretch">
                <Stack gap="sm">
                  <Text size="sm" tone="muted">
                    {t('appDetails.home.addressHint')}
                  </Text>
                  <Button
                    size="sm"
                    label={t('appDetails.home.rotate')}
                    icon={IconRefresh}
                    loading={busy() === 'rotate'}
                    disabled={busy() !== null}
                    onPress={() => void rotate()}
                  />
                </Stack>
                <Row gap="md" align="center">
                  <Avatar
                    name={props.app().name}
                    src={picture() ?? undefined}
                    colorKey={id}
                    shape="tile"
                    size="lg"
                    decorative
                  />
                  <Stack gap="sm" grow>
                    <Row gap="sm" wrap>
                      <Button
                        size="sm"
                        label={t('appDetails.home.picture')}
                        icon={IconUpload}
                        loading={busy() === 'upload'}
                        disabled={busy() !== null}
                        onPress={() => void upload()}
                      />
                      <If when={shortcut().ownPicture}>
                        <Button
                          size="sm"
                          label={t('appDetails.home.pictureRemove')}
                          kind="subtle"
                          loading={busy() === 'clearPicture'}
                          disabled={busy() !== null}
                          onPress={() =>
                            void change(
                              'clearPicture',
                              t('appDetails.home.pictureRemoved'),
                            )
                          }
                        />
                      </If>
                    </Row>
                    <Text size="sm" tone="muted">
                      {t('appDetails.home.pictureHint')}
                    </Text>
                  </Stack>
                </Row>
              </Stack>
            </If>
          </>
        )}
      </ReadPart>
    </If>
  );
}
