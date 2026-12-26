/**
 * The theme a user gives one App: what the App draws, when a choice falls
 * back, and who is told. `teal` is swapped for a paler colour, as in
 * `theme-accent-check.test.ts`, so an accent can stop reading on a theme.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

vi.mock('~/db', async () => {
  const { createTestDb } = await import('~/db/test-db');
  return createTestDb();
});

vi.mock('~/ui/theme/accents', async (importOriginal) => {
  const original = await importOriginal<typeof import('~/ui/theme/accents')>();
  return {
    ...original,
    ACCENT_COLORS: { ...original.ACCENT_COLORS, teal: '#9BD9D2' },
  };
});

const { db, schema } = await import('~/db');
const {
  createTheme,
  deleteTheme,
  drawnTheme,
  getAppTheme,
  getTheme,
  listAppThemes,
  resetAppTheme,
  setAppTheme,
  updateCustomTheme,
  updateTheme,
} = await import('./theme-settings');
const { subscribePlatformEvents } = await import('./platform-events');
const { ACCENT_COLORS } = await import('~/ui/theme/accents');

const U = 'user-1';
const OTHER = 'user-2';
const NOTES = 'app-notes';
const TASKS = 'app-tasks';
const PAGES = 'app-pages';

const meadow = {
  name: 'Meadow',
  appearance: 'light',
  colors: {
    background: '#F3F6EF',
    foreground: '#1C2A1F',
    card: '#FFFFFF',
    primary: '#2F6B3A',
    secondary: '#E8EFE3',
    muted: '#E8EFE3',
    'muted-foreground': '#4B5B4E',
    border: '#D9E3D3',
    destructive: '#B91C1C',
  },
  radius: 6,
  fonts: { sans: 'Nunito', mono: 'JetBrains Mono' },
};

async function deploy(id: string, runtime: 'native' | 'web'): Promise<void> {
  const deploymentId = `${id}-${runtime}`;
  await db.insert(schema.deployments).values({
    id: deploymentId,
    appId: id,
    version: runtime === 'native' ? 1 : 2,
    status: 'deployed',
    manifestNormalized: {
      app: {
        url: `/app/${id}`,
        routes: [],
        ...(runtime === 'native' ? { runtime } : {}),
      },
      widgets: [],
    },
  });
  await db
    .update(schema.apps)
    .set({
      status: 'deployed',
      currentDeploymentId: deploymentId,
      capabilities: {
        database: false,
        frontend: true,
        widgets: false,
        backend: false,
        cron: false,
        webhook: false,
        kv: false,
      },
    })
    .where(eq(schema.apps.id, id));
}

function recordEvents(): { events: unknown[]; stop: () => void } {
  const events: unknown[] = [];
  return { events, stop: subscribePlatformEvents((e) => events.push(e)) };
}

beforeEach(async () => {
  await db.delete(schema.userPreferences);
  await db.delete(schema.apps);
  await db.delete(schema.user);
  await db.delete(schema.themes);
  for (const id of [U, OTHER])
    await db
      .insert(schema.user)
      .values({ id, name: id, email: `${id}@example.com` });
  for (const [id, name] of [
    [NOTES, 'Notes'],
    [TASKS, 'Tasks'],
    [PAGES, 'Pages'],
  ])
    await db.insert(schema.apps).values({ id, slug: id, name });
  await deploy(NOTES, 'native');
  await deploy(TASKS, 'native');
  await deploy(PAGES, 'web');
});

describe('the theme of one App', () => {
  it('follows the platform theme, accent included, until something is chosen', async () => {
    await updateTheme(U, { theme: 'desk-dark', accent: 'clay' });
    const platform = await getTheme(U, { resolve: true });
    expect(await getAppTheme(U, NOTES)).toMatchObject({
      chosenTheme: null,
      chosenAccent: null,
      theme: { id: 'desk-dark' },
      accent: 'clay',
    });
    expect((await drawnTheme(U, NOTES)).resolved).toEqual(platform.resolved);
    expect((await drawnTheme(U)).resolved).toEqual(platform.resolved);
    expect(await listAppThemes(U)).toEqual([]);
  });

  it('draws a chosen theme with its own primary, whatever the platform accent is', async () => {
    await updateTheme(U, { accent: 'clay' });
    const saved = await createTheme(meadow);
    expect(await setAppTheme(U, NOTES, { theme: saved.id })).toMatchObject({
      chosenTheme: { id: saved.id },
      theme: { id: saved.id },
      accent: null,
    });
    const { resolved } = await drawnTheme(U, NOTES);
    expect(resolved.colors.primary).toBe(meadow.colors.primary);
    await setAppTheme(U, NOTES, { accent: 'clay' });
    expect((await drawnTheme(U, NOTES)).resolved.colors.primary).toBe(
      ACCENT_COLORS.clay,
    );
  });

  it('draws only an accent over whatever theme the user has active', async () => {
    await setAppTheme(U, NOTES, { accent: 'clay' });
    for (const theme of ['desk', 'desk-dark']) {
      await updateTheme(U, { theme });
      const drawn = await drawnTheme(U, NOTES);
      expect(drawn.theme.id).toBe(theme);
      expect(drawn.resolved.colors.primary).toBe(ACCENT_COLORS.clay);
    }
    // The platform and the other App are not touched.
    expect((await getTheme(U)).theme.accent).toBeNull();
    expect((await getAppTheme(U, TASKS)).accent).toBeNull();
  });

  it('is one user’s own, and leaves no row once nothing is chosen', async () => {
    await setAppTheme(U, NOTES, { theme: 'desk-dark', accent: 'clay' });
    await setAppTheme(U, TASKS, { accent: 'clay' });
    expect((await listAppThemes(U)).map((state) => state.app.name)).toEqual([
      'Notes',
      'Tasks',
    ]);
    expect(await listAppThemes(OTHER)).toEqual([]);
    expect((await drawnTheme(OTHER, NOTES)).theme.id).toBe('desk');

    await setAppTheme(U, NOTES, { theme: null });
    expect(await getAppTheme(U, NOTES)).toMatchObject({
      chosenTheme: null,
      chosenAccent: 'clay',
    });
    await setAppTheme(U, NOTES, { accent: null });
    await resetAppTheme(U, TASKS);
    expect(await db.$count(schema.userAppThemes)).toBe(0);
  });

  it('goes with its user and its App', async () => {
    await setAppTheme(U, NOTES, { accent: 'clay' });
    await setAppTheme(OTHER, NOTES, { accent: 'clay' });
    await setAppTheme(U, TASKS, { accent: 'clay' });
    await db.delete(schema.user).where(eq(schema.user.id, OTHER));
    expect(await db.$count(schema.userAppThemes)).toBe(2);
    await db.delete(schema.apps).where(eq(schema.apps.id, NOTES));
    expect((await listAppThemes(U)).map((state) => state.app.id)).toEqual([
      TASKS,
    ]);
  });

  it('tells only that user’s clients, naming the App and the platform accent', async () => {
    await updateTheme(U, { accent: 'violet' });
    const { events, stop } = recordEvents();
    try {
      await setAppTheme(U, NOTES, { accent: 'clay' });
      await resetAppTheme(U, NOTES);
    } finally {
      stop();
    }
    const event = {
      type: 'theme.updated',
      userId: U,
      accent: 'violet',
      appId: NOTES,
    };
    expect(events).toEqual([event, event]);
  });
});

describe('an App that takes no theme', () => {
  it('is refused with the reason, and can still be reset', async () => {
    await db
      .insert(schema.apps)
      .values({ id: 'app-draft', slug: 'app-draft', name: 'Draft' });
    for (const [appId, code] of [
      [PAGES, 'app_theme_web'],
      ['app-draft', 'app_theme_undeployed'],
    ]) {
      const refused = { status: 409, code };
      await expect(
        setAppTheme(U, appId, { accent: 'clay' }),
      ).rejects.toMatchObject(refused);
      await expect(getAppTheme(U, appId)).rejects.toMatchObject(refused);
      expect(await resetAppTheme(U, appId)).toBeNull();
    }
    expect(await db.$count(schema.userAppThemes)).toBe(0);
  });

  it('ignores a setting from when it was native, and uses it again later', async () => {
    await setAppTheme(U, NOTES, { theme: 'desk-dark' });
    await deploy(NOTES, 'web');
    expect(await listAppThemes(U)).toEqual([]);
    expect((await drawnTheme(U, NOTES)).theme.id).toBe('desk');
    await db
      .update(schema.apps)
      .set({ currentDeploymentId: `${NOTES}-native` })
      .where(eq(schema.apps.id, NOTES));
    expect((await drawnTheme(U, NOTES)).theme.id).toBe('desk-dark');
  });
});

describe('themes that stop being usable', () => {
  it('protects a custom theme the caller gave an App; other users fall back', async () => {
    const saved = await createTheme(meadow);
    await updateTheme(OTHER, { theme: 'desk-dark' });
    await setAppTheme(U, NOTES, { theme: saved.id });
    await setAppTheme(OTHER, NOTES, { theme: saved.id });
    await setAppTheme(OTHER, TASKS, { theme: saved.id, accent: 'clay' });
    await expect(deleteTheme(U, saved.id)).rejects.toMatchObject({
      status: 409,
      code: 'theme_active_app',
      message: expect.stringContaining('Notes'),
    });
    await resetAppTheme(U, NOTES);
    const { events, stop } = recordEvents();
    try {
      await deleteTheme(U, saved.id);
    } finally {
      stop();
    }
    expect(events).toEqual([{ type: 'themes.updated' }]);
    // Only the App with an accent keeps a setting: that accent.
    expect(await listAppThemes(OTHER)).toMatchObject([
      { app: { id: TASKS }, chosenTheme: null, chosenAccent: 'clay' },
    ]);
    expect(await db.$count(schema.userAppThemes)).toBe(1);
    expect((await drawnTheme(OTHER, NOTES)).theme.id).toBe('desk-dark');
  });

  it('draws the platform theme while a custom theme is not valid, and keeps the choice', async () => {
    await updateTheme(U, { theme: 'desk-dark' });
    const saved = await createTheme(meadow);
    await setAppTheme(U, NOTES, { theme: saved.id, accent: 'clay' });
    const store = (document: unknown) =>
      db
        .update(schema.themes)
        .set({ document: document as typeof meadow })
        .where(eq(schema.themes.id, saved.id));
    await store({ ...meadow, radius: 'round' });
    expect(await getAppTheme(U, NOTES)).toMatchObject({
      chosenTheme: { id: saved.id, valid: false },
      theme: { id: 'desk-dark' },
      accent: 'clay',
    });
    await store(meadow);
    expect((await getAppTheme(U, NOTES)).theme.id).toBe(saved.id);
  });

  it('refuses an accent that does not read, and drops one that stops reading', async () => {
    const saved = await createTheme(meadow);
    await expect(
      setAppTheme(U, NOTES, { theme: saved.id, accent: 'teal' }),
    ).rejects.toMatchObject({
      code: 'theme_invalid',
      message: expect.stringContaining('With the teal accent'),
    });
    // Reads on Desk; then the user changes the platform theme under it, which
    // the App must not hold up.
    await setAppTheme(U, NOTES, { accent: 'teal' });
    await updateTheme(U, { theme: saved.id });
    expect(await getAppTheme(U, NOTES)).toMatchObject({
      chosenAccent: 'teal',
      accent: null,
      theme: { id: saved.id },
    });
    expect((await drawnTheme(U, NOTES)).resolved.colors.primary).toBe(
      meadow.colors.primary,
    );
  });

  it('takes a choice back also while the accent does not read on what is left', async () => {
    const saved = await createTheme(meadow);
    await setAppTheme(U, NOTES, { theme: 'desk-dark', accent: 'teal' });
    await updateTheme(U, { theme: saved.id });
    // Following the platform theme again leaves the pale accent on it.
    expect(await setAppTheme(U, NOTES, { theme: null })).toMatchObject({
      chosenTheme: null,
      chosenAccent: 'teal',
      accent: null,
      theme: { id: saved.id },
    });
    // Choosing it there is still refused.
    await expect(
      setAppTheme(U, NOTES, { accent: 'teal' }),
    ).rejects.toMatchObject({ code: 'theme_invalid' });
  });

  it('keeps a stored preset this version does not know when only the accent changes', async () => {
    await db
      .insert(schema.userAppThemes)
      .values({ userId: U, appId: NOTES, themePreset: 'desk-future' });
    await setAppTheme(U, NOTES, { accent: 'clay' });
    expect(await db.query.userAppThemes.findFirst()).toMatchObject({
      themePreset: 'desk-future',
      customThemeId: null,
      accent: 'clay',
    });
  });

  it('refuses unknown themes and accents and keeps what is stored', async () => {
    await setAppTheme(U, NOTES, { theme: 'desk-dark' });
    await expect(
      setAppTheme(U, NOTES, { theme: 'gone' }),
    ).rejects.toMatchObject({ status: 404, code: 'theme_not_found' });
    await expect(
      setAppTheme(U, NOTES, { accent: 'orange' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(setAppTheme(U, NOTES, {})).rejects.toMatchObject({
      status: 400,
    });
    expect((await getAppTheme(U, NOTES)).chosenTheme?.id).toBe('desk-dark');
    // A custom theme someone edits keeps drawing in the App.
    const saved = await createTheme(meadow);
    await setAppTheme(U, NOTES, { theme: saved.id });
    await updateCustomTheme(OTHER, saved.id, { ...meadow, radius: 10 });
    expect((await getAppTheme(U, NOTES)).theme.document.radius).toBe(10);
  });
});
