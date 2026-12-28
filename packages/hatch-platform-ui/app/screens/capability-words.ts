/** The features of a device an App may use, in the user's words. */
import { t } from 'nsh/i18n';
import type { Limits } from '../core/app-parts';
import { healthTypeName } from '../core/health-types';

const NAMES: Readonly<Record<string, () => string>> = {
  actions: () => t('capabilities.actions'),
  alarm: () => t('me.permissions.alarm'),
  'background-task': () => t('capabilities.backgroundTask'),
  'device-http': () => t('me.permissions.deviceHttp'),
  fullscreen: () => t('capabilities.fullscreen'),
  health: () => t('me.permissions.health'),
  'live-activity': () => t('capabilities.liveActivity'),
  media: () => t('capabilities.media'),
  'menu-bar': () => t('capabilities.menuBar'),
  widget: () => t('capabilities.widget'),
};

/** One this UI does not know (a newer host's) by its id, so it can be granted
 * and taken back all the same. */
export function capabilityName(capability: string): string {
  return Object.hasOwn(NAMES, capability) ? NAMES[capability]() : capability;
}

/** What it is limited to: a line each. */
export function limitLines(capability: string, limits: Limits): string[] {
  const separator = t('me.permissions.healthSeparator');
  return limits
    .filter(({ values }) => values.length > 0)
    .map(({ name, values }) => {
      if (capability === 'health' && (name === 'read' || name === 'write')) {
        const types = values.map(healthTypeName).join(separator);
        return name === 'read'
          ? t('me.permissions.healthRead', { types })
          : t('me.permissions.healthWrite', { types });
      }
      if (capability === 'media' && name === 'capture')
        return t('capabilities.capture', {
          devices: values
            .map((value) =>
              value === 'camera'
                ? t('capabilities.camera')
                : value === 'microphone'
                  ? t('capabilities.microphone')
                  : value,
            )
            .join(separator),
        });
      if (capability === 'device-http' && name === 'access')
        return values
          .map((value) => (value === 'open' ? t('capabilities.open') : value))
          .join(separator);
      return `${name}: ${values.join(', ')}`;
    });
}
