/** The user's theme, which Me's overview and the appearance page show: one
 * read for both, so a save shows on the other, one made just before going back
 * too. */
import { effect, signal, untracked } from 'nsh';
import type { ThemeSettings } from '../core/account';
import type { Ctx } from './ctx';
import { createRead } from './read';
import type { Read } from './read';

export type ThemeState = Read<ThemeSettings> & {
  saving: () => boolean;
  /** Saves a pick and has the host draw it; throws when the instance refused
   * it. */
  save: (change: { theme: string } | { accent: string }) => Promise<void>;
};

/** Reads again when a theme was picked, edited or deleted, here or on another
 * device. */
export function followThemes(
  ctx: Ctx,
  read: Pick<Read<unknown>, 'follow'>,
): void {
  const { changes } = ctx.appThemes;
  let seen = untracked(changes);
  effect(() => {
    if (changes() === seen) return;
    seen = changes();
    void untracked(read.follow);
  });
}

export function createThemeState(ctx: Ctx): ThemeState {
  const read = createRead(ctx, (stop) => ctx.instance.themeSettings(stop));
  followThemes(ctx, read);
  const saving = signal(false);
  return {
    ...read,
    saving,
    async save(change) {
      if (untracked(saving)) return;
      saving.set(true);
      try {
        read.put(await ctx.instance.setTheme(change));
        // The host reads the theme again and draws it, here and in Apps.
        ctx.host.themeChanged?.();
      } finally {
        saving.set(false);
      }
    },
  };
}
