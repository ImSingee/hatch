import { t } from 'nsh/i18n';
import { Toast } from '@hatch/ui';
import { browser } from '../host/browser';

/** Copies `text` for the user and says so; `null` where the client cannot. */
export const copyText: ((text: string) => void) | null = browser
  ? (text) =>
      void browser?.copy(text).then(
        () => Toast.success(t('app.copied')),
        () => Toast.error(t('app.copyFailed')),
      )
  : null;
