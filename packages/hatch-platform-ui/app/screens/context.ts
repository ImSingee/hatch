/** What the screens share: a failure's copy, short times and random ids. */
import { locale } from 'nsh';
import { t } from 'nsh/i18n';
import { UiError } from '../core/errors';

export type { Ctx } from './ctx';
export { isCancelled } from '../core/errors';

/** A failure, in the user's language. */
export function errorText(error: unknown): string {
  const code = error instanceof UiError ? error.code : null;
  switch (code) {
    case 'network':
    case 'stream_interrupted':
      return t('error.network');
    case 'unauthenticated':
      return t('error.unauthenticated');
    case 'ambiguous_run':
      return t('error.ambiguous');
    case 'not_found':
      return t('error.notFound');
    case 'conflict':
      return t('error.conflict');
    case 'widget_unavailable':
      return t('error.widgetUnavailable');
    case 'outdated':
      return t('error.outdated');
    case 'no_model':
      return t('error.noModel');
    case 'model_unavailable':
      return t('error.modelUnavailable');
    case 'level_unavailable':
      return t('error.levelUnavailable');
    case 'link_not_opened':
      return t('error.linkNotOpened');
    case 'download_not_started':
      return t('error.downloadNotStarted');
    case 'redirect_blocked':
      return t('error.redirectBlocked');
    default:
      return t('error.generic');
  }
}

/** A failure of something asked of one chat, in the user's language. */
export function chatErrorText(error: unknown): string {
  switch (error instanceof UiError ? error.code : null) {
    case 'not_found':
      return t('chat.error.notFound');
    case 'conflict':
      return t('chat.error.conflict');
    default:
      return errorText(error);
  }
}

/** When a chat last changed, in the app's language (reading `locale()`
 * follows a language switch): its time today, else its date. */
export function shortTime(iso: string, now = new Date()): string {
  const date = new Date(iso);
  const today = date.toDateString() === now.toDateString();
  return new Intl.DateTimeFormat(
    locale(),
    today
      ? { hour: 'numeric', minute: '2-digit' }
      : { month: 'short', day: 'numeric' },
  ).format(date);
}

/** A random id for an attachment or a message. */
export function randomId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
}
