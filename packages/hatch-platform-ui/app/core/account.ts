/**
 * What the Me section reads of the instance, as the Web's settings and the
 * Mobile app read it: who is signed in (`AuthService.GetStatus`), the
 * instance's build (`ServerService.GetServerInfo`), the user's preferences
 * (`PreferenceService`) and their theme (`ThemeService`). Pure readers of
 * the Connect JSON answers.
 */
import { UiError } from './errors';
import { readThemeDocument } from './theme-document';
import type { ThemeDocument } from './theme-document';
import { record } from './types';

/** The signed-in user as the instance names them now. */
export type AccountUser = { id: string; name: string; email: string | null };

/** The instance's build: the commit it runs and when that was made, as the
 * Web's About shows it. The instance has no version number. */
export type ServerBuild = { commit: string | null; commitTime: string | null };

/** How a message sent while the Agent works is delivered. */
export type MessageMode = 'queue' | 'steer';

export const otherMode = (mode: MessageMode): MessageMode =>
  mode === 'steer' ? 'queue' : 'steer';

/** The languages the user may pick, as `UpdateInterfacePreferences` takes
 * them; `null` while they picked none (each client follows its device). */
export type Language = 'en' | 'zh-CN';

export const LANGUAGES: readonly Language[] = ['en', 'zh-CN'];

/** One theme of the shared library that the user may make theirs. */
export type ThemeChoice = {
  id: string;
  name: string;
  /** `preset` or `custom`. */
  source: string;
  appearance: 'light' | 'dark';
  /** The theme's own primary, `#RRGGBB`. */
  primary: string;
  /** A custom theme that no longer passes the rules cannot be picked. */
  valid: boolean;
  /** What it is made of; `null` when the instance sent nothing readable. */
  document: ThemeDocument | null;
};

/** An accent the instance offers. */
export type AccentChoice = { name: string; color: string };

/** What the user gave one App, and what it draws. */
export type AppThemeSettings = {
  /** `null` while the App follows the user's theme. */
  chosenTheme: ThemeChoice | null;
  /** `''` while it has no accent of its own. */
  chosenAccent: string;
  /** What it draws: not the chosen theme while that needs fixing, nor an
   * accent that does not read on the theme. */
  theme: ThemeChoice | null;
  accent: string;
};

/** A change to that; `null` follows the user's again, `reset` does for
 * both. */
export type AppThemeChange =
  | { theme: string | null }
  | { accent: string | null }
  | 'reset';

/** One change of the user's theme; the accent `''` is none. */
export type ThemeChange =
  | { theme: string }
  | { accent: string }
  | { dockLabels: boolean };

/** The user's theme and accent, and the accents they may pick. */
export type ThemeSettings = {
  theme: ThemeChoice | null;
  /** The accent picked, `''` while the theme shows its own primary. */
  accent: string;
  accents: readonly AccentChoice[];
  /** The accent shows in place of the theme's own primary. */
  accentOverridesPrimary: boolean;
  /** The Dock names its Apps. */
  dockLabels: boolean;
};

/** An App the user gave a theme or an accent. */
export type ThemedApp = {
  id: string;
  name: string;
  /** The id of the theme it was given, if any. */
  theme: string | null;
};

