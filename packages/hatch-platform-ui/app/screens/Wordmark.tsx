/** Hatch's name with its egg, as the phone apps sign a page with it. */
import { Text, View } from 'nsh';

export function Wordmark() {
  return (
    <View
      class="flex-row items-center gap-2.5"
      accessible
      accessibilityLabel="Hatch"
    >
      <View class="h-5.5 w-4.25 rounded-full bg-primary" />
      <Text
        maxFontSizeMultiplier={1.4}
        class="text-title font-heading text-foreground"
      >
        hatch
      </Text>
    </View>
  );
}
