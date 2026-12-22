/**
 * Shows the App in the user's language where NSH misses the translation the
 * App has of it (`missedTranslation`). Only the language shown changes: the
 * device's time zone, hour cycle and other regional settings stay.
 */
import { effect, locale, localeSettings, untracked } from 'nsh';
import { availableLocales, setLocale } from 'nsh/i18n';
import { missedTranslation } from './language-match';

/** The device's own language, as this module loads. */
const device = untracked(locale);

/** The translation this module had NSH show. */
let shown: string | null = null;

/** The languages after the one shown, when that was decided. */
let others = '';

function followLanguages(): void {
  const now = locale();
  const available = availableLocales();
  const { languages } = localeSettings();
  // NSH puts a language it was told to show first, sometimes a step late.
  const rest = languages.filter((language) => language !== now);
  const before = others;
  others = rest.join();
  if (now === shown) {
    // Nothing changed since: `now` may stand for a tag the App chose.
    if (others === before) return;
    const missed = missedTranslation(rest, available);
    if (missed !== now) setLocale(missed);
    shown = missed;
    return;
  }
  // The device's language or one the App chose: only a tag NSH finds no
  // translation for needs help, so any other choice stays as it is.
  shown = missedTranslation(
    now === device ? languages : [now, ...rest],
    available,
  );
  if (shown !== null) setLocale(shown);
}

/** Follows the device's languages, until the App sets one of its own
 * (`setLocale`) and again once it sets none. `mount` calls it before the
 * App draws. */
export function followLanguage(): void {
  untracked(followLanguages);
  effect(followLanguages);
}

/** Shows a shell UI in the language its user picked, whatever the device's
 * is or becomes; `null` follows the device again. */
export function showLanguage(language: string | null): void {
  shown = null;
  setLocale(language);
  untracked(followLanguages);
}
