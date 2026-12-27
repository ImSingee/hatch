/** How the user signs in: their password, their passkeys, and where they are
 * signed in now. */
import { signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Button,
  Dialog,
  EmptyState,
  Form,
  IconApps,
  IconDeviceDesktop,
  IconDeviceMobile,
  IconKey,
  IconLock,
  IconLogout,
  IconPencil,
  IconPlus,
  IconTrash,
  If,
  List,
  ListItem,
  Row,
  Section,
  TextField,
  Toast,
} from '@hatch/ui';
import type { FormValues } from '@hatch/ui';
import { PASSWORD_LENGTH } from '../core/own-account';
import type { LoginSession, Passkey } from '../core/own-account';
import { browser } from '../host/browser';
import { readUserAgent } from '../core/shared/user-agent.gen';
import type { DeviceKind } from '../core/shared/user-agent.gen';
import { dateText, errorText, exactTime, isCancelled } from './context';
import type { Ctx } from './context';
import { ReadPart } from './ReadPart';
import { createRead } from './read';
import type { Read } from './read';
import { createRowWork } from './work';

export function Password(props: { ctx: Ctx; onChanged: () => void }) {
  const { instance } = props.ctx;
  const open = signal(false);
  const busy = signal(false);
  const { min, max } = PASSWORD_LENGTH;
  const validate = (values: FormValues) => {
    const next = String(values.next ?? '');
    const found: Record<string, string> = {};
    if (next && next.length < min)
      found.next = t('account.password.tooShort', { min });
    else if (next.length > max)
      found.next = t('account.password.tooLong', { max });
    if (values.confirm && values.confirm !== next)
      found.confirm = t('account.password.mismatch');
    return found;
  };
  const change = async (values: FormValues) => {
    busy.set(true);
    try {
      await instance.changePassword(
        String(values.current),
        String(values.next),
      );
    } catch (error) {
      throw new Error(errorText(error));
    } finally {
      busy.set(false);
    }
    open.set(false);
    Toast.success(t('account.password.changed'));
    props.onChanged();
  };
  return (
    <Section
      title={t('account.password.title')}
      description={t('account.password.description')}
    >
      <Row>
        <Button
          label={t('account.password.change')}
          icon={IconLock}
          onPress={() => open.set(true)}
        />
      </Row>
      <Dialog
        open={open()}
        onOpenChange={open.set}
        locked={busy()}
        title={t('account.password.change')}
        description={t('account.password.signsOut')}
        size="sm"
      >
        <Form
          id="change-password"
          saveDraft={false}
          validate={validate}
          onSubmit={change}
        >
          <TextField
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- a dialog's first field
            autoFocus
            name="current"
            label={t('account.password.current')}
            kind="password"
            required
          />
          <TextField
            name="next"
            label={t('account.password.next')}
            description={t('account.password.nextDescription', { min, max })}
            kind="new-password"
            required
          />
          <TextField
            name="confirm"
            label={t('account.password.confirm')}
            kind="new-password"
            required
          />
          <Button
            type="submit"
            kind="primary"
            label={t('account.password.change')}
          />
        </Form>
      </Dialog>
    </Section>
  );
}

/** The React UI's page that adds one: no NSH player has the browser's part of
 * it, and in the apps only the browser can. */
const ADD_PASSKEY = '/passkeys/add';

const passkeyName = (passkey: Passkey) =>
  passkey.name ?? passkey.authenticator ?? t('account.passkeys.unnamed');

