import { View } from 'nsh';
import type { JSX } from 'nsh';

/** The Desk's ground on a phone: three quiet shapes behind a page. */
export function PhoneGround(): JSX.Element {
  return (
    <View
      class="absolute inset-0 overflow-hidden bg-background"
      style={{ pointerEvents: 'none' }}
      importantForAccessibility="no-hide-descendants"
    >
      <View class="absolute -top-37.5 -right-42.5 size-110 rounded-full bg-ground-accent" />
      <View
        class="absolute -bottom-25 -left-35 h-80 w-90 bg-ground-warm"
        style={{ borderRadius: 90, transform: [{ rotate: '-12deg' }] }}
      />
      <View
        class="absolute top-130 -right-17.5 size-47.5 bg-ground-fresh"
        style={{ borderRadius: 48, transform: [{ rotate: '18deg' }] }}
      />
    </View>
  );
}
