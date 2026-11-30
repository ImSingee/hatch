import { byLook, look, weights } from './look';
import { useAccent, usePalette } from './theme-context';

/**
 * The system tab bar's look, for `NativeTabs`. iOS keeps the system's glass
 * bar and marks the open tab with the accent. Android draws Material 3's
 * navigation bar from the theme: a sunken bar, the open tab's icon and label
 * in ink over an accent-tint pill.
 */
export function useTabBarStyle() {
  const accent = useAccent();
  const c = usePalette();
  const selected = byLook({ ios: accent.fill, android: c.ink });
  return {
    tintColor: accent.fill,
    iconColor: { default: c.inkSoft, selected },
    labelStyle: {
      default: { fontWeight: weights.strong, color: c.inkSoft },
      selected: { fontWeight: weights.label, color: selected },
    },
    ...(look === 'android'
      ? {
          backgroundColor: c.sunken,
          indicatorColor: accent.tint,
          rippleColor: c.pressed,
          labelVisibilityMode: 'labeled' as const,
        }
      : null),
  };
}
