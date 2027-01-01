/** How the user signs in: their password, their passkeys, and where they are
 * signed in now. */
import { View, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Badge,
  Button,
  Dialog,
  Each,
  EmptyState,
  Form,
  IconApps,
  IconButton,
  IconCheck,
  IconDeviceDesktop,
  IconDeviceMobile,
  IconKey,
  IconLock,
  IconLogout,
  IconPencil,
  IconPlus,
  IconTrash,
  IconX,
  If,
  List,
  ListItem,
  Row,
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
import { DeskModeContext } from './desk-mode';
import {
  CardEmpty,
  CardRow,
  CardRows,
  QuietDanger,
  SettingsSection,
} from './desk/settings';
import { Words } from './desk/parts';
import { OnDesk } from './OnDesk';
import { ReadPart } from './ReadPart';
import { createRead } from './read';
import type { Read } from './read';
import { createRowWork } from './work';

export function Password(props: { ctx: Ctx; onChanged: () => void }) {
  const { instance } = props.ctx;
  const desk = DeskModeContext();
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
    <SettingsSection
      title={t('account.password.title')}
      description={t('account.password.description')}
    >
      <Row>
        <Button
          label={t('account.password.change')}
          icon={desk() ? undefined : IconLock}
          kind={desk() ? 'primary' : 'default'}
          onPress={() => open.set(true)}
        />
      </Row>
      <Dialog
        open={open()}
        onOpenChange={open.set}
        locked={busy()}
        title={t('account.password.change')}
        description={t('account.password.signsOut')}
        size={desk() ? 'md' : 'sm'}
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
            revealable
            required
          />
          <TextField
            name="next"
            label={t('account.password.next')}
            description={t('account.password.nextDescription', { min, max })}
            kind="new-password"
            revealable
            required
          />
          <TextField
            name="confirm"
            label={t('account.password.confirm')}
            kind="new-password"
            revealable
            required
          />
          <Row gap="sm" justify="end">
            <If when={desk()}>
              <Button
                label={t('web.common.cancel')}
                disabled={busy()}
                onPress={() => open.set(false)}
              />
            </If>
            <Button
              type="submit"
              kind="primary"
              label={t('account.password.change')}
            />
          </Row>
        </Form>
      </Dialog>
    </SettingsSection>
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
  const desk = DeskModeContext();
  const renaming = signal<Passkey | null>(null);
  /** The one whose name is edited in its row, on a desk. */
  const editing = signal<{ id: string; name: string } | null>(null);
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
  const saveName = async () => {
    const now = untracked(editing);
    const name = now?.name.trim();
    if (!now || !name || untracked(() => work.busy(now.id))) return;
    await work.run(now.id, t('web.account.passkeys.renameFailed'), async () => {
      await ctx.instance.renamePasskey(now.id, name);
      if (untracked(editing)?.id === now.id) editing.set(null);
      Toast.success(t('web.account.passkeys.renamed'));
      await read.follow();
    });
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
        ctx.instance
          .deletePasskey(passkey.id)
          .then(() => {
            if (desk()) Toast.success(t('web.account.passkeys.deleted'));
          })
          .finally(read.follow),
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
            size={desk() ? undefined : 'sm'}
            kind={desk() ? 'primary' : 'default'}
            onPress={add}
          />
        }
        read={read}
        failedTitle={t('account.passkeys.loadFailed')}
      >
        {(passkeys) => (
          <OnDesk
            desk={() => (
              <If
                when={passkeys().length > 0}
                else={
                  <CardEmpty
                    icon={IconKey}
                    title={t('web.account.passkeys.empty')}
                    text={t('web.account.passkeys.emptyBody')}
                  />
                }
              >
                <CardRows>
                  <Each of={passkeys()} key={(passkey) => passkey.id}>
                    {(passkey) => (
                      <PasskeyRow
                        passkey={passkey()}
                        busy={work.busy(passkey().id)}
                        editing={
                          editing()?.id === passkey().id
                            ? (editing()?.name ?? '')
                            : null
                        }
                        onEdit={(name) =>
                          editing.set(
                            name === null ? null : { id: passkey().id, name },
                          )
                        }
                        onSave={() => void saveName()}
                        onDelete={() => void remove(passkey())}
                      />
                    )}
                  </Each>
                </CardRows>
              </If>
            )}
            else={() => (
              <If
                when={passkeys().length > 0}
                else={
                  <EmptyState compact title={t('account.passkeys.empty')} />
                }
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
          />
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

function PasskeyRow(props: {
  passkey: Passkey;
  busy: boolean;
  /** The name typed so far; `null` while it is not edited. */
  editing: string | null;
  onEdit: (name: string | null) => void;
  onSave: () => void;
  onDelete: () => void;
}) {
  const name = () => passkeyName(props.passkey);
  return (
    <CardRow
      icon={IconKey}
      title={props.editing === null ? name() : undefined}
      trailing={
        <If
          when={props.editing !== null}
          else={
            <>
              <IconButton
                icon={IconPencil}
                label={t('web.account.passkeys.renameName', { name: name() })}
                disabled={props.busy}
                onPress={() => props.onEdit(name())}
              />
              <IconButton
                icon={IconTrash}
                label={t('web.account.passkeys.deleteName', { name: name() })}
                disabled={props.busy}
                onPress={props.onDelete}
              />
            </>
          }
        >
          <IconButton
            icon={IconCheck}
            label={t('web.account.passkeys.saveNameFor', { name: name() })}
            disabled={props.busy || !props.editing?.trim()}
            onPress={props.onSave}
          />
          <IconButton
            icon={IconX}
            label={t('web.account.passkeys.cancelRename', { name: name() })}
            disabled={props.busy}
            onPress={() => props.onEdit(null)}
          />
        </If>
      }
    >
      <If
        when={props.editing !== null}
        else={
          <If when={props.passkey.createdAt}>
            {(at) => (
              <Words size="xs" tone="muted">
                {t('web.account.passkeys.createdOn', { date: dateText(at()) })}
              </Words>
            )}
          </If>
        }
      >
        <View captureKeys={['Escape']} onKeyDown={() => props.onEdit(null)}>
          <TextField
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- the user asked to edit it
            autoFocus
            label={t('web.account.passkeys.nameFor', { name: name() })}
            labelHidden
            value={props.editing ?? ''}
            maxLength={200}
            disabled={props.busy}
            error={
              props.editing?.trim()
                ? undefined
                : t('web.account.passkeys.nameRequired')
            }
            onChange={props.onEdit}
            onSubmit={props.onSave}
          />
        </View>
      </If>
    </CardRow>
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
  const desk = DeskModeContext();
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
        ctx.instance
          .revokeLoginSession(session.id)
          .then(() => {
            if (desk()) Toast.success(t('web.account.sessions.signedOut'));
          })
          .finally(read.follow),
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
        <OnDesk
          desk={() => (
            <CardRows>
              <Each of={inOrder(sessions())} key={(session) => session.id}>
                {(session) => (
                  <CardRow
                    icon={DEVICE_ICON[readUserAgent(session().userAgent).kind]}
                    tone={session().current ? 'accent' : 'muted'}
                    title={deviceName(session())}
                    marks={
                      <If when={session().current}>
                        <Badge
                          tone="accent"
                          label={t('account.sessions.current')}
                        />
                      </If>
                    }
                    trailing={
                      <If when={!session().current}>
                        <QuietDanger
                          label={t('web.account.sessions.signOut')}
                          name={t('account.sessions.signOutOne', {
                            device: deviceName(session()),
                            when: when(session()),
                          })}
                          disabled={work.busy(session().id)}
                          onPress={() => void signOut(session())}
                        />
                      </If>
                    }
                  >
                    <Words size="xs" tone="muted">
                      {t('account.sessions.lastActive', {
                        when: when(session()),
                      })}
                    </Words>
                  </CardRow>
                )}
              </Each>
            </CardRows>
          )}
          else={() => (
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
                      ? {
                          label: t('account.sessions.current'),
                          tone: 'success',
                        }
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
        />
      )}
    </ReadPart>
  );
}
