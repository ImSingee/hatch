/** Themes as cards and accents as swatches to choose from, for Hatch and for
 * one App. */
import { Text, View, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import { Badge, Each, Icon, IconCheck, If } from '@hatch/ui';
import { Glyph } from '@hatch/ui/surfaces';
import type { AccentChoice, ThemeChoice } from '../../core/account';
import { ThemePicture } from '../ThemePicture';

export function accentText(name: string): string {
  switch (name) {
    case 'indigo':
      return t('web.appearance.accent.indigo');
    case 'teal':
      return t('web.appearance.accent.teal');
    case 'clay':
      return t('web.appearance.accent.clay');
    case 'violet':
      return t('web.appearance.accent.violet');
    default:
      return name;
  }
}

/** One of the themes to choose from. */
export type ThemeCard = {
  key: string;
  /** Its caption, where that is not the theme's own name. */
  name?: string;
  theme: ThemeChoice;
};

export function ThemeOptions(props: {
  label: string;
  cards: readonly ThemeCard[];
  chosen: string;
  disabled: boolean;
  onChoose: (key: string) => void;
  /** Over a card's picture: what else can be done with the theme. */
  more?: (theme: () => ThemeCard) => JSX.Element;
}) {
  return (
    <View
      class="grid gap-2.5 self-stretch"
      style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(168px, 1fr))' }}
      role="radiogroup"
      accessibilityLabel={props.label}
    >
      <Each of={props.cards} key={(card) => card.key}>
        {(card) => {
          const on = () => card().key === props.chosen;
          const theme = () => card().theme;
          const name = () => card().name ?? theme().name;
          return (
            <View>
              <BaseButton
                // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role, jsx-a11y/role-has-required-aria-props -- NSH has no input element; accessibilityState says which one is on.
                role="radio"
                accessibilityLabel={name()}
                accessibilityState={{ checked: on() }}
                disabled={props.disabled || !theme().valid}
                class={`gap-1.5 rounded-(--radius-lg) border p-1.5 hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${on() ? 'border-primary' : 'border-hairline'}`}
                onPress={() => props.onChoose(untracked(card).key)}
              >
                <If when={theme().document} else={<View class="h-18" />}>
                  {(document) => (
                    <ThemePicture document={document()} size="md" />
                  )}
                </If>
                <View class="flex-row items-center justify-between gap-1 px-1">
                  <Text class="min-w-0 shrink truncate text-body font-label text-foreground">
                    {name()}
                  </Text>
                  <If when={on()}>
                    <Icon icon={IconCheck} size="sm" tone="accent" />
                  </If>
                </View>
                <View class="flex-row flex-wrap gap-1 px-1 pb-1">
                  <Badge
                    label={
                      theme().appearance === 'dark'
                        ? t('web.appearance.themes.dark')
                        : t('web.appearance.themes.light')
                    }
                  />
                  <If when={theme().source === 'custom'}>
                    <Badge label={t('web.appearance.themes.custom')} />
                  </If>
                  <If when={!theme().valid}>
                    <Badge
                      tone="danger"
                      label={t('web.appearance.themes.invalid')}
                    />
                  </If>
                </View>
              </BaseButton>
              {props.more ? (
                <View class="absolute right-2.5 top-2.5 rounded-full bg-card">
                  {props.more(card)}
                </View>
              ) : null}
            </View>
          );
        }}
      </Each>
    </View>
  );
}

/** The accents, and last the choice of none (`''`). */
export function AccentOptions(props: {
  label: string;
  accents: readonly AccentChoice[];
  /** What choosing none is called, and the colour drawn then. */
  none: { label: string; color: string };
  chosen: string;
  disabled: boolean;
  onChoose: (name: string) => void;
}) {
  const options = () => [
    ...props.accents.map(({ name, color }) => ({
      name,
      color,
      label: accentText(name),
    })),
    { name: '', ...props.none },
  ];
  return (
    <View
      class="flex-row flex-wrap gap-2.5"
      role="radiogroup"
      accessibilityLabel={props.label}
    >
      <Each of={options()} key={(option) => option.name}>
        {(option) => {
          const on = () => option().name === props.chosen;
          return (
            <BaseButton
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role, jsx-a11y/role-has-required-aria-props -- NSH has no input element; accessibilityState says which one is on.
              role="radio"
              accessibilityLabel={option().label}
              accessibilityState={{ checked: on() }}
              disabled={props.disabled}
              class={`min-w-21 items-center gap-1.5 rounded-(--radius-lg) border p-3 hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${on() ? 'border-hairline bg-surface-hover' : 'border-transparent'}`}
              onPress={() => props.onChoose(untracked(option).name)}
            >
              <View
                class="size-10 items-center justify-center rounded-full"
                style={{ backgroundColor: option().color }}
              >
                <If when={on()}>
                  <Glyph icon={IconCheck} size="md" color="tile-foreground" />
                </If>
              </View>
              <Text class="text-body font-label text-foreground">
                {option().label}
              </Text>
            </BaseButton>
          );
        }}
      </Each>
    </View>
  );
}
