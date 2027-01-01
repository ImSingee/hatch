import { View } from 'nsh';
import type { ThemeDocument } from '../core/theme-document';
import { colorStyle } from './ColorField';

/** A small picture of a theme: its ground, a card with text, and its primary
 * colour. Colours only, so screen readers pass over it. */
export function ThemePicture(props: {
  document: ThemeDocument;
  /** `lg` in the editor, `md` on a card to choose, `sm` in a row. */
  size: 'sm' | 'md' | 'lg';
}) {
  const large = props.size !== 'sm';
  const color = (key: keyof ThemeDocument['colors']) =>
    props.document.colors[key];
  return (
    <View
      class={`overflow-hidden border border-border justify-end ${large ? `${props.size === 'lg' ? 'h-24 px-4' : 'h-18 px-3'} self-stretch rounded-(--radius-md)` : 'h-10 w-16 rounded-(--radius-sm) px-1.5'}`}
      style={colorStyle(color('background'))}
      importantForAccessibility="no-hide-descendants"
    >
      <View
        class={`border border-b-0 ${large ? `${props.size === 'lg' ? 'h-19 gap-2 p-3' : 'h-14 gap-1.5 p-2.5'} rounded-t-(--radius-sm)` : 'h-8 gap-1 rounded-t-(--radius-xs) p-1'}`}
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
