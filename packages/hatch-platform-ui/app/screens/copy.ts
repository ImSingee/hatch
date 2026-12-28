import { t } from 'nsh/i18n';
import { Toast } from '@hatch/ui';
import type { HostApi } from '../host/api';

/** Copies a text for the user and says so; `null` where the host cannot. */
export const copier = ({
  copy,
}: Pick<HostApi, 'copy'>): ((text: string) => void) | null =>
  copy &&
  ((text) =>
    void copy(text).then(
      () => Toast.success(t('app.copied')),
      () => Toast.error(t('app.copyFailed')),
    ));
