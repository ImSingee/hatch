/** The user's picture and name. */
import { t } from 'nsh/i18n';
import {
  Avatar,
  Button,
  IconUpload,
  If,
  Row,
  Section,
  Stack,
  Text,
  TextField,
  Toast,
  signal,
} from '@hatch/ui';
import { base64Of } from '../core/bytes';
import { UiError } from '../core/errors';
import { MAX_AVATAR_BYTES } from '../core/own-account';
import { pickPicture } from '../host/picker';
import type { AccountState } from './account-state';
import { errorText } from './context';
import type { Ctx } from './context';
import { RetryNote } from './RetryNote';
import { SaveLine } from './SaveLine';
import { createSetting } from './setting';

export function Profile(props: { ctx: Ctx; account: AccountState }) {
  const { account } = props;
  const busy = signal<'upload' | 'remove' | null>(null);
  const change = async (
    what: 'upload' | 'remove',
    work: () => Promise<void>,
  ) => {
    if (busy()) return;
    busy.set(what);
    try {
      await work();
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
      if (!file) return;
      if (file.size > MAX_AVATAR_BYTES)
        throw new UiError('invalid', 'The picture is too large.');
      await account.setPicture(
        base64Of(new Uint8Array(await file.arrayBuffer())),
      );
    });

  const name = createSetting<string>(props.ctx, {
    saved: () => account.user().name,
    save: (value) => account.setName(value.trim()),
    failedTitle: () => t('account.name.failed'),
    same: (one, other) => one.trim() === other.trim(),
  });
  const empty = () => name.changed() && !name.value()?.trim();

  return (
    <Section title={t('account.profile')}>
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
                icon={IconUpload}
                loading={busy() === 'upload'}
                disabled={busy() !== null}
                onPress={() => void upload()}
              />
              <If when={account.picture() !== null}>
                <Button
                  label={t('account.picture.remove')}
                  kind="subtle"
                  loading={busy() === 'remove'}
                  disabled={busy() !== null}
                  onPress={() =>
                    void change('remove', () => account.setPicture(null))
                  }
                />
              </If>
            </Row>
            <Text size="sm" tone="muted">
              {t('account.picture.hint')}
            </Text>
          </Stack>
        </Row>
        <If when={account.user().email}>
          {(email) => (
            <Stack gap="xs">
              <Text size="sm" weight="strong">
                {t('account.email')}
              </Text>
              <Text selectable>{email()}</Text>
            </Stack>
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
          invalid={empty()}
        />
      </Stack>
    </Section>
  );
}
