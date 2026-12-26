/**
 * Server-only: the themes clients draw.
 *
 * The library is shared: the presets (`desk`, `desk-dark`) and the custom
 * themes people and the Agent save on the web or with the CLI (`themes`
 * table). Which theme is active, the accent that replaces its primary and
 * the dock labels are each user's own (`user_preferences`); a new user draws
 * the default preset. A dark theme is a theme like any other; clients draw
 * the user's theme whatever their device prefers.
 *
 * A user can also give a native App a theme or an accent of its own
 * (`user_app_themes`); what they leave open follows their platform theme.
 */
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { ulid } from 'ulid';
import {
  DEFAULT_THEME,
  THEME_PRESETS,
  THEME_PRESET_NAMES,
  contrastProblems,
  isThemePresetName,
  normalizeColor,
  resolvePreset,
  resolveTheme,
  validateThemeDocument,
  type ResolvedTheme,
  type ThemeAppearance,
  type ThemeDocument,
  type ThemeProblem,
} from '../../packages/hatch-design-tokens/src';
import {
  ACCENT_COLORS,
  ACCENT_NAMES,
  DEFAULT_ACCENT,
  isAccentName,
  type AccentName,
} from '~/ui/theme/accents';
import { db, schema, type DB, type TX } from '~/db';
import { liveAppManifests } from '~server/apps/access';
import { AppError } from '~server/errors';
import { DEFAULT_HOMEPAGE } from '~/homepage';
import { publishPlatformEvent } from '~server/platform-events';
import { ThemeValidationError } from '~server/theme-errors';

/** One theme of the library. */
export type ThemeEntry = {
  /** A preset's name, or a custom theme's id. */
  id: string;
  name: string;
  source: 'preset' | 'custom';
  appearance: ThemeAppearance;
  /** The theme's own primary (`#RRGGBB`), shown while no accent is chosen. */
  primary: string;
  /** The theme document, as saved. */
  document: ThemeDocument;
  /**
   * False for a custom theme that no longer passes the current rules; it is
   * listed with its problems and cannot be activated until it is fixed.
   */
  valid: boolean;
  problems: ThemeProblem[];
};

export type ThemeState = {
  /** null: no accent, the active theme shows its own primary. */
  accent: AccentName | null;
  defaultAccent: AccentName;
  /** Every accent that can be chosen, in token order. */
  accents: { name: AccentName; color: string }[];
  /** Whether the web dock shows each tile's name under it; off by default. */
  dockLabels: boolean;
  /** The theme the user's clients draw. */
  theme: ThemeEntry;
  /** Whether the chosen accent hides the active theme's own primary. */
  accentOverridesPrimary: boolean;
};

const MAX_CUSTOM_THEMES = 100;
const CUSTOM_NAME = 'Custom theme';

function presetEntry(name: (typeof THEME_PRESET_NAMES)[number]): ThemeEntry {
  const document = THEME_PRESETS[name].document;
  return {
    id: name,
    name: document.name ?? name,
    source: 'preset',
    appearance: document.appearance,
    primary: normalizeColor(document.colors.primary),
    document,
    valid: true,
    problems: [],
  };
}

type ThemeRow = typeof schema.themes.$inferSelect;

/** A stored custom theme, checked against the current rules. */
function customEntry(row: ThemeRow): ThemeEntry {
  const result = validateThemeDocument(row.document);
  if (result.ok)
    return {
      id: row.id,
      name: row.name,
      source: 'custom',
      appearance: result.document.appearance,
      primary: normalizeColor(result.document.colors.primary),
      document: result.document,
      valid: true,
      problems: [],
    };
  // Kept and listed so it can be fixed or deleted; never drawn.
  const raw = row.document as Partial<ThemeDocument>;
  return {
    id: row.id,
    name: row.name,
    source: 'custom',
    appearance: raw?.appearance === 'dark' ? 'dark' : 'light',
    primary: '',
    document: raw as ThemeDocument,
    valid: false,
    problems: result.problems,
  };
}

