/** The names of a theme's colours, and what is wrong with a theme in words. */
import { locale } from 'nsh';
import { t } from 'nsh/i18n';
import type { ThemeColor, ThemeProblem } from '../core/theme-document';

const COLORS: Record<ThemeColor, () => string> = {
  background: () => t('appearance.color.background'),
  foreground: () => t('appearance.color.foreground'),
  card: () => t('appearance.color.card'),
  primary: () => t('appearance.color.primary'),
  secondary: () => t('appearance.color.secondary'),
  muted: () => t('appearance.color.muted'),
  'muted-foreground': () => t('appearance.color.mutedForeground'),
  border: () => t('appearance.color.border'),
  destructive: () => t('appearance.color.destructive'),
};

/** What the instance derives from those and checks for contrast. */
const DERIVED: Record<string, () => string> = {
  'primary-foreground': () => t('appearance.role.primaryForeground'),
  'primary-text': () => t('appearance.role.primaryText'),
  'primary-ink': () => t('appearance.role.primaryInk'),
  'primary-tint': () => t('appearance.role.primaryTint'),
  'primary-tint-strong': () => t('appearance.role.primaryTintStrong'),
  'destructive-foreground': () => t('appearance.role.destructiveForeground'),
  'destructive-text': () => t('appearance.role.destructiveText'),
  'destructive-ink': () => t('appearance.role.destructiveInk'),
  'destructive-strong': () => t('appearance.role.destructiveStrong'),
  'destructive-tint': () => t('appearance.role.destructiveTint'),
  'destructive-tint-strong': () => t('appearance.role.destructiveTintStrong'),
  'red-text': () => t('appearance.role.redText'),
  'orange-text': () => t('appearance.role.orangeText'),
  'amber-text': () => t('appearance.role.amberText'),
  'green-text': () => t('appearance.role.greenText'),
  'teal-text': () => t('appearance.role.tealText'),
  'blue-text': () => t('appearance.role.blueText'),
  'violet-text': () => t('appearance.role.violetText'),
  'pink-text': () => t('appearance.role.pinkText'),
  'warning-ink': () => t('appearance.role.warningInk'),
  'success-ink': () => t('appearance.role.successInk'),
  'info-ink': () => t('appearance.role.infoInk'),
  'working-ink': () => t('appearance.role.workingInk'),
};

const ROLES: Record<string, () => string> = { ...COLORS, ...DERIVED };

const FIELDS: Record<string, () => string> = {
  name: () => t('appearance.editor.name'),
  appearance: () => t('appearance.editor.appearance'),
  radius: () => t('appearance.editor.radius'),
  'fonts.sans': () => t('appearance.editor.fontSans'),
  'fonts.mono': () => t('appearance.editor.fontMono'),
};

export const colorName = (color: ThemeColor) => COLORS[color]();

/** A role this build has no word for keeps the instance's name. */
const roleName = (role: string) => ROLES[role]?.() ?? role;

const fieldName = (path: string) =>
  path.startsWith('colors.')
    ? roleName(path.slice('colors.'.length))
    : (FIELDS[path]?.() ?? path);

export function problemText(problem: ThemeProblem): string {
  const field = fieldName(problem.path);
  switch (problem.code) {
    case 'low_contrast':
      return t('appearance.problem.lowContrast', {
        foreground: roleName(problem.foreground),
        background: roleName(problem.background),
        ratio: new Intl.NumberFormat(locale(), {
          maximumFractionDigits: 2,
        }).format(problem.ratio),
      });
    case 'unknown_key':
      return t('appearance.problem.unknownKey', { field });
    case 'missing_key':
      return t('appearance.problem.missingKey', { field });
    case 'invalid_color':
      return t('appearance.problem.invalidColor', { field });
    case 'invalid_value':
      return t('appearance.problem.invalidValue', { field });
    case 'unknown_font':
      return t('appearance.problem.unknownFont', { field });
    default:
      return t('appearance.problem.invalidDocument');
  }
}
