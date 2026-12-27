/**
 * The themes the user gave Apps of their own, for what this UI draws around
 * those Apps: their title bar, their loading and error messages and their
 * widgets' cards. The host draws the Apps themselves, and what is around
 * the whole window, in the same themes.
 */
import { computed, effect, signal, untracked } from 'nsh';
import type { AppThemeChange, AppThemeSettings } from '../core/account';
import { isCancelled } from '../core/errors';
import type { Instance } from '../core/instance';
import { oneAtATime } from '../core/promises';
import type { HostApi } from '../host/api';

export type AppThemes = {
  /** The App's theme, as `ThemeScope` takes it; `null` while it looks the
   * same as Hatch. */
  of: (appId: string) => string | null;
  /** Reads them again: they may have changed. */
  refresh: () => Promise<void>;
  /** A theme was picked, edited or deleted, here or elsewhere: the pages
   * that show themes read them again too. */
  changed: () => void;
  /** Counts those, for the pages to follow. */
  changes: () => number;
  /** Changes what the user gave an App, and has the host draw it. Throws
   * when the instance refused it. */
  change: (appId: string, change: AppThemeChange) => Promise<AppThemeSettings>;
  /** `appId()` names an App that has the whole window, in a theme of its
   * own: the host draws the bars around it in that theme meanwhile. Answers
   * how to stop. */
  fills: (appId: () => string | null) => () => void;
  dispose: () => void;
};

export function createAppThemes(ctx: {
  host: Pick<HostApi, 'themeChanged' | 'themeShown'>;
  instance: Instance;
  /** `@hatch/ui`'s: names a theme for `ThemeScope`, unless it is none. */
  defineTheme: (name: string, theme: unknown) => boolean;
}): AppThemes {
  const { host, instance, defineTheme } = ctx;
  const controller = new AbortController();
  const scopeOf = (appId: string) => `app ${appId}`;
  const known = signal<ReadonlySet<string>>(new Set());

  const read = async () => {
    // A host that draws every App in the user's theme.
    if (!host.themeShown) return;
    const listed = await instance.themedApps(controller.signal);
    const drawn = await Promise.all(
      listed.map(async ({ id: appId }) => {
        try {
          const theme = await instance.nativeTheme(appId, controller.signal);
          return defineTheme(scopeOf(appId), theme) ? appId : null;
        } catch (error) {
          if (isCancelled(error)) throw error;
          // As it was read last; the next read tries again.
          return untracked(known).has(appId) ? appId : null;
        }
      }),
    );
    known.set(new Set(drawn.filter((appId) => appId !== null)));
  };
  const refresh = oneAtATime(() =>
    read().catch((error: unknown) => {
      if (!isCancelled(error))
        console.warn(`platform-ui: no Apps' themes: ${String(error)}`);
    }),
  );

  const changes = signal(0);

  /** The parts of the UI an App may fill, the newest last. */
  const parts = signal<readonly (() => string | null)[]>([]);
  const shown = computed(() =>
    parts().reduce<string | null>((id, part) => part() ?? id, null),
  );
  let told: string | null = null;
  effect(() => {
    const appId = shown();
    if (appId === told) return;
    told = appId;
    host.themeShown?.(appId);
  });

  return {
    of: (appId) => (known().has(appId) ? scopeOf(appId) : null),
    refresh,
    changed() {
      void refresh();
      changes.set(untracked(changes) + 1);
    },
    changes,
    async change(appId, change) {
      const saved = await instance.setAppTheme(
        appId,
        change,
        controller.signal,
      );
      host.themeChanged?.();
      void refresh();
      return saved;
    },
    fills(appId) {
      parts.set([...untracked(parts), appId]);
      return () => parts.set(untracked(parts).filter((part) => part !== appId));
    },
    dispose: () => controller.abort(),
  };
}
