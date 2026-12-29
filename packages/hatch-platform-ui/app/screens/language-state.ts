/**
 * The user's language on every client (`UpdateInterfacePreferences`, the
 * Web's Settings → Appearance → Language): read once a user signs in, shown
 * in the UI (`apply`), and handed to the host (`language.changed`) so
 * its own screens follow. Until the user picks one, each client follows its
 * device; so does the UI once the user signs out, or when the language of a
 * user who just signed in cannot be read, and a host that does not say what it
 * keeps (`hello`). One that does forgets it itself.
 */
import { signal, untracked } from 'nsh';
import type { Language } from '../core/account';
import { isCancelled } from '../core/errors';
import { oneAtATime } from '../core/promises';
import type { Ctx } from './ctx';

export type LanguageState = {
  /** The language the user picked; `null` while they picked none,
   * `undefined` until it was read. */
  language: () => Language | null | undefined;
  /** Why it could not be read. */
  failed: () => unknown;
  /** Reads it again. */
  load(): Promise<void>;
  /** Makes `language` the user's on every client, `null` none: each follows
   * its device. Throws when the instance refused it. */
  set(language: Language | null): Promise<void>;
  /** Signed out: the UI follows the device again, and the host unless it
   * keeps the language itself. */
  dispose(): void;
};

export function createLanguage(
  ctx: Pick<Ctx, 'instance' | 'host'>,
  /** Shows the UI in the language (`showLanguage`); `null` follows the
   * device. */
  apply: (language: Language | null) => void,
  /** The language the host kept from before (`hello`), which the UI shows
   * already; `undefined` when it keeps none. */
  kept?: Language | null,
): LanguageState {
  const language = signal<Language | null | undefined>(undefined);
  const failed = signal<unknown>(null);
  const controller = new AbortController();
  /** Counts the languages shown: a read is older than any shown after it
   * began (the user's own pick). */
  let shown = 0;
  /** Tells the host, unless it was told this already. */
  let told = kept;
  const tell = (next: Language | null) => {
    if (told === next) return;
    told = next;
    ctx.host.languageChanged?.(next);
  };
  const show = (next: Language | null) => {
    shown++;
    language.set(next);
    failed.set(null);
    apply(next);
    tell(next);
  };
  return {
    language,
    failed,
    // One at a time: a page may change it while the first read is out, and
    // the later read's answer is the one that stays.
    load: oneAtATime(async () => {
      const before = shown;
      failed.set(null);
      try {
        const next = await ctx.instance.language(controller.signal);
        if (shown === before && !controller.signal.aborted) show(next);
      } catch (error) {
        if (shown === before && !isCancelled(error)) {
          failed.set(error);
          // Nothing shown for this user yet: a host that does not say what
          // it keeps may still show the last user's language. One that does
          // shows what the UI shows.
          if (shown === 0 && kept === undefined) tell(null);
        }
      }
    }),
    async set(next) {
      if (untracked(language) === next) return;
      const saved = await ctx.instance.setLanguage(next, controller.signal);
      if (!controller.signal.aborted) show(saved ?? next);
    },
    dispose() {
      controller.abort();
      apply(null);
      if (kept === undefined) tell(null);
    },
  };
}
