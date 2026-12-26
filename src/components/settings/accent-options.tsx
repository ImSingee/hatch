import { IconCheck } from '@tabler/icons-react';
import { type PlainTranslationKey, useI18n } from '~i18n';
import type { ThemeState } from '~server/theme-settings';
import type { AccentName } from '~ui/theme';
import classes from './accent-options.module.css';

/** Display name of each accent; the stored value stays the token name. */
export const ACCENT_LABELS = {
  indigo: 'appearance.accent.indigo',
  teal: 'appearance.accent.teal',
  clay: 'appearance.accent.clay',
  violet: 'appearance.accent.violet',
} as const satisfies Record<AccentName, PlainTranslationKey>;

/** The radio value of "no accent". */
const NO_ACCENT = 'theme';

/** The accents as swatches, and the choice of none. */
export function AccentOptions({
  group,
  labelledBy,
  accents,
  none,
  selected,
  disabled,
  onChoose,
}: {
  /** The radio group the swatches form. */
  group: string;
  labelledBy: string;
  accents: ThemeState['accents'];
  /** What choosing no accent is called, and the colour drawn then. */
  none: { label: string; color: string };
  selected: AccentName | null;
  disabled: boolean;
  onChoose: (accent: AccentName | null) => void;
}) {
  const { t } = useI18n();
  const options = [
    ...accents.map((accent) => ({
      value: accent.name as string,
      accent: accent.name as AccentName | null,
      color: accent.color,
      label: t(ACCENT_LABELS[accent.name]),
    })),
    { value: NO_ACCENT, accent: null, ...none },
  ];
  return (
    <div
      role="radiogroup"
      aria-labelledby={labelledBy}
      className={classes.swatches}
    >
      {options.map((option) => (
        <label key={option.value} className={classes.swatch}>
          <input
            type="radio"
            name={group}
            className={classes.input}
            value={option.value}
            checked={option.accent === selected}
            disabled={disabled}
            onChange={() => onChoose(option.accent)}
          />
          <span
            className={classes.dot}
            style={{ backgroundColor: option.color }}
          >
            {option.accent === selected ? (
              <IconCheck size={18} stroke={3} aria-hidden />
            ) : null}
          </span>
          <span className={classes.name}>{option.label}</span>
        </label>
      ))}
    </div>
  );
}
