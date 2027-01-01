/** What the screens share: a failure's copy, short times and random ids. */
import { locale, signal, untracked } from 'nsh';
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
    case 'too_large':
      return t('error.tooLarge');
    case 'tables_busy':
      return t('error.tablesBusy');
    case 'too_many':
      return t('error.tooMany');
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
    case 'password_incorrect':
      return t('error.passwordIncorrect');
    case 'password_not_set':
      return t('error.passwordNotSet');
    case 'homepage_unavailable':
      return t('error.homepageUnavailable');
    case 'theme_name_taken':
      return t('error.themeNameTaken');
    case 'theme_library_full':
      return t('error.themeLibraryFull');
    case 'theme_active':
      return t('error.themeActive');
    case 'theme_used_by_app':
      return t('error.themeUsedByApp');
    case 'provider_model_exists':
      return t('error.providerModelExists');
    case 'provider_has_image_models':
      return t('error.providerHasImageModels');
    case 'provider_needs_chat_model':
      return t('error.providerNeedsChatModel');
    case 'provider_unreachable':
      return t('error.providerUnreachable');
    case 'provider_list_refused':
      return t('error.providerListRefused');
    case 'provider_list_unusable':
      return t('error.providerListUnusable');
    case 'builder_offline':
      return t('error.builderOffline');
    case 'commit_gone':
      return t('error.commitGone');
    case 'device_push_off':
      return t('error.devicePushOff');
    case 'agent_no_model':
      return t('error.agentNoModel');
    case 'apns_key_invalid':
      return t('error.apnsKeyInvalid');
    case 'version_name_too_long':
      return t('error.versionNameTooLong');
    case 'version_files_changed':
      return t('error.versionFilesChanged');
    case 'tailscale_unavailable':
      return t('error.tailscaleUnavailable');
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

/** A day, in the app's language: "Nov 30, 2026". */
export function dateText(iso: string): string {
  return new Intl.DateTimeFormat(locale(), { dateStyle: 'medium' }).format(
    new Date(iso),
  );
}

/** A moment in full, in the app's language. */
export function exactTime(iso: string): string {
  return new Intl.DateTimeFormat(locale(), {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(iso));
}

const AGO: readonly [Intl.RelativeTimeFormatUnit, number][] = [
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
  ['second', 1000],
];

const reads = signal(0);
/** A page reads again (`createRead`): what says how long ago something was
 * counts on, whether or not an answer comes. */
export const countOn = () => reads.set(untracked(reads) + 1);

/** How long ago `iso` was: "5 minutes ago". A page that reads again on an
 * interval counts on with it. */
export function agoText(iso: string): string {
  reads();
  const past = Math.max(0, Date.now() - Date.parse(iso));
  if (!Number.isFinite(past)) return '';
  const [unit, size] = AGO.find(([, ms]) => past >= ms) ?? AGO[3];
  return new Intl.RelativeTimeFormat(locale(), { numeric: 'always' }).format(
    -Math.floor(past / size),
    unit,
  );
}

/** How long ago `iso` was, or how soon it is, in the one unit that says it
 * best, as the React UI counts it: "3 months ago". */
export function relativeTime(iso: string): string {
  reads();
  const diff = Date.parse(iso) - Date.now();
  if (!Number.isFinite(diff)) return '';
  const seconds = Math.abs(diff) / 1000;
  const minutes = seconds / 60;
  const hours = minutes / 60;
  const days = hours / 24;
  const months = days / 30.4375;
  const [value, unit]: [number, Intl.RelativeTimeFormatUnit] =
    seconds < 45
      ? [seconds, 'second']
      : seconds < 90
        ? [1, 'minute']
        : minutes < 45
          ? [minutes, 'minute']
          : minutes < 90
            ? [1, 'hour']
            : hours < 22
              ? [hours, 'hour']
              : hours < 36
                ? [1, 'day']
                : days < 26
                  ? [days, 'day']
                  : days < 46
                    ? [1, 'month']
                    : months < 11
                      ? [months, 'month']
                      : months < 18
                        ? [1, 'year']
                        : [days / 365.25, 'year'];
  return new Intl.RelativeTimeFormat(locale(), { numeric: 'always' }).format(
    (diff < 0 ? -1 : 1) * Math.max(1, Math.round(value)),
    unit,
  );
}

/** A random id for an attachment or a message. */
export function randomId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
}
