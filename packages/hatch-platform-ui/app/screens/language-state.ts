/**
 * The user's language on every client (`UpdateInterfacePreferences`, the
 * Web's Settings → Appearance → Language): read once a user signs in, shown
 * in the UI (`apply`), and handed to the host (`language.changed`, 1.4) so
 * its own screens follow. Until the user picks one, each client follows its
 * device; so do the UI and the host once the user signs out, or when the
 * language of a user who just signed in cannot be read.
 */
import { signal, untracked } from 'nsh';
import type { Language } from '../core/account';
import { isCancelled } from '../core/errors';
import { readOrder } from '../core/read-order';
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
  /** Signed out: the UI and the host follow the device again. */
  dispose(): void;
};

export function createLanguage(
  ctx: Pick<Ctx, 'instance' | 'host'>,
  /** Shows the UI in the language (`showLanguage`); `null` follows the
   * device. */
  apply: (language: Language | null) => void,
): LanguageState {
  const language = signal<Language | null | undefined>(undefined);
  const failed = signal<unknown>(null);
  const controller = new AbortController();
  const reads = readOrder();
  /** Tells the host, unless it was told this already. */
  let told: Language | null | undefined;
  const tell = (next: Language | null) => {
    if (told === next) return;
    told = next;
    ctx.host.languageChanged?.(next);
  };
  const show = (next: Language | null) => {
    language.set(next);
    failed.set(null);
    apply(next);
    tell(next);
  };
  return {
    language,
    failed,
    async load() {
      const read = reads.begin();
      failed.set(null);
      try {
        const next = await ctx.instance.language(controller.signal);
        if (!controller.signal.aborted && read.take()) show(next);
      } catch (error) {
        if (read.isLast() && !isCancelled(error)) {
          failed.set(error);
          // Nothing shown for this user yet: the host may still show the
          // last user's language.
          if (untracked(language) === undefined) tell(null);
        }
      }
    },
    async set(next) {
      if (untracked(language) === next) return;
      const saved = await ctx.instance.setLanguage(next, controller.signal);
      if (controller.signal.aborted) return;
      reads.changed();
      show(saved ?? next);
    },
    dispose() {
      controller.abort();
      apply(null);
      tell(null);
    },
  };
}