function invalid(what: string): UiError {
  return new UiError('invalid_response', `The instance sent no ${what}.`);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

const COLOR = /^#[0-9a-fA-F]{6}$/;

/** Reads `GetStatus`'s answer: the user of a session or an API key. */
export function readAccountUser(value: unknown): AccountUser {
  const status = record(value) ? value : {};
  const holder = record(status.session)
    ? status.session
    : record(status.apiKey)
      ? status.apiKey
      : null;
  const user = holder && record(holder.user) ? holder.user : null;
  const id = user ? text(user.id) : null;
  if (!user || !id) throw invalid('account');
  return {
    id,
    name: typeof user.name === 'string' ? user.name : '',
    email: text(user.email),
  };
}

/** Reads `GetServerInfo`'s answer. */
export function readServerBuild(value: unknown): ServerBuild {
  const server = record(value) && record(value.server) ? value.server : {};
  return { commit: text(server.commit), commitTime: text(server.commitTime) };
}

/** Reads `Get`/`UpdateAgentPreferences`' answer. */
export function readMessageMode(value: unknown): MessageMode {
  const preferences =
    record(value) && record(value.preferences) ? value.preferences : null;
  if (!preferences) throw invalid('preferences');
  return preferences.messageMode === 'queue' ? 'queue' : 'steer';
}

/** Reads `Get`/`UpdateInterfacePreferences`' answer: a language the UI
 * does not offer reads as none picked. */
export function readLanguage(value: unknown): Language | null {
  const preferences =
    record(value) && record(value.preferences) ? value.preferences : null;
  if (!preferences) throw invalid('preferences');
  return LANGUAGES.find((known) => known === preferences.language) ?? null;
}

function readThemeChoice(value: unknown): ThemeChoice | null {
  if (!record(value)) return null;
  const id = text(value.id);
  if (!id) return null;
  const name = text(value.name) ?? id;
  const document = readThemeDocument(value.document);
  return {
    id,
    name,
    source: text(value.source) ?? 'preset',
    appearance: value.appearance === 'dark' ? 'dark' : 'light',
    primary:
      typeof value.primary === 'string' && COLOR.test(value.primary)
        ? value.primary
        : '#000000',
    // Connect JSON leaves a false `valid` out.
    valid: value.valid === true,
    // A document need not name itself; the library names each.
    document: document && { ...document, name: document.name || name },
  };
}

/** Reads `GetTheme`'s and `SetTheme`'s answers: the state is `theme` in
 * both. */
export function readThemeSettings(value: unknown): ThemeSettings {
  const state = record(value) && record(value.theme) ? value.theme : null;
  if (!state) throw invalid('theme');
  const accents = Array.isArray(state.accents) ? state.accents : [];
  return {
    theme: readThemeChoice(state.theme),
    accent: typeof state.accent === 'string' ? state.accent : '',
    accents: accents.flatMap((entry) =>
      record(entry) &&
      text(entry.name) &&
      typeof entry.color === 'string' &&
      COLOR.test(entry.color)
        ? [{ name: entry.name as string, color: entry.color }]
        : [],
    ),
    accentOverridesPrimary: state.accentOverridesPrimary === true,
    dockLabels: state.dockLabels === true,
  };
}

/** Reads `GetAppTheme`'s, `SetAppTheme`'s and `ResetAppTheme`'s answers. */
export function readAppTheme(value: unknown): AppThemeSettings {
  const state = record(value) && record(value.theme) ? value.theme : null;
  if (!state) throw invalid('theme');
  return {
    chosenTheme: readThemeChoice(state.chosenTheme),
    chosenAccent: text(state.chosenAccent) ?? '',
    theme: readThemeChoice(state.theme),
    accent: text(state.accent) ?? '',
  };
}

/** Reads one page of `ListAppThemes`. */
export function readThemedApps(value: unknown): {
  apps: ThemedApp[];
  nextCursor: string | null;
} {
  if (!record(value)) throw invalid('themes');
  const themes = Array.isArray(value.themes) ? value.themes : [];
  return {
    apps: themes.filter(record).flatMap((entry) => {
      const id = text(entry.appId);
      if (!id) return [];
      const chosen = record(entry.chosenTheme) ? entry.chosenTheme : {};
      return [{ id, name: text(entry.appName) ?? id, theme: text(chosen.id) }];
    }),
    nextCursor: text(value.nextCursor),
  };
}

/** Reads `CreateTheme`'s and `UpdateTheme`'s answers. */
export function readSavedTheme(value: unknown): ThemeChoice {
  const theme = readThemeChoice(record(value) ? value.theme : null);
  if (!theme) throw invalid('theme');
  return theme;
}

/** Reads one page of `ListThemes`. */
export function readThemePage(value: unknown): {
  themes: ThemeChoice[];
  nextCursor: string | null;
} {
  if (!record(value)) throw invalid('themes');
  const themes = Array.isArray(value.themes) ? value.themes : [];
  return {
    themes: themes.flatMap((entry) => {
      const theme = readThemeChoice(entry);
      return theme ? [theme] : [];
    }),
    nextCursor: text(value.nextCursor),
  };
}
