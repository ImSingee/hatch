import {
  IconDeviceDesktop,
  IconDeviceMobile,
  IconDeviceTablet,
  IconDevices,
} from '@tabler/icons-react';
import type { Locale, useI18n } from '~i18n';
import {
  type DeviceKind,
  readUserAgent,
} from '../../../packages/hatch-platform-api/user-agent';

type Translate = ReturnType<typeof useI18n>['t'];

/** Absolute local time for session metadata, as the reader's language writes it. */
export function formatSessionTime(
  iso: string,
  locale: Locale,
  t: Translate,
): string {
  const date = new Date(iso);
  return t('account.sessions.dateTime', {
    date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(date),
    time: new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(date),
  });
}

export const DEVICE_ICONS = {
  desktop: IconDeviceDesktop,
  mobile: IconDeviceMobile,
  tablet: IconDeviceTablet,
  unknown: IconDevices,
} satisfies Record<DeviceKind, unknown>;

/** Readable browser/OS summary of a stored User-Agent header. */
export function describeUserAgent(
  userAgent: string | null,
  t: Translate,
): {
  label: string;
  kind: DeviceKind;
} {
  const { kind, browser, os, product } = readUserAgent(userAgent);
  if (!userAgent?.trim())
    return { label: t('account.sessions.unknownDevice'), kind };
  // Browser and system names are product names and stay untranslated.
  const label =
    browser && os
      ? t('account.sessions.deviceLabel', { browser, os })
      : (browser ?? os ?? product ?? t('account.sessions.unknownBrowser'));
  return { label, kind };
}