export function Passkeys(props: { ctx: Ctx }) {
  const { ctx } = props;
  const read = createRead(ctx, (stop) => ctx.instance.passkeys(stop));
  const work = createRowWork();
  const renaming = signal<Passkey | null>(null);
  const saving = signal(false);
  const rename = async (values: FormValues) => {
    const passkey = untracked(renaming);
    if (!passkey) return;
    saving.set(true);
    try {
      await ctx.instance.renamePasskey(passkey.id, String(values.name).trim());
    } catch (error) {
      throw new Error(errorText(error));
    } finally {
      saving.set(false);
    }
    renaming.set(null);
    await read.follow();
  };
  const remove = async (passkey: Passkey) => {
    if (
      await AlertDialog.confirm({
        title: t('account.passkeys.deleteTitle', {
          name: passkeyName(passkey),
        }),
        description: t('account.passkeys.deleteDescription'),
        confirmLabel: t('account.passkeys.delete'),
        destructive: true,
      })
    )
      await work.run(passkey.id, t('account.passkeys.deleteFailed'), () =>
        ctx.instance.deletePasskey(passkey.id).finally(read.follow),
      );
  };
  const add = () => {
    const url = `${ctx.instance.origin}${ADD_PASSKEY}`;
    // In a tab of its own: in this one, what is typed and not saved would go.
    if (browser) {
      if (!browser.openTab(url)) Toast.error(t('me.webNotOpened'));
      return;
    }
    // Not `ctx.openUrl`: an app would show the page in itself.
    ctx.host.openUrl(url).catch((error: unknown) => {
      if (!isCancelled(error))
        Toast.error(t('me.webNotOpened'), errorText(error));
    });
  };
  return (
    <>
      <ReadPart
        title={t('account.passkeys.title')}
        description={t('account.passkeys.description')}
        actions={
          <Button
            label={t('account.passkeys.add')}
            icon={IconPlus}
            size="sm"
            onPress={add}
          />
        }
        read={read}
        failedTitle={t('account.passkeys.loadFailed')}
      >
        {(passkeys) => (
          <If
            when={passkeys().length > 0}
            else={<EmptyState compact title={t('account.passkeys.empty')} />}
          >
            <List
              items={passkeys()}
              getKey={(passkey) => passkey.id}
              renderItem={(passkey) => (
                <ListItem
                  icon={IconKey}
                  title={passkeyName(passkey())}
                  description={
                    passkey().createdAt
                      ? t('account.passkeys.added', {
                          date: dateText(passkey().createdAt as string),
                        })
                      : undefined
                  }
                  disabled={work.busy(passkey().id)}
                  actions={[
                    {
                      icon: IconPencil,
                      label: t('account.passkeys.renameOne', {
                        name: passkeyName(passkey()),
                      }),
                      onPress: () => renaming.set(passkey()),
                    },
                    {
                      icon: IconTrash,
                      label: t('account.passkeys.deleteOne', {
                        name: passkeyName(passkey()),
                      }),
                      onPress: () => void remove(passkey()),
                    },
                  ]}
                />
              )}
            />
          </If>
        )}
      </ReadPart>
      <Dialog
        open={renaming() !== null}
        onOpenChange={(open) => {
          if (!open) renaming.set(null);
        }}
        locked={saving()}
        title={t('account.passkeys.rename')}
        size="sm"
      >
        <If when={renaming()}>
          {(passkey) => (
            <Form
              id="rename-passkey"
              saveDraft={false}
              initialValues={{ name: passkeyName(untracked(passkey)) }}
              validate={(values) =>
                String(values.name ?? '').trim()
                  ? undefined
                  : { name: t('account.passkeys.nameRequired') }
              }
              onSubmit={rename}
            >
              <TextField
                // oxlint-disable-next-line jsx-a11y/no-autofocus -- a dialog's first field
                autoFocus
                name="name"
                label={t('account.passkeys.name')}
                maxLength={200}
                required
              />
              <Button
                type="submit"
                kind="primary"
                label={t('account.passkeys.rename')}
              />
            </Form>
          )}
        </If>
      </Dialog>
    </>
  );
}

const DEVICE_ICON: Record<DeviceKind, typeof IconApps> = {
  desktop: IconDeviceDesktop,
  mobile: IconDeviceMobile,
  tablet: IconDeviceMobile,
  unknown: IconApps,
};

function deviceName(session: LoginSession): string {
  const { browser, os, product } = readUserAgent(session.userAgent);
  if (browser && os) return t('account.sessions.device', { browser, os });
  return (
    browser ??
    os ??
    product ??
    (session.userAgent
      ? t('account.sessions.unknownBrowser')
      : t('account.sessions.unknownDevice'))
  );
}

export function Sessions(props: { ctx: Ctx; read: Read<LoginSession[]> }) {
  const { ctx, read } = props;
  const work = createRowWork();
  const when = (session: LoginSession) =>
    session.updatedAt ? exactTime(session.updatedAt) : t('me.unknown');
  const signOut = async (session: LoginSession) => {
    if (
      await AlertDialog.confirm({
        title: t('account.sessions.signOutTitle', {
          device: deviceName(session),
        }),
        description: t('account.sessions.signOutDescription', {
          when: when(session),
        }),
        confirmLabel: t('account.sessions.signOut'),
        destructive: true,
      })
    )
      await work.run(session.id, t('account.sessions.signOutFailed'), () =>
        ctx.instance.revokeLoginSession(session.id).finally(read.follow),
      );
  };
  // This one first, then the last used.
  const inOrder = (sessions: readonly LoginSession[]) =>
    [...sessions].sort(
      (a, b) =>
        Number(b.current) - Number(a.current) ||
        (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''),
    );
  return (
    <ReadPart
      title={t('account.sessions.title')}
      description={t('account.sessions.description')}
      read={read}
      failedTitle={t('account.sessions.loadFailed')}
    >
      {(sessions) => (
        <List
          items={inOrder(sessions())}
          getKey={(session) => session.id}
          renderItem={(session) => (
            <ListItem
              icon={DEVICE_ICON[readUserAgent(session().userAgent).kind]}
              title={deviceName(session())}
              description={t('account.sessions.lastActive', {
                when: when(session()),
              })}
              wrap
              badge={
                session().current
                  ? { label: t('account.sessions.current'), tone: 'success' }
                  : undefined
              }
              disabled={work.busy(session().id)}
              actions={
                session().current
                  ? undefined
                  : [
                      {
                        icon: IconLogout,
                        label: t('account.sessions.signOutOne', {
                          device: deviceName(session()),
                          when: when(session()),
                        }),
                        onPress: () => void signOut(session()),
                      },
                    ]
              }
            />
          )}
        />
      )}
    </ReadPart>
  );
}
