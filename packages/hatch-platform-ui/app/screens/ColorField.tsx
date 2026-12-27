import { View, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import { Button as BaseButton } from 'nsh/base';
import { Card, If, Slider, Stack, Text, TextField, signal } from '@hatch/ui';
import { fromHsb, parseColor, toHex, toHsb } from '../core/color';
import type { Hsb } from '../core/color';

/** The part a colour is painted in, or nothing while it is none. */
export function colorStyle(color: string): { backgroundColor?: string } {
  const parsed = parseColor(color);
  return parsed ? { backgroundColor: toHex(parsed) } : {};
}

/**
 * A colour, typed as a theme writes it (`#3F51C7`) or picked: the swatch
 * beside the field opens its hue, saturation and brightness under it.
 */
export function ColorField(props: {
  label: string;
  value: string;
  error?: string;
  onChange: (value: string) => void;
}) {
  const picking = signal(false);
  /** The last pick: black and grey have no hue of their own, so the sliders
   * would jump while the user drags one through them. */
  const picked = signal<{ color: string; at: Hsb } | null>(null);
  const at = (): Hsb => {
    const own = picked();
    if (own && own.color === props.value) return own.at;
    return toHsb(parseColor(props.value) ?? { r: 0, g: 0, b: 0 });
  };
  const pick = (change: Partial<Hsb>) => {
    const next = { ...untracked(at), ...change };
    const color = toHex(fromHsb(next));
    picked.set({ color, at: next });
    props.onChange(color);
  };
  return (
    <Stack gap="sm" align="stretch">
      <View class="flex-row items-end gap-2">
        <View class="min-w-0 flex-1">
          <TextField
            label={props.label}
            kind="code"
            value={props.value}
            onChange={props.onChange}
            // Marks the field; the words go under the row, so that the
            // swatch stays beside the field.
            error={props.error ? '' : undefined}
          />
        </View>
        <BaseButton
          onPress={() => picking.set(!picking())}
          accessibilityLabel={t('appearance.editor.pick', {
            color: props.label,
          })}
          accessibilityState={{ expanded: picking() }}
          class="size-9 items-center justify-center rounded-(--radius-md) border border-control-border active:opacity-70 pointer-coarse:size-11 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <View
            class="size-6 rounded-full border border-border"
            style={colorStyle(props.value)}
          />
        </BaseButton>
      </View>
      <If when={props.error}>
        {(error) => (
          <Text size="sm" tone="danger">
            {error()}
          </Text>
        )}
      </If>
      <If when={picking()}>
        <Card padding="md">
          <Stack gap="md" align="stretch">
            <Slider
              label={t('appearance.editor.hue')}
              max={359}
              value={Math.round(at().h) % 360}
              formatValue={(value) => `${value}°`}
              onChange={(h) => pick({ h })}
            />
            <Slider
              label={t('appearance.editor.saturation')}
              value={Math.round(at().s)}
              formatValue={(value) => `${value}%`}
              onChange={(s) => pick({ s })}
            />
            <Slider
              label={t('appearance.editor.brightness')}
              value={Math.round(at().b)}
              formatValue={(value) => `${value}%`}
              onChange={(b) => pick({ b })}
            />
          </Stack>
        </Card>
      </If>
    </Stack>
  );
}
