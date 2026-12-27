import { View } from 'nsh';
import type { ThemeDocument } from '../core/theme-document';
import { colorStyle } from './ColorField';

/** A small picture of a theme: its ground, a card with text, and its primary
 * colour. Colours only, so screen readers pass over it. */
export function ThemePicture(props: {
  document: ThemeDocument;
  /** `lg` in the editor, `sm` in a row. */
  size: 'sm' | 'lg';
}) {
  const large = props.size === 'lg';
  const color = (key: keyof ThemeDocument['colors']) =>
    props.document.colors[key];
  return (
    <View
      class={`overflow-hidden border border-border justify-end ${large ? 'h-24 self-stretch rounded-(--radius-md) px-4' : 'h-10 w-16 rounded-(--radius-sm) px-1.5'}`}
      style={colorStyle(color('background'))}
      importantForAccessibility="no-hide-descendants"
    >
      <View
        class={`border border-b-0 ${large ? 'h-19 gap-2 rounded-t-(--radius-sm) p-3' : 'h-8 gap-1 rounded-t-(--radius-xs) p-1'}`}
        style={{
          ...colorStyle(color('card')),
          borderColor: colorStyle(color('border')).backgroundColor,
        }}
      >
        <View
          class={`w-3/4 rounded-full ${large ? 'h-1.5' : 'h-1'}`}
          style={colorStyle(color('foreground'))}
        />
        <View
          class={`w-1/2 rounded-full ${large ? 'h-1.5' : 'h-1'}`}
          style={colorStyle(color('muted-foreground'))}
        />
        <View
          class={`mt-auto rounded-full ${large ? 'h-3 w-10' : 'h-1.5 w-4'}`}
          style={colorStyle(color('primary'))}
        />
      </View>
    </View>
  );
}