async function customRow(
  id: string,
  executor: DB | TX = db,
): Promise<ThemeRow | undefined> {
  return executor.query.themes.findFirst({ where: { id } });
}

/** A theme of the library by id, or undefined. */
export async function findTheme(
  id: string,
  executor: DB | TX = db,
): Promise<ThemeEntry | undefined> {
  if (isThemePresetName(id)) return presetEntry(id);
  const row = await customRow(id, executor);
  return row ? customEntry(row) : undefined;
}

function accentColor(accent: AccentName | null): string | null {
  return accent ? ACCENT_COLORS[accent] : null;
}

/** One user's theme settings, as stored. */
type PersonalTheme = {
  /** null: no accent, the active theme shows its own primary. */
  accent: AccentName | null;
  dockLabels: boolean;
  /** The active theme: a preset name or a custom theme's id. */
  theme: string;
};

/** A new user, and `theme reset`: `desk` with no accent. */
const DEFAULT_PERSONAL_THEME: PersonalTheme = {
  accent: null,
  dockLabels: false,
  theme: DEFAULT_THEME,
};

/** A stored accent; one the tokens no longer define is the default one. */
function storedAccent(accent: string | null): AccentName | null {
  if (accent === null) return null;
  return isAccentName(accent) ? accent : DEFAULT_ACCENT;
}

/**
 * The user's settings; without a user (a viewer who is not signed in) the
 * defaults.
 */
async function readPersonal(
  userId: string | null,
  executor: DB | TX = db,
): Promise<PersonalTheme> {
  if (!userId) return DEFAULT_PERSONAL_THEME;
  const row = await executor.query.userPreferences.findFirst({
    where: { userId },
    columns: {
      accent: true,
      dockLabels: true,
      themePreset: true,
      customThemeId: true,
    },
  });
  if (!row) return DEFAULT_PERSONAL_THEME;
  return {
    accent: storedAccent(row.accent),
    dockLabels: row.dockLabels ?? false,
    theme: row.customThemeId ?? row.themePreset ?? DEFAULT_THEME,
  };
}

/** The theme drawn for a user's setting: its theme, or desk if unusable. */
async function activeEntry(
  personal: PersonalTheme,
  executor: DB | TX = db,
): Promise<ThemeEntry> {
  const entry = await findTheme(personal.theme, executor);
  return entry?.valid ? entry : presetEntry(DEFAULT_THEME);
}

/**
 * The accent drawn on a theme. Users choose accents and share themes, so a
 * custom theme someone else edited can stop being readable with a user's
 * accent; it is then drawn with its own primary, never unreadable.
 */
function drawnAccent(
  entry: ThemeEntry,
  accent: AccentName | null,
): AccentName | null {
  if (entry.source === 'preset' || !accent) return accent;
  return contrastProblems(resolveEntry(entry, accent)).length ? null : accent;
}

function stateOf(personal: PersonalTheme, theme: ThemeEntry): ThemeState {
  const accent = accentColor(drawnAccent(theme, personal.accent));
  return {
    accent: personal.accent,
    defaultAccent: DEFAULT_ACCENT,
    accents: ACCENT_NAMES.map((name) => ({ name, color: ACCENT_COLORS[name] })),
    dockLabels: personal.dockLabels,
    theme,
    accentOverridesPrimary:
      accent !== null && normalizeColor(accent) !== theme.primary,
  };
}

/** Every token of a theme, with the accent applied. */
export function resolveEntry(
  entry: ThemeEntry,
  accent: AccentName | null,
): ResolvedTheme {
  return entry.source === 'preset' && isThemePresetName(entry.id)
    ? resolvePreset(entry.id, accentColor(accent))
    : resolveTheme(entry.document, {
        name: entry.name,
        source: 'custom',
        accent: accentColor(accent),
      });
}

