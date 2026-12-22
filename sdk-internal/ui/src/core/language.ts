/**
 * Shows the App in the user's language where NSH misses the translation the
 * App has of it (`missedTranslation`). Only the language shown changes: the
 * device's time zone, hour cycle and other regional settings stay.
 */
import { effect, locale, localeSettings, untracked } from 'nsh';
import { availableLocales, setLocale } from 'nsh/i18n';
import { missedTranslation } from './language-match';

/** The translation this module had NSH show. */
let shown: string | null = null;
/** The user picked a language in the shell UI (`showLanguage`). */
let picked = false;

function followDevice(): void {
  const now = locale();
  const available = availableLocales();
  let { languages } = localeSettings();
  if (picked) return;
  if (now !== shown && available.includes(now)) {
    // The App chose it, or it is the device's and NSH finds it.
    shown = null;
    return;
  }
  // NSH puts the language it was told to show before the device's.
  if (now === shown && languages[0] === now) languages = languages.slice(1);
  const missed = missedTranslation(languages, available);
  if (now !== missed && (missed !== null || shown !== null)) setLocale(missed);
  shown = missed;
}

/** Follows the device's languages, until the App sets one of its own
 * (`setLocale`) and again once it sets none. `mount` calls it before the
 * App draws. */
export function followLanguage(): void {
  untracked(followDevice);
  effect(followDevice);
}

/** Shows a shell UI in the language its user picked, whatever the device's
 * is or becomes; `null` follows the device again. */
export function showLanguage(language: string | null): void {
  picked = language !== null;
  shown = null;
  setLocale(language);
  if (!picked) untracked(followDevice);
}
