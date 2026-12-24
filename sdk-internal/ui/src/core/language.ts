/**
 * Shows the App in the user's language where NSH misses the translation the
 * App has of it (`missedTranslation`), and has `locale()`, which dates and
 * numbers follow, name the language shown where the device's names another
 * (`languageBesideLocale`). Only the language changes: the device's time
 * zone, hour cycle and other regional settings stay.
 */
import { effect, locale, localeSettings, untracked } from 'nsh';
import { availableLocales, setLocale } from 'nsh/i18n';
import { languageBesideLocale, missedTranslation } from './language-match';

/** The device's own language, as this module loads. */
const device = untracked(locale);

/** The language this module had NSH show. */
let shown: string | null = null;

/** The languages after the one shown, when that was decided. */
let others = '';

/** What to have NSH show for the device's `languages`; `null` leaves it to
 * NSH, and `locale()` to the device. */
const forDevice = (languages: readonly string[], available: string[]) =>
  missedTranslation(languages, available) ??
  languageBesideLocale(languages, device, available);

function followLanguages(): void {
  const now = locale();
  const available = availableLocales();
  const { languages } = localeSettings();
  // NSH puts a language it was told to show first, a step late: until then
  // the list may still start with the one it was told before.
  if (now === shown && languages[0] !== now) return;
  const rest = languages.filter((language) => language !== now);
  if (now === shown) {
    // Nothing changed since: `now` may stand for a tag the App chose.
    if (rest.join() === others) return;
    const next = forDevice(rest, available);
    if (next !== now) setLocale(next);
    shown = next;
  } else {
    // The device's language or one the App chose: only a tag NSH finds no
    // translation for needs help, so any other choice stays as it is.
    shown =
      now === device
        ? forDevice(languages, available)
        : missedTranslation([now, ...rest], available);
    if (shown !== null) setLocale(shown);
  }
  // As the list reads once NSH shows it.
  others = rest.filter((language) => language !== shown).join();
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
