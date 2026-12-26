/**
 * Server Functions for themes (Web UI): the signed-in user's own active
 * theme, accent and dock labels, the themes they gave single Apps, and the
 * shared library of custom themes.
 */
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { authMiddleware, requireSession } from './auth';
import {
  createTheme,
  deleteTheme,
  getTheme,
  listAppThemes,
  listThemes,
  resetAppTheme,
  resolveEntry,
  setAppTheme,
  setThemeAccent,
  updateCustomTheme,
  updateTheme,
  type AppThemeState,
  type ThemeEntry,
  type ThemeState,
  type ThemedApp,
} from './theme-settings';
import { ThemeValidationError } from './theme-errors';
import { idSchema } from './validation';
import type {
  ResolvedTheme,
  ThemeProblem,
} from '../../packages/hatch-design-tokens/src';

/**
 * The user's theme state with their theme resolved, as the Web UI draws it,
 * and the user it belongs to so a cached copy can be checked.
 */
export type WebTheme = ThemeState & { resolved: ResolvedTheme; userId: string };

async function webTheme(userId: string): Promise<WebTheme> {
  const { theme, resolved } = await getTheme(userId, { resolve: true });
  return { ...theme, resolved: resolved!, userId };
}

/** The signed-in user's theme. The sign-in page draws this browser's cache. */
export const getThemeFn = createServerFn({ method: 'GET' })
  .middleware([authMiddleware])
  .handler(async () => webTheme((await requireSession()).user.id));

export const setThemeAccentFn = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator((accent: string | null) =>
    z.string().min(1).max(32).nullable().parse(accent),
  )
  .handler(async ({ data }) => {
    const { user } = await requireSession();
    await (data === null
      ? updateTheme(user.id, { accent: null })
      : setThemeAccent(user.id, data));
    return webTheme(user.id);
  });

export const setDockLabelsFn = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator((shown: boolean) => z.boolean().parse(shown))
  .handler(async ({ data }) => {
    const { user } = await requireSession();
    await updateTheme(user.id, { dockLabels: data });
    return webTheme(user.id);
  });

const themeId = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]*$/);

/** The shared theme library: presets, then custom themes. */
export const listThemesFn = createServerFn({ method: 'GET' })
  .middleware([authMiddleware])
  .handler(() => listThemes());

/** Make a theme of the library the one the user's clients draw. */
export const activateThemeFn = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator((id: string) => themeId.parse(id))
  .handler(async ({ data }) => {
    const { user } = await requireSession();
    await updateTheme(user.id, { theme: data });
    return webTheme(user.id);
  });

/** The theme one App draws for the user, with every token resolved. */
export type WebAppTheme = AppThemeState & {
  app: ThemedApp;
  resolved: ResolvedTheme;
};

/** The Apps the user gave a theme or an accent of their own. */
export type WebAppThemes = { userId: string; apps: WebAppTheme[] };

async function webAppThemes(userId: string): Promise<WebAppThemes> {
  return {
    userId,
    apps: (await listAppThemes(userId)).map((state) => ({
      ...state,
      resolved: resolveEntry(state.theme, state.accent),
    })),
  };
}

export const getAppThemesFn = createServerFn({ method: 'GET' })
  .middleware([authMiddleware])
  .handler(async () => webAppThemes((await requireSession()).user.id));

/** Change the theme or the accent of one App; null clears that part. */
export const setAppThemeFn = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator(
    (input: {
      appId: string;
      theme?: string | null;
      accent?: string | null;
    }) =>
      z
        .object({
          appId: idSchema,
          theme: themeId.nullable().optional(),
          accent: z.string().min(1).max(32).nullable().optional(),
        })
        .parse(input),
  )
  .handler(async ({ data: { appId, ...change } }) => {
    const { user } = await requireSession();
    await setAppTheme(user.id, appId, change);
    return webAppThemes(user.id);
  });

/** The App follows the user's own theme again. */
export const resetAppThemeFn = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator((appId: string) => idSchema.parse(appId))
  .handler(async ({ data }) => {
    const { user } = await requireSession();
    await resetAppTheme(user.id, data);
    return webAppThemes(user.id);
  });

/**
 * A rejected document is an answer, not an error: the editor shows each
 * problem next to its field, translated from its code.
 */
export type SaveThemeResult =
  | { ok: true; theme: ThemeEntry }
  | { ok: false; problems: ThemeProblem[] };

/** Save a custom theme: a new one, or a whole replacement of `id`. */
export const saveThemeFn = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ id: themeId.optional(), document: z.unknown() }).parse(input),
  )
  .handler(async ({ data }): Promise<SaveThemeResult> => {
    try {
      const theme = data.id
        ? await updateCustomTheme(
            (await requireSession()).user.id,
            data.id,
            data.document,
          )
        : await createTheme(data.document);
      return { ok: true, theme };
    } catch (error) {
      if (error instanceof ThemeValidationError)
        return { ok: false, problems: error.problems };
      throw error;
    }
  });

export const deleteThemeFn = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator((id: string) => themeId.parse(id))
  .handler(async ({ data }) => {
    await deleteTheme((await requireSession()).user.id, data);
    return { deleted: data };
  });
