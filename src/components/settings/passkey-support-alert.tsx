import { Alert } from '@mantine/core';
import { IconAlertCircle } from '@tabler/icons-react';
import { getPasskeyOriginError } from '~auth/passkey-origin';
import { useI18n } from '~i18n';

/** Why this browser cannot add a passkey here. */
export function PasskeySupportAlert({ appOrigin }: { appOrigin: string }) {
  const { t } = useI18n();
  const originError = getPasskeyOriginError(appOrigin, window.location.origin);
  return (
    <Alert
      icon={<IconAlertCircle size={18} />}
      title={
        originError
          ? t('account.passkeys.originUnavailable')
          : t('account.passkeys.browserUnavailable')
      }
      color="yellow"
    >
      {/* The origin check has one requirement, worded in the catalog. */}
      {originError
        ? t('account.passkeys.originUnavailableBody')
        : t('account.passkeys.browserUnavailableBody')}
    </Alert>
  );
}
