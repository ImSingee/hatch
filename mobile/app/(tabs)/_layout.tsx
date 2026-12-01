import { NativeTabs } from 'expo-router/native-tabs';
import { useNavigationPreferences } from '../../src/state/navigation';
import { meTab, tabDetails } from '../../src/ui/navigation';
import { useTabBarStyle } from '../../src/ui/tab-bar';
import { usePalette } from '../../src/ui/theme-context';

// The system tab bar: Home, Apps, Agent and Me by default. Which sections sit
// in it, and in what order, stays the user's choice (Tabs & start page).
export default function TabLayout() {
  const { preferences } = useNavigationPreferences();
  const c = usePalette();
  const tabBar = useTabBarStyle();
  return (
    <NativeTabs {...tabBar} minimizeBehavior="onScrollDown">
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
