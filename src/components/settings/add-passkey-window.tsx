import { Anchor, Button, Group, Stack, ThemeIcon } from '@mantine/core';
import { IconCheck, IconKey } from '@tabler/icons-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { browserSupportsPasskeys } from '~auth/passkey-browser';
import { DeskStandalone } from '~components/desk/desk-standalone';
import {
  StandaloneWindow,
  WindowHero,
} from '~components/page/standalone-window';
import { useI18n } from '~i18n';
import { PasskeySupportAlert } from './passkey-support-alert';
import { useAddPasskey } from './use-add-passkey';

/**
 * Adds a passkey and does nothing else: the platform UI opens it from its
 * account page, since only a browser's own page can make a passkey. In the
 * apps that is the system's browser, so the page names the account it is for.
 */
export function AddPasskeyWindow({
  appOrigin,
  account,
  onSwitchAccount,
}: {
  appOrigin: string;
  account: string | null;
  /** Signs out and goes to sign-in, which leads back here. */
  onSwitchAccount: () => Promise<void>;
}) {
  const { t } = useI18n();
  const { add, adding } = useAddPasskey();
  const [added, setAdded] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const leave = async () => {
    setLeaving(true);
    try {
      await onSwitchAccount();
    } catch {
      toast.error(t('error.auth.signOutFailed'));
      setLeaving(false);
    }
  };
  const supported = browserSupportsPasskeys(appOrigin);
  const Icon = added ? IconCheck : IconKey;
  return (
    <DeskStandalone>
      <StandaloneWindow title={t('account.passkeys.add')}>
        <Stack gap="lg">
          <WindowHero
            tile={
              <ThemeIcon
                size={52}
                radius="md"
                variant="light"
                color={added ? 'teal' : undefined}
              >
                <Icon size={26} stroke={1.7} />
              </ThemeIcon>
            }
            title={
              added ? t('account.passkeys.added') : t('account.passkeys.add')
            }
          >
            {added
              ? t('account.passkeys.addedBody')
              : account
                ? t('account.passkeys.addFor', { account })
                : t('account.passkeys.description')}
          </WindowHero>
          {added ? null : (
            <Anchor
              component="button"
              type="button"
              size="sm"
              ta="center"
              disabled={adding || leaving}
              onClick={() => void leave()}
            >
              {t('common.useDifferentAccount')}
            </Anchor>
          )}
          {supported ? null : <PasskeySupportAlert appOrigin={appOrigin} />}
          <Group justify="center" gap="sm">
            {/* Whichever web UI the browser chose answers it. */}
            <Button
              component="a"
              href="/settings/account"
              variant={added ? 'filled' : 'default'}
            >
              {t('account.passkeys.backToAccount')}
            </Button>
            {added ? null : (
              <Button
                loading={adding}
                disabled={!supported || leaving}
                onClick={async () => setAdded(await add())}
              >
                {t('account.passkeys.add')}
              </Button>
            )}
          </Group>
        </Stack>
      </StandaloneWindow>
    </DeskStandalone>
  );
}
