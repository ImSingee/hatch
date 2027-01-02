/** Hatch's name with its egg, as the phone apps sign a page with it. */
import { Text, View } from 'nsh';

export function Wordmark() {
  return (
    <View
      class="flex-row items-center gap-2.5"
      accessible
      accessibilityLabel="Hatch"
    >
      <View class="w-4.25 items-center">
        {/* A circle made narrower: round corners alone draw a capsule. */}
        <View
          class="size-5.5 shrink-0 rounded-full bg-primary"
          style={{ transform: [{ scaleX: 0.77 }] }}
        />
      </View>
      <Text
        maxFontSizeMultiplier={1.4}
        class="text-title font-heading text-foreground"
      >
        hatch
      </Text>
    </View>
  );
}
