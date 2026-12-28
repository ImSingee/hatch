/**
 * Push on this device (through the host, `hatch.host.push.*` 1.3) and this
 * device's name on the instance: a part of the notification settings
 * (`DeliverySettings`), and all of them in the application of one App, which
 * gets that App's notifications.
 */
import { cleanup, effect, platform, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Button,
  Card,
  Dialog,
  EmptyState,
  IconBell,
  IconDeviceDesktop,
  IconDeviceMobile,
  If,
  List,
  ListItem,
  Page,
  Row,
  Section,
  Stack,
  Switch,
  Text,
  TextField,
  Toast,
  signal,
} from '@hatch/ui';
import type { PushDevice } from '../core/notifications';
import { mayBeDone } from '../core/errors';
import { oneAtATime } from '../core/promises';
import type { HostPush } from '../host/api';
import type { PushState } from '../host/contract';
import type { Ctx } from './context';
import { errorText, isCancelled } from './context';
import { RetryNote } from './RetryNote';
import type { Read } from './read';

/** The longest device name the instance takes. */
const MAX_NAME = 80;

type SettingsCtx = Pick<Ctx, 'host' | 'instance' | 'showsAt'>;

export function NotificationSettings(props: {
  ctx: SettingsCtx;
  /** Which notifications reach this device. */
  note: string;
}) {
  const push = props.ctx.host.push;
  props.ctx.showsAt(() => '/settings/notifications');
  return (
    <Page title={t('notifications.settings.title')} width="narrow">
      {push ? (
        <PushSettings ctx={props.ctx} push={push} note={props.note} />
      ) : (
        <EmptyState
          icon={IconBell}
          title={pushUnavailable().title}
          description={pushUnavailable().description}
        />
      )}
    </Page>
  );
}

/** What a host without push does instead. */
export const pushUnavailable = () =>
  // A desktop host shows the system's notifications by itself.
  platform.desktop
    ? {
        title: t('notifications.settings.desktopTitle'),
        description: t('notifications.settings.desktopDescription'),
      }
    : {
        title: t('notifications.settings.unavailableTitle'),
        description: t('notifications.settings.unavailableDescription'),
      };

