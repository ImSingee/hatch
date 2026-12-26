/** The language this browser showed last, under the React UI's key: both UIs
 * and the sign-in page start in it. */
import {
  LOCALE_STORAGE_KEY,
  detectLocale,
  isLocale,
} from '../../../src/i18n/locale';

export function storedLanguage(): string | null {
  try {
    const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
    return isLocale(saved) ? saved : null;
  } catch {
    return null;
  }
}

/** `null`: the user picked none, so the browser's own decides again. */
export function storeLanguage(language: unknown): void {
  try {
    if (isLocale(language)) localStorage.setItem(LOCALE_STORAGE_KEY, language);
    else if (language === null) localStorage.removeItem(LOCALE_STORAGE_KEY);
  } catch {
    // Storage is blocked: the choice lasts as long as the page.
  }
  if (isLocale(language) || language === null)
    document.documentElement.lang = detectLocale(language, navigator.languages);
}
