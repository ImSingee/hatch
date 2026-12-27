/** What the screens share: a failure's copy, short times and random ids. */
import { locale } from 'nsh';
import { t } from 'nsh/i18n';
import { dayOf } from '../core/days';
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

/** The time of day, in the app's language (reading `locale()` follows a
 * language switch). */
export function clockTime(iso: string): string {
  return new Intl.DateTimeFormat(locale(), {
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso));
}

/** The day of `iso`, as the heading over what happened on it. */
export function dayTitle(iso: string, now = new Date()): string {
  const day = dayOf(new Date(iso), now);
  switch (day.kind) {
    case 'today':
      return t('app.today');
    case 'yesterday':
      return t('app.yesterday');
    case 'weekday':
      return new Intl.DateTimeFormat(locale(), { weekday: 'long' }).format(
        day.date,
      );
    case 'date':
      return new Intl.DateTimeFormat(locale(), {
        month: 'long',
        day: 'numeric',
        ...(day.withYear ? { year: 'numeric' as const } : {}),
      }).format(day.date);
  }
}

/** A random id for an attachment or a message. */
export function randomId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
}
