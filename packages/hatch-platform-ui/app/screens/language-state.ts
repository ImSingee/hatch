/**
 * The user's language on every client (`UpdateInterfacePreferences`, the
 * Web's Settings → Appearance → Language): read once a user signs in, shown
 * in the UI (`apply`), and handed to the host (`language.changed`, 1.4) so
 * its own screens follow. Until the user picks one, each client follows its
 * device.
 */
import { signal, untracked } from 'nsh';
import type { Language } from '../core/account';
import { isCancelled } from '../core/errors';
import type { Ctx } from './ctx';

export type LanguageState = {
  /** The language the user picked; `null` while they picked none,
   * `undefined` until it was read. */
  language: () => Language | null | undefined;
  /** Why it could not be read. */
  failed: () => unknown;
  /** Reads it again. */
  load(): Promise<void>;
  /** Makes `language` the user's on every client; throws when the instance
   * refused it. */
  set(language: Language): Promise<void>;
  /** Signed out: the UI follows the device again. */
  dispose(): void;
};

export function createLanguage(
  ctx: Pick<Ctx, 'instance' | 'host'>,
  /** Shows the UI in the language (`setLocale`); `null` follows the
   * device. */
  apply: (language: Language | null) => void,
): LanguageState {
  const language = signal<Language | null | undefined>(undefined);
  const failed = signal<unknown>(null);
  const controller = new AbortController();
  /** Counts the languages shown: a read is older than any shown after it
   * began (the user's own pick). */
  let shown = 0;
  const show = (next: Language | null) => {
    shown++;
    language.set(next);
    failed.set(null);
    apply(next);
    ctx.host.languageChanged?.(next);
  };
  return {
    language,
    failed,
    async load() {
      const before = shown;
      try {
        const next = await ctx.instance.language(controller.signal);
        if (shown === before && !controller.signal.aborted) show(next);
      } catch (error) {
        if (shown === before && !isCancelled(error)) failed.set(error);
      }
    },
    async set(next) {
      if (untracked(language) === next) return;
      const saved = await ctx.instance.setLanguage(next, controller.signal);
      if (!controller.signal.aborted) show(saved ?? next);
    },
    dispose() {
      controller.abort();
      apply(null);
    },
  };
}
