import { useState } from 'react';
import { toast } from 'sonner';
import { authClient } from '~auth/client';
import { authErrorOf } from '~auth/auth-errors';
import { isPasskeyCancellation } from '~auth/passkey-browser';
import { translateError, useI18n } from '~i18n';

/** Adds a passkey to the signed-in account. `add` answers whether it did; a
 * failure is a toast, and the user's own cancel is nothing. */
export function useAddPasskey() {
  const { t, locale } = useI18n();
  const [adding, setAdding] = useState(false);
  const add = async (): Promise<boolean> => {
    setAdding(true);
    try {
      const { error } = await authClient.passkey.addPasskey();
      if (!error) return true;
      if (!isPasskeyCancellation(error))
        toast.error(
          translateError(
            t,
            locale,
            authErrorOf(error),
            'account.passkeys.addFailed',
          ),
        );
    } catch {
      toast.error(t('account.passkeys.addFailedRetry'));
    } finally {
      setAdding(false);
    }
    return false;
  };
  return { add, adding };
}
