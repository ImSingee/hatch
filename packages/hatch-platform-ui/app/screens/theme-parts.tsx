/** What the pickers of a theme and an accent share: Me's, and an App's. */
import { View } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import { Icon, IconCheck, List, ListItem, Row } from '@hatch/ui';
import type { AccentChoice, ThemeChoice } from '../core/account';

/** An accent the instance offers, by the name it stores. */
export function accentName(name: string): string {
  switch (name) {
    case 'indigo':
      return t('appearance.accentIndigo');
    case 'teal':
      return t('appearance.accentTeal');
    case 'clay':
      return t('appearance.accentClay');
    case 'violet':
      return t('appearance.accentViolet');
    default:
      return name;
  }
}

/** One choice, with the colour it shows. */
export type SwatchOption = {
  value: string;
  title: string;
  description?: string;
  color: string;
  disabled?: boolean;
};

export function accentOption(accent: AccentChoice): SwatchOption {
  return {
    value: accent.name,
    title: accentName(accent.name),
    color: accent.color,
  };
}

export function themeOption(theme: ThemeChoice): SwatchOption {
  return {
    value: theme.id,
    title: theme.name,
    description: [
      theme.appearance === 'dark'
        ? t('appearance.dark')
        : t('appearance.light'),
      theme.source === 'custom' ? t('appearance.custom') : null,
      theme.valid ? null : t('appearance.invalid'),
    ]
      .filter(Boolean)
      .join(' · '),
    color: theme.primary,
    disabled: !theme.valid,
  };
}

/** A list to pick one of; `chosen` may be none of them. */
export function SwatchList(props: {
  options: readonly SwatchOption[];
  chosen: string | null;
  disabled: boolean;
  onPick: (value: string) => void;
}): JSX.Element {
  return (
    <List
      items={props.options}
      getKey={(option) => option.value}
      renderItem={(option) => (
        <ListItem
          title={option().title}
          description={option().description}
          disabled={props.disabled || option().disabled}
          control={
            <Row gap="sm" align="center">
              {props.chosen === option().value ? (
                <Icon icon={IconCheck} tone="accent" label={t('me.chosen')} />
              ) : null}
              <View
                class="size-5 rounded-full border border-border"
                style={{ backgroundColor: option().color }}
              />
            </Row>
          }
          chevron={false}
          onPress={() => props.onPick(option().value)}
        />
      )}
    />
  );
}
