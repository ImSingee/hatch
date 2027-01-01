/** The user's picture and name. */
import { t } from 'nsh/i18n';
import {
  Avatar,
  Button,
  IconTrash,
  IconUpload,
  If,
  Row,
  Stack,
  Text,
  TextField,
  Toast,
  signal,
} from '@hatch/ui';
import { IconPhotoUp } from './desk/icons';
import { base64Of } from '../core/bytes';
import { UiError } from '../core/errors';
import { MAX_AVATAR_BYTES } from '../core/own-account';
import { pickPicture } from '../host/picker';
import type { AccountState } from './account-state';
import { errorText } from './context';
import type { Ctx } from './context';
import { DeskModeContext } from './desk-mode';
import { SettingsSection } from './desk/settings';
import { RetryNote } from './RetryNote';
import { SaveLine } from './SaveLine';
import { createSetting } from './setting';

export function Profile(props: { ctx: Ctx; account: AccountState }) {
  const { account } = props;
  const desk = DeskModeContext();
  const busy = signal<'upload' | 'remove' | null>(null);
  const change = async (
    what: 'upload' | 'remove',
    /** `false`: nothing was changed. */
    work: () => Promise<boolean>,
  ) => {
    if (busy()) return;
    busy.set(what);
    try {
      const changed = await work();
      if (changed && desk())
        Toast.success(
          what === 'remove'
            ? t('web.account.avatar.removed')
            : t('web.account.avatar.updated'),
        );
    } catch (error) {
      Toast.error(
        t('account.picture.failed'),
        // The instance could not read it as one of the kinds it takes.
        error instanceof UiError &&
          (error.code === 'invalid' || error.code === 'too_large')
          ? t('account.picture.hint')
          : errorText(error),
      );
    } finally {
      busy.set(null);
    }
  };
  const upload = () =>
    change('upload', async () => {
      const file = await pickPicture();
      if (!file) return false;
      if (file.size > MAX_AVATAR_BYTES)
        throw new UiError('invalid', 'The picture is too large.');
      await account.setPicture(
        base64Of(new Uint8Array(await file.arrayBuffer())),
      );
      return true;
    });

  const name = createSetting<string>(props.ctx, {
    saved: () => account.user().name,
    save: (value) => account.setName(value.trim()),
    failedTitle: () => t('account.name.failed'),
    same: (one, other) => one.trim() === other.trim(),
  });
  const empty = () => name.changed() && !name.value()?.trim();

  return (
    <SettingsSection
      title={t('account.profile')}
      description={desk() ? t('web.account.profile.description') : undefined}
    >
      <Stack gap="lg" align="stretch">
        <If when={account.failed()}>
          {(error) => (
            <RetryNote
              title={t('account.loadFailed')}
              description={errorText(error())}
              onRetry={account.read}
            />
          )}
        </If>
        <Stack gap="xs" align="stretch">
          <If when={desk()}>
            <Text weight="strong">{t('web.account.avatar.label')}</Text>
          </If>
          <Row gap="md" align="center">
            <Avatar
              name={account.user().name || account.user().email || '?'}
              src={account.picture() ?? undefined}
              colorKey={account.user().id}
              size="xl"
              decorative
            />
            <Stack gap="sm" grow>
              <Row gap="sm" wrap>
                <Button
                  label={
                    account.picture()
                      ? t('account.picture.replace')
                      : t('account.picture.upload')
                  }
                  icon={desk() ? IconPhotoUp : IconUpload}
                  size={desk() ? 'sm' : undefined}
                  loading={busy() === 'upload'}
                  disabled={busy() !== null}
                  onPress={() => void upload()}
                />
                <If when={account.picture() !== null}>
                  <Button
                    label={t('account.picture.remove')}
                    kind="subtle"
                    icon={desk() ? IconTrash : undefined}
                    size={desk() ? 'sm' : undefined}
                    loading={busy() === 'remove'}
                    disabled={busy() !== null}
                    onPress={() =>
                      void change('remove', () =>
                        account.setPicture(null).then(() => true),
                      )
                    }
                  />
                </If>
              </Row>
              <Text size="sm" tone="muted">
                {t('account.picture.hint')}
              </Text>
            </Stack>
          </Row>
        </Stack>
        <If when={account.user().email}>
          {(email) => (
            <If
              when={desk()}
              else={
                <Stack gap="xs">
                  <Text size="sm" weight="strong">
                    {t('account.email')}
                  </Text>
                  <Text selectable>{email()}</Text>
                </Stack>
              }
            >
              <TextField label={t('account.email')} value={email()} disabled />
            </If>
          )}
        </If>
        <TextField
          label={t('account.name.label')}
          kind="name"
          value={name.value() ?? ''}
          onChange={name.edit}
          onSubmit={() => {
            if (!empty()) void name.save();
          }}
          error={empty() ? t('account.name.required') : undefined}
        />
        <SaveLine
          setting={name}
          label={t('account.name.save')}
          done={t('web.account.profile.saved')}
          invalid={empty()}
        />
      </Stack>
    </SettingsSection>
  );
}