/** A user's theme state; without a user, the defaults. */
export async function getThemeState(
  userId: string | null,
): Promise<ThemeState> {
  const personal = await readPersonal(userId);
  return stateOf(personal, await activeEntry(personal));
}

/** A user's theme state, and every token of their theme when asked. */
export async function getTheme(
  userId: string | null,
  options: { resolve?: boolean } = {},
): Promise<{ theme: ThemeState; resolved: ResolvedTheme | null }> {
  const personal = await readPersonal(userId);
  const active = await activeEntry(personal);
  return {
    theme: stateOf(personal, active),
    resolved: options.resolve
      ? resolveEntry(active, drawnAccent(active, personal.accent))
      : null,
  };
}

// Advisory-lock namespace for the (int, int) form of pg_advisory_xact_lock;
// see the list in `pins.ts`.
const THEME_LIBRARY_LOCK_NS = 10;

/**
 * Run a library change or an activation under one lock, so a theme cannot
 * be deleted or replaced between being checked and being activated.
 */
function withThemeLock<T>(work: (tx: TX) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(${THEME_LIBRARY_LOCK_NS}, 0)`,
    );
    return work(tx);
  });
}

/** Store a user's settings; a first preference row gets the default homepage. */
async function writePersonal(
  tx: TX,
  userId: string,
  next: Partial<PersonalTheme>,
): Promise<void> {
  // Only the settings a change names are written: a stored theme name that
  // no longer names a theme (kept from the instance setting) stays as it is
  // until the user picks a theme.
  const preset = next.theme !== undefined && isThemePresetName(next.theme);
  const set = {
    ...(next.accent === undefined ? {} : { accent: next.accent }),
    ...(next.dockLabels === undefined ? {} : { dockLabels: next.dockLabels }),
    ...(next.theme === undefined
      ? {}
      : {
          themePreset: preset ? next.theme : null,
          customThemeId: preset ? null : next.theme,
        }),
  };
  await tx
    .insert(schema.userPreferences)
    .values({ userId, homepage: DEFAULT_HOMEPAGE, ...set })
    .onConflictDoUpdate({
      target: schema.userPreferences.userId,
      set: { ...set, updatedAt: new Date() },
    });
}

export type ThemeChange = {
  /** An accent name, or null to clear it. */
  accent?: string | null;
  dockLabels?: boolean;
  /** The theme to activate: a preset name or a custom theme's id. */
  theme?: string;
};

function badRequest(message: string): AppError {
  return new AppError(message, 400);
}

/** The accent of a change: a name, null to clear it, undefined to keep it. */
function checkedAccent(
  accent: string | null | undefined,
): AccentName | null | undefined {
  if (accent === undefined || accent === null) return accent;
  if (!isAccentName(accent))
    throw badRequest(`Unknown accent. Use one of: ${ACCENT_NAMES.join(', ')}.`);
  return accent;
}

/** The theme a change names; it must exist and pass the current rules. */
async function usableTheme(id: string, tx: TX): Promise<ThemeEntry> {
  const entry = await findTheme(id, tx);
  if (!entry)
    throw new AppError(
      'No theme has this id. List them with hatch theme list.',
      404,
      { code: 'theme_not_found' },
    );
  if (!entry.valid) throw new ThemeValidationError(entry.problems);
  return entry;
}

/** Text must stay readable with the accent that will be drawn on a theme. */
function checkWithAccent(entry: ThemeEntry, accent: AccentName | null): void {
  if (entry.source === 'preset' || !accent) return;
  const problems = contrastProblems(resolveEntry(entry, accent)).map(
    (problem) => ({
      ...problem,
      message: `With the ${accent} accent: ${problem.message}`,
    }),
  );
  if (problems.length) throw new ThemeValidationError(problems);
}

/**
 * Change the user's accent, dock labels or active theme. Each field left out
 * keeps its stored value; at least one must be given. The user's connected
 * clients are told to re-read the theme.
 */
export async function updateTheme(
  userId: string,
  change: ThemeChange,
): Promise<ThemeState> {
  if (
    change.accent === undefined &&
    change.dockLabels === undefined &&
    change.theme === undefined
  )
    throw badRequest('Give an accent, the dock labels setting or a theme.');
  const chosenAccent = checkedAccent(change.accent);
  // The theme's checks run under the library lock, so it cannot be deleted
  // or changed between being checked and being activated; fields left out
  // keep their latest stored value.
  const personal = await withThemeLock(async (tx) => {
    const stored = await readPersonal(userId, tx);
    const next =
      change.theme === undefined
        ? undefined
        : await usableTheme(change.theme, tx);
    const accent = chosenAccent === undefined ? stored.accent : chosenAccent;
    // Only a change of theme or accent is checked: an accent that stopped
    // reading on a theme someone else edited is drawn as the theme's own
    // primary, and must not hold up changing anything else.
    if (change.theme !== undefined || change.accent !== undefined)
      checkWithAccent(next ?? (await activeEntry(stored, tx)), accent);
    await writePersonal(tx, userId, {
      accent: change.accent === undefined ? undefined : accent,
      dockLabels: change.dockLabels,
      theme: change.theme,
    });
    return {
      accent,
      dockLabels: change.dockLabels ?? stored.dockLabels,
      theme: change.theme ?? stored.theme,
    };
  });
  publishThemeUpdated(userId, personal);
  return stateOf(personal, await activeEntry(personal));
}

/** With an App's id, only that App's own theme changed. */
function publishThemeUpdated(
  userId: string,
  personal: PersonalTheme,
  appId?: string,
): void {
  // `accent` stays in the event for clients that only know accents. It is
  // always the platform's, also when an App's own theme changed: those
  // clients would otherwise draw everything in the App's accent.
  publishPlatformEvent({
    type: 'theme.updated',
    userId,
    accent: personal.accent ?? DEFAULT_ACCENT,
    ...(appId === undefined ? {} : { appId }),
  });
}

/** Tell every client the library changed; their theme may be in it. */
function publishLibraryUpdated(): void {
  publishPlatformEvent({ type: 'themes.updated' });
}

/** The user back on `desk` with no accent; keeps dock labels. */
export async function resetTheme(userId: string): Promise<ThemeState> {
  const personal = await withThemeLock(async (tx) => {
    const stored = await readPersonal(userId, tx);
    const written = {
      ...DEFAULT_PERSONAL_THEME,
      dockLabels: stored.dockLabels,
    };
    await writePersonal(tx, userId, written);
    return written;
  });
  publishThemeUpdated(userId, personal);
  return stateOf(personal, await activeEntry(personal));
}

/** What a user chose for one App; a null part follows their platform theme. */
type AppThemeChoice = {
  /** A preset name or a custom theme's id. */
  theme: string | null;
  accent: AccentName | null;
};

/** The App a theme state is about. */
export type ThemedApp = { id: string; slug: string; name: string };

/** The theme of one App for one user: what they chose, and what is drawn. */
export type AppThemeState = {
  /**
   * The theme chosen for the App; null while it follows the user's theme.
   * One that is no longer valid is kept but not drawn until it is fixed.
   */
  chosenTheme: ThemeEntry | null;
  /** The accent chosen for the App; null: none of its own. */
  chosenAccent: AccentName | null;
  /** The theme the App draws. */
  theme: ThemeEntry;
  /** The accent the App draws; null: the theme's own primary. */
  accent: AccentName | null;
  /** Whether that accent hides the drawn theme's own primary. */
  accentOverridesPrimary: boolean;
};

/**
 * What an App draws: its own theme with its own accent, or that theme's
 * primary when it has none; with only an accent, or with a theme that is not
 * valid any more, the user's active theme.
 */
async function appState(
  choice: AppThemeChoice,
  personal: PersonalTheme,
  executor: DB | TX = db,
): Promise<AppThemeState> {
  const chosen = choice.theme
    ? await findTheme(choice.theme, executor)
    : undefined;
  const own = chosen?.valid ? chosen : undefined;
  const theme = own ?? (await activeEntry(personal, executor));
  const accent = drawnAccent(
    theme,
    choice.accent ?? (own ? null : personal.accent),
  );
  const color = accentColor(accent);
  return {
    chosenTheme: chosen ?? null,
    chosenAccent: choice.accent,
    theme,
    accent,
    accentOverridesPrimary:
      color !== null && normalizeColor(color) !== theme.primary,
  };
}

const FOLLOWS_PLATFORM: AppThemeChoice = { theme: null, accent: null };

function choiceOf(
  row:
    | Pick<
        typeof schema.userAppThemes.$inferSelect,
        'themePreset' | 'customThemeId' | 'accent'
      >
    | undefined,
): AppThemeChoice {
  if (!row) return FOLLOWS_PLATFORM;
  return {
    theme: row.customThemeId ?? row.themePreset,
    accent: storedAccent(row.accent),
  };
}

async function readAppChoice(
  userId: string,
  appId: string,
  executor: DB | TX = db,
): Promise<AppThemeChoice> {
  return choiceOf(
    await executor.query.userAppThemes.findFirst({ where: { userId, appId } }),
  );
}

/**
 * Of these Apps, those whose live deployment Hatch draws. Only they take a
 * theme: a `web` App draws its own pages, and an App that became one keeps
 * its row unused until it is native again.
 */
async function nativeApps(
  appIds: string[],
  executor: DB | TX = db,
): Promise<Set<string>> {
  const manifests = await liveAppManifests(appIds, 'frontend', executor);
  return new Set(
    [...manifests]
      .filter(([, manifest]) => manifest.app?.runtime === 'native')
      .map(([appId]) => appId),
  );
}

/** Refuse an App that takes no theme, saying why. */
async function assertTakesTheme(
  appId: string,
  executor: DB | TX = db,
): Promise<void> {
  if ((await nativeApps([appId], executor)).has(appId)) return;
  const live = (await liveAppManifests([appId], 'frontend', executor)).has(
    appId,
  );
  throw live
    ? new AppError(
        'This App draws its own web pages, so it cannot have a theme of its own. Only Apps with app.runtime "native" can.',
        409,
        { code: 'app_theme_web' },
      )
    : new AppError(
        'This App has no deployed interface to theme. Deploy it first.',
        409,
        { code: 'app_theme_undeployed' },
      );
}

/** The theme a user gave one App, and what the App draws for them. */
export async function getAppTheme(
  userId: string,
  appId: string,
): Promise<AppThemeState> {
  await assertTakesTheme(appId);
  return appState(
    await readAppChoice(userId, appId),
    await readPersonal(userId),
  );
}

/**
 * Every App the user gave a theme or an accent of its own, by App name. One
 * that takes no theme any more is left out.
 */
export async function listAppThemes(
  userId: string,
): Promise<(AppThemeState & { app: ThemedApp })[]> {
  const rows = await db.query.userAppThemes.findMany({ where: { userId } });
  if (!rows.length) return [];
  const native = await nativeApps(rows.map((row) => row.appId));
  const [apps, personal] = await Promise.all([
    db.query.apps.findMany({
      where: { id: { in: [...native] } },
      columns: { id: true, slug: true, name: true },
      orderBy: { name: 'asc', id: 'asc' },
    }),
    readPersonal(userId),
  ]);
  const choices = new Map(rows.map((row) => [row.appId, choiceOf(row)]));
  const states = await Promise.all(
    apps.map(async (app) => ({
      app,
      ...(await appState(choices.get(app.id)!, personal)),
    })),
  );
  return states.filter((state) => state.chosenTheme || state.chosenAccent);
}

/**
 * Every token a viewer's client draws: of an App when one is given and takes
 * a theme, else of the user's platform theme; without a user, the defaults.
 */
export async function drawnTheme(
  userId: string | null,
  appId?: string | null,
): Promise<{ theme: ThemeEntry; resolved: ResolvedTheme }> {
  const choice =
    userId && appId ? await readAppChoice(userId, appId) : FOLLOWS_PLATFORM;
  const own =
    appId &&
    (choice.theme || choice.accent) &&
    (await nativeApps([appId])).has(appId);
  const state = await appState(
    own ? choice : FOLLOWS_PLATFORM,
    await readPersonal(userId),
  );
  return {
    theme: state.theme,
    resolved: resolveEntry(state.theme, state.accent),
  };
}

export type AppThemeChange = {
  /** The App's theme, or null to follow the user's. */
  theme?: string | null;
  /** The App's accent, or null for none of its own. */
  accent?: string | null;
};

/**
 * Change the theme or the accent one user gave an App. A field left out
 * keeps its stored value; with neither left the App follows the user's
 * platform theme again. Only this user's clients are told.
 */
export async function setAppTheme(
  userId: string,
  appId: string,
  change: AppThemeChange,
): Promise<AppThemeState> {
  if (change.theme === undefined && change.accent === undefined)
    throw badRequest('Give a theme or an accent for the App.');
  const accent = checkedAccent(change.accent);
  const { personal, state } = await withThemeLock(async (tx) => {
    await assertTakesTheme(appId, tx);
    const personal = await readPersonal(userId, tx);
    const stored = await readAppChoice(userId, appId, tx);
    if (change.theme) await usableTheme(change.theme, tx);
    const next: AppThemeChoice = {
      theme: change.theme === undefined ? stored.theme : change.theme,
      accent: accent === undefined ? stored.accent : accent,
    };
    const state = await appState(next, personal, tx);
    // As for the platform theme: an accent that does not read on the theme
    // it is chosen for is refused. One that stops reading later is not drawn,
    // so taking a choice back is never refused.
    if (change.theme || accent) checkWithAccent(state.theme, next.accent);
    if (next.theme || next.accent)
      await writeAppChoice(tx, userId, appId, { theme: change.theme, accent });
    else await deleteAppChoice(tx, userId, appId);
    return { personal, state };
  });
  publishThemeUpdated(userId, personal, appId);
  return state;
}

async function deleteAppChoice(
  tx: TX,
  userId: string,
  appId: string,
): Promise<void> {
  const table = schema.userAppThemes;
  await tx
    .delete(table)
    .where(and(eq(table.userId, userId), eq(table.appId, appId)));
}

/** Writes only what the change names, as `writePersonal` does. */
async function writeAppChoice(
  tx: TX,
  userId: string,
  appId: string,
  change: Partial<AppThemeChoice>,
): Promise<void> {
  const table = schema.userAppThemes;
  const preset = Boolean(change.theme && isThemePresetName(change.theme));
  const set = {
    ...(change.accent === undefined ? {} : { accent: change.accent }),
    ...(change.theme === undefined
      ? {}
      : {
          themePreset: preset ? change.theme : null,
          customThemeId: preset ? null : change.theme,
        }),
  };
  await tx
    .insert(table)
    .values({ userId, appId, ...set })
    .onConflictDoUpdate({
      target: [table.userId, table.appId],
      set: { ...set, updatedAt: new Date() },
    });
}

/**
 * The App follows the user's platform theme again. It works for every App,
 * so a setting kept from when an App was native can be cleared too; null is
 * returned for one that takes no theme.
 */
export async function resetAppTheme(
  userId: string,
  appId: string,
): Promise<AppThemeState | null> {
  const personal = await withThemeLock(async (tx) => {
    await deleteAppChoice(tx, userId, appId);
    return readPersonal(userId, tx);
  });
  publishThemeUpdated(userId, personal, appId);
  return (await nativeApps([appId])).has(appId)
    ? appState(FOLLOWS_PLATFORM, personal)
    : null;
}

/** Choose the user's accent and keep their other theme settings. */
export function setThemeAccent(
  userId: string,
  accent: string,
): Promise<ThemeState> {
  return updateTheme(userId, { accent });
}

/** The library: presets first, then custom themes, oldest first. */
export async function listThemes(): Promise<ThemeEntry[]> {
  const rows = await db
    .select()
    .from(schema.themes)
    .orderBy(asc(schema.themes.createdAt), asc(schema.themes.id));
  return [...THEME_PRESET_NAMES.map(presetEntry), ...rows.map(customEntry)];
}

function nameTaken(name: string): AppError {
  return new AppError(
    `A theme named "${name}" already exists; choose another name.`,
    409,
    { code: 'theme_name_taken', params: { name } },
  );
}

/** Names pick one theme, ignoring case; preset names are taken too. */
async function assertNameFree(
  executor: DB | TX,
  name: string,
  exceptId?: string,
): Promise<void> {
  const key = name.toLowerCase();
  const preset = THEME_PRESET_NAMES.some(
    (preset) => THEME_PRESETS[preset].document.name?.toLowerCase() === key,
  );
  const [row] = preset
    ? []
    : await executor
        .select({ id: schema.themes.id })
        .from(schema.themes)
        .where(sql`lower(${schema.themes.name}) = ${key}`)
        .limit(1);
  if (preset || (row && row.id !== exceptId)) throw nameTaken(name);
}

/** Two saves racing for one name: the unique index decides. */
function isNameConflict(error: unknown): boolean {
  const cause =
    error && typeof error === 'object' && 'cause' in error && error.cause
      ? error.cause
      : error;
  // postgres.js names the index `constraint_name`; PGlite `constraint`.
  const { code, constraint, constraint_name } = (cause ?? {}) as {
    code?: unknown;
    constraint?: unknown;
    constraint_name?: unknown;
  };
  return (
    code === '23505' && (constraint_name ?? constraint) === 'themes_name_idx'
  );
}

function checkedDocument(document: unknown): ThemeDocument {
  const result = validateThemeDocument(document);
  if (!result.ok) throw new ThemeValidationError(result.problems);
  return result.document;
}

/** Save a new custom theme. It is not activated. */
export async function createTheme(document: unknown): Promise<ThemeEntry> {
  const checked = checkedDocument(document);
  const name = checked.name ?? CUSTOM_NAME;
  const row = await withThemeLock(async (tx) => {
    const count = await tx.$count(schema.themes);
    if (count >= MAX_CUSTOM_THEMES)
      throw new AppError(
        `An instance keeps at most ${MAX_CUSTOM_THEMES} custom themes; delete one first.`,
        409,
        { code: 'theme_library_full', params: { max: MAX_CUSTOM_THEMES } },
      );
    await assertNameFree(tx, name);
    const [row] = await tx
      .insert(schema.themes)
      .values({ id: ulid().toLowerCase(), name, document: checked })
      .returning()
      .catch((error: unknown) => {
        throw isNameConflict(error) ? nameTaken(name) : error;
      });
    return row;
  });
  publishLibraryUpdated();
  return customEntry(row);
}

function customOnly(id: string): void {
  if (isThemePresetName(id))
    throw new AppError(
      'Presets cannot be changed or deleted; save a copy as a custom theme instead.',
      400,
      { code: 'theme_preset_readonly' },
    );
}

/**
 * Replace a custom theme's document whole. When the editor has it active it
 * is also checked with their accent, since they draw it with it; other users
 * whose accent no longer reads on it draw its own primary (`drawnAccent`).
 */
export async function updateCustomTheme(
  editorId: string | null,
  id: string,
  document: unknown,
): Promise<ThemeEntry> {
  customOnly(id);
  const checked = checkedDocument(document);
  const name = checked.name ?? CUSTOM_NAME;
  // Under the library lock: the theme cannot be activated (and checked with
  // an accent) while it is replaced.
  const row = await withThemeLock(async (tx) => {
    const editor = await readPersonal(editorId, tx);
    const existing = await customRow(id, tx);
    if (!existing)
      throw new AppError('No custom theme has this id.', 404, {
        code: 'theme_not_found',
      });
    await assertNameFree(tx, name, id);
    if (editor.theme === id)
      checkWithAccent(
        customEntry({ ...existing, name, document: checked }),
        editor.accent,
      );
    const [row] = await tx
      .update(schema.themes)
      .set({ name, document: checked, updatedAt: new Date() })
      .where(eq(schema.themes.id, id))
      .returning()
      .catch((error: unknown) => {
        throw isNameConflict(error) ? nameTaken(name) : error;
      });
    return row;
  });
  publishLibraryUpdated();
  return customEntry(row);
}

/** The names of the native Apps a user gave this custom theme. */
async function appsWithTheme(
  userId: string,
  themeId: string,
  tx: TX,
): Promise<string[]> {
  const rows = await tx.query.userAppThemes.findMany({
    where: { userId, customThemeId: themeId },
    columns: { appId: true },
  });
  const native = await nativeApps(
    rows.map((row) => row.appId),
    tx,
  );
  if (!native.size) return [];
  const apps = await tx.query.apps.findMany({
    where: { id: { in: [...native] } },
    columns: { name: true },
    orderBy: { name: 'asc' },
  });
  return apps.map((app) => app.name);
}

/**
 * Delete a custom theme of the shared library. One the caller draws, on the
 * platform or in an App, cannot be deleted. For other users the foreign keys
 * clear the choice: their platform falls back to the default preset, their
 * Apps to their platform theme (with the App's accent, if it has one).
 */
export async function deleteTheme(
  callerId: string | null,
  id: string,
): Promise<void> {
  customOnly(id);
  // Under the library lock, so the theme cannot be activated between the
  // check and the delete.
  await withThemeLock(async (tx) => {
    if ((await readPersonal(callerId, tx)).theme === id)
      throw new AppError(
        'This theme is active. Activate another theme before deleting it.',
        409,
        { code: 'theme_active' },
      );
    const apps = callerId ? await appsWithTheme(callerId, id, tx) : [];
    if (apps.length)
      throw new AppError(
        `You chose this theme for ${apps.join(', ')}. Give the App another theme before deleting this one.`,
        409,
        { code: 'theme_active_app', params: { apps: apps.join(', ') } },
      );
    // A choice of only this theme leaves no row behind.
    const appThemes = schema.userAppThemes;
    await tx
      .delete(appThemes)
      .where(and(eq(appThemes.customThemeId, id), isNull(appThemes.accent)));
    const deleted = await tx
      .delete(schema.themes)
      .where(eq(schema.themes.id, id))
      .returning({ id: schema.themes.id });
    if (!deleted.length)
      throw new AppError('No custom theme has this id.', 404, {
        code: 'theme_not_found',
      });
  });
  publishLibraryUpdated();
}

/**
 * Check a document without saving it; optionally with the accent of
 * `accentOf` (the caller), none when there is no user.
 */
export async function validateTheme(
  document: unknown,
  options: { withCurrentAccent?: boolean; accentOf?: string | null } = {},
): Promise<
  | { ok: true; problems: []; resolved: ResolvedTheme }
  | { ok: false; problems: ThemeProblem[]; resolved: null }
> {
  const accent = options.withCurrentAccent
    ? (await readPersonal(options.accentOf ?? null)).accent
    : null;
  const result = validateThemeDocument(document, {
    accent: accentColor(accent),
  });
  if (!result.ok)
    return { ok: false, problems: result.problems, resolved: null };
  return {
    ok: true,
    problems: [],
    resolved: resolveTheme(result.document, {
      name: result.document.name ?? CUSTOM_NAME,
      source: 'custom',
      accent: accentColor(accent),
    }),
  };
}