export function PushSettings(props: {
  ctx: SettingsCtx;
  push: HostPush;
  note?: string;
  /** Push was turned on or off here, or this device got another name: the
   * instance has it otherwise now. */
  onChanged?: () => void;
  /** What else the page reads: a later answer may be of this device too, and
   * its Refresh reads all of it. */
  beside?: Pick<Read<unknown>, 'value' | 'asked'>;
}) {
  const { ctx, push } = props;
  const state = signal<PushState | null>(null);
  const stateFailed = signal<unknown>(null);
  /** `null`: not registered; `undefined`: not read yet. */
  const device = signal<PushDevice | null | undefined>(undefined);
  const deviceFailed = signal<unknown>(null);
  const saving = signal(false);
  /** The device being named: another may take its place meanwhile. */
  const renaming = signal<PushDevice | null>(null);
  /** No answer came to a save: the device may have the name already. */
  const unsure = signal(false);
  const name = signal('');
  const controller = new AbortController();
  cleanup(() => controller.abort());

  /** Counts the times push turned off: a device lookup answers only for
   * the stretch with push on that asked it. */
  const offs = signal(0);
  const readDevice = oneAtATime(async () => {
    // A lookup queued while push was on starts only if it still is.
    if (!untracked(state)?.enabled) return;
    const asked = untracked(offs);
    try {
      const found = await ctx.instance.currentDevice(controller.signal);
      if (untracked(offs) !== asked) return;
      device.set(found);
      deviceFailed.set(null);
    } catch (error) {
      if (untracked(offs) === asked && !isCancelled(error))
        deviceFailed.set(error);
    }
  });
  /** Counts the states shown: a read is older than any shown after it
   * began (a change the host reported, or what turning push on answered). */
  const shown = signal(0);
  const show = (next: PushState) => {
    shown.set(untracked(shown) + 1);
    state.set(next);
    stateFailed.set(null);
    if (next.enabled) void readDevice();
    else {
      offs.set(untracked(offs) + 1);
      device.set(undefined);
      deviceFailed.set(null);
      // No device to rename once push is off: the dialog and its draft go.
      renaming.set(null);
      name.set('');
    }
  };
  const readState = oneAtATime(async () => {
    const before = untracked(shown);
    try {
      const next = await push.get();
      if (untracked(shown) === before) show(next);
    } catch (error) {
      if (untracked(shown) === before) stateFailed.set(error);
    }
  });
  void readState();
  const { beside } = props;
  if (beside) {
    let before: unknown = null;
    effect(() => {
      const next = beside.value();
      // The first answer comes with this one's own.
      if (before !== null) untracked(() => void readDevice());
      before = next;
    });
    effect(() => {
      if (beside.asked()) untracked(() => void readState());
    });
  }
  cleanup(
    push.onChanged((next) => {
      show(next);
      props.onChanged?.();
    }),
  );

  const askForSettings = async () => {
    const open = await AlertDialog.confirm({
      title: t('notifications.settings.deniedTitle'),
      description: t('notifications.settings.deniedDescription'),
      confirmLabel: t('notifications.settings.openSettings'),
      cancelLabel: t('notifications.cancel'),
    });
    if (open && !(await push.openSettings().catch(() => false)))
      Toast.error(t('notifications.settings.settingsNotOpened'));
  };

  const toggle = async (enabled: boolean) => {
    if (saving()) return;
    saving.set(true);
    try {
      const result = await push.set(enabled);
      if ('error' in result) {
        switch (result.error.code) {
          case 'permission_denied':
            void askForSettings();
            break;
          case 'registration_failed':
            Toast.error(
              t('notifications.settings.changeFailed'),
              t('notifications.settings.registrationFailed'),
            );
            break;
          case 'unavailable':
            Toast.error(
              t('notifications.settings.changeFailed'),
              t('notifications.settings.unavailableDescription'),
            );
            break;
          default:
            Toast.error(t('notifications.settings.changeFailed'));
        }
        void readState();
        return;
      }
      show(result);
      props.onChanged?.();
    } catch (error) {
      Toast.error(t('notifications.settings.changeFailed'), errorText(error));
      void readState();
    } finally {
      saving.set(false);
    }
  };

  const saveName = async () => {
    const current = renaming();
    const next = name().trim().slice(0, MAX_NAME);
    if (!current || !next || saving()) return;
    if (next === current.name && !unsure()) {
      renaming.set(null);
      return;
    }
    saving.set(true);
    try {
      await ctx.instance.renameDevice(current.id, next, controller.signal);
      renaming.set(null);
      props.onChanged?.();
      await readDevice();
    } catch (error) {
      if (mayBeDone(error)) unsure.set(true);
      if (!isCancelled(error))
        Toast.error(t('notifications.settings.renameFailed'), errorText(error));
    } finally {
      saving.set(false);
    }
  };

  /** Why pushes do not reach this device although push is on. */
  const problem = () => {
    if (!state()?.enabled || deviceFailed()) return null;
    const current = device();
    if (current === undefined) return null;
    if (current === null) return t('notifications.settings.notRegistered');
    if (!current.enabled)
      return current.lastError ?? t('notifications.settings.turnedOff');
    return null;
  };

  return (
    <Stack gap="lg" align="stretch">
      <Section title={t('notifications.settings.push')}>
        <List>
          <ListItem
            icon={IconBell}
            title={t('notifications.settings.pushTitle')}
            description={t('notifications.settings.pushDescription')}
            control={
              <Switch
                label={t('notifications.settings.pushLabel')}
                labelHidden
                checked={state()?.enabled ?? false}
                disabled={saving() || state() === null}
                onChange={(checked) => void toggle(checked)}
              />
            }
          />
        </List>
        <If when={state()?.permission === 'denied' && !state()?.enabled}>
          <Card padding="sm">
            <Row gap="sm" justify="between" wrap>
              <Text size="sm" tone="muted">
                {t('notifications.settings.deniedNote')}
              </Text>
              <Button
                size="sm"
                label={t('notifications.settings.openSettings')}
                onPress={() =>
                  void push
                    .openSettings()
                    .catch(() => false)
                    .then((opened) => {
                      if (!opened)
                        Toast.error(
                          t('notifications.settings.settingsNotOpened'),
                        );
                    })
                }
              />
            </Row>
          </Card>
        </If>
        <If when={problem()}>
          {(text) => (
            <Text size="sm" tone="danger">
              {text()}
            </Text>
          )}
        </If>
        <If when={stateFailed()}>
          {(error) => (
            <RetryNote
              title={t('notifications.settings.stateFailed')}
              description={errorText(error())}
              onRetry={() => void readState()}
            />
          )}
        </If>
        <If when={deviceFailed()}>
          {(error) => (
            <RetryNote
              title={t('notifications.settings.deviceFailed')}
              description={errorText(error())}
              onRetry={() => void readDevice()}
            />
          )}
        </If>
      </Section>
      <If when={state()?.enabled ? device() : null}>
        {(current) => (
          <Section title={t('notifications.settings.thisDevice')}>
            <List>
              <ListItem
                icon={platform.desktop ? IconDeviceDesktop : IconDeviceMobile}
                title={t('notifications.settings.nameTitle')}
                value={current().name}
                onPress={() => {
                  name.set(current().name);
                  unsure.set(false);
                  renaming.set(current());
                }}
              />
            </List>
          </Section>
        )}
      </If>
      {props.note ? (
        <Text size="sm" tone="muted">
          {props.note}
        </Text>
      ) : null}
      <Dialog
        open={renaming() !== null}
        onOpenChange={(open) => {
          if (!open) renaming.set(null);
        }}
        // What was typed is left only by Cancel.
        locked={saving() || name() !== renaming()?.name}
        title={t('notifications.settings.renameTitle')}
        description={t('notifications.settings.renameDescription')}
        actions={
          <>
            <Button
              label={t('notifications.cancel')}
              disabled={saving()}
              onPress={() => renaming.set(null)}
            />
            <Button
              label={t('notifications.settings.save')}
              kind="primary"
              loading={saving()}
              disabled={!name().trim()}
              onPress={() => void saveName()}
            />
          </>
        }
      >
        <TextField
          label={t('notifications.settings.nameLabel')}
          value={name()}
          onChange={(value) => name.set(value)}
          onSubmit={() => void saveName()}
          maxLength={MAX_NAME}
        />
      </Dialog>
    </Stack>
  );
}
