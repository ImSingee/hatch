import { Badge } from '@mantine/core';
import { IconCheck } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { useI18n } from '~i18n';
import type { ThemeEntry } from '~server/theme-settings';
import type { ThemeDocument } from '../../../packages/hatch-design-tokens/src';
import classes from './theme-option.module.css';

/** A small picture of a theme: its ground, a card and its primary. */
export function ThemePreview({ document }: { document: ThemeDocument }) {
  const colors = document.colors ?? ({} as ThemeDocument['colors']);
  return (
    <span
      className={classes.preview}
      style={{ backgroundColor: colors.background }}
      aria-hidden
    >
      <span
        className={classes.previewCard}
        style={{ backgroundColor: colors.card, borderColor: colors.border }}
      >
        <span
          className={classes.previewLine}
          style={{ backgroundColor: colors.foreground }}
        />
        <span
          className={classes.previewLineShort}
          style={{ backgroundColor: colors['muted-foreground'] }}
        />
        <span
          className={classes.previewButton}
          style={{ backgroundColor: colors.primary }}
        />
      </span>
    </span>
  );
}

/** One theme to choose from, as a radio drawn as a card with its picture. */
export function ThemeOption({
  group,
  value,
  name,
  theme,
  checked,
  disabled,
  onChoose,
  children,
}: {
  /** The radio group the card belongs to. */
  group: string;
  value: string;
  /** The card's caption: the theme's name, or what choosing it means. */
  name: string;
  /** The theme the card shows. */
  theme: ThemeEntry;
  checked: boolean;
  disabled: boolean;
  onChoose: () => void;
  /** More controls of the card, over its picture. */
  children?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div className={classes.option}>
      <label className={classes.optionLabel}>
        <input
          type="radio"
          name={group}
          className={classes.input}
          value={value}
          checked={checked}
          disabled={disabled}
          onChange={onChoose}
        />
        <ThemePreview document={theme.document} />
        <span className={classes.caption}>
          <span className={classes.name}>{name}</span>
          {checked ? (
            <IconCheck
              size={16}
              stroke={3}
              className={classes.check}
              aria-hidden
            />
          ) : null}
        </span>
        <span className={classes.badges}>
          <Badge size="xs" variant="light" color="gray">
            {t(
              theme.appearance === 'dark'
                ? 'appearance.themes.dark'
                : 'appearance.themes.light',
            )}
          </Badge>
          {theme.source === 'custom' ? (
            <Badge size="xs" variant="light" color="gray">
              {t('appearance.themes.custom')}
            </Badge>
          ) : null}
          {theme.valid ? null : (
            <Badge size="xs" variant="light" color="red">
              {t('appearance.themes.invalid')}
            </Badge>
          )}
        </span>
      </label>
      {children}
    </div>
  );
}
