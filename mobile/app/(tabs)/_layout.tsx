import { NativeTabs } from 'expo-router/native-tabs';
import { Platform } from 'react-native';
import { useNavigationPreferences } from '../../src/state/navigation';
import { meTab, tabDetails } from '../../src/ui/navigation';
import { byLook, weights } from '../../src/ui/look';
import { useAccent, usePalette } from '../../src/ui/theme-context';

// The system tab bar: Home, Apps, Agent and Me by default. Which sections sit
// in it, and in what order, stays the user's choice (Tabs & start page).
export default function TabLayout() {
  const { preferences } = useNavigationPreferences();
  const accent = useAccent();
  const c = usePalette();
  return (
    <NativeTabs
      tintColor={accent.fill}
      // iOS: the accent marks the open tab. Material 3: the open tab's
      // icon and label take the ink, over the accent-tint pill.
      iconColor={{
        default: c.inkSoft,
        selected: byLook({ ios: accent.fill, android: c.ink }),
      }}
      labelStyle={{
        default: { fontWeight: weights.strong, color: c.inkSoft },
        selected: {
          fontWeight: weights.label,
          color: byLook({ ios: accent.fill, android: c.ink }),
        },
      }}
      minimizeBehavior="onScrollDown"
      // iOS keeps the system's glass bar. Android's navigation bar is drawn
      // from the theme: a sunken bar, an accent-tint pill under the open tab.
      {...(Platform.OS === 'android'
        ? {
            backgroundColor: c.sunken,
            indicatorColor: accent.tint,
            rippleColor: c.pressed,
            labelVisibilityMode: 'labeled' as const,
          }
        : null)}
    >
      {preferences.order.map((id) => (
        <NativeTabs.Trigger
          key={id}
          name={id}
          hidden={!preferences.visible.includes(id)}
          contentStyle={{ backgroundColor: c.ground }}
        >
          <NativeTabs.Trigger.Label>
            {tabDetails[id].label}
          </NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon
            sf={tabDetails[id].icon}
            md={tabDetails[id].androidIcon}
          />
        </NativeTabs.Trigger>
      ))}
      <NativeTabs.Trigger
        name="more"
        contentStyle={{ backgroundColor: c.ground }}
      >
        <NativeTabs.Trigger.Label>{meTab.label}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={meTab.icon} md={meTab.androidIcon} />
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
