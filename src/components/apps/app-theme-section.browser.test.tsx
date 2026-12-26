import { MantineProvider } from '@mantine/core';
import {
  MutationCache,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { beforeEach, expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import type { WebAppTheme, WebAppThemes, WebTheme } from '~server/theme';
import type { ThemeEntry } from '~server/theme-settings';
import { ACCENT_COLORS, ACCENT_NAMES, type AccentName } from '~ui/theme';
import {
  THEME_PRESETS,
  resolvePreset,
} from '../../../packages/hatch-design-tokens/src';
import { AppThemeSection } from './app-theme-section';

type Choice = { theme: string | null; accent: AccentName | null };

const fixture = vi.hoisted(() => ({
  choice: { theme: null, accent: null } as {
    theme: string | null;
    accent: string | null;
  },
  set: vi.fn<(input: { data: object }) => Promise<unknown>>(),
  reset: vi.fn<(input: { data: string }) => Promise<unknown>>(),
}));

// Server Functions cannot load in the browser project.
vi.mock('~server/theme', () => ({
  getThemeFn: async () => platform,
  listThemesFn: async () => library,
  getAppThemesFn: async () => appThemes(),
  setAppThemeFn: fixture.set,
  resetAppThemeFn: fixture.reset,
}));
vi.mock('~auth/client', () => ({
  authClient: { useSession: () => ({ data: { user: { id: 'owner' } } }) },
}));

function preset(id: 'desk' | 'desk-dark'): ThemeEntry {
  const document = THEME_PRESETS[id].document;
  return {
    id,
    name: document.name!,
    source: 'preset',
    appearance: document.appearance,
    primary: document.colors.primary,
    document,
    valid: true,
    problems: [],
  };
}

const library = [preset('desk'), preset('desk-dark')];
const platform: WebTheme = {
  accent: null,
  defaultAccent: 'indigo',
  accents: ACCENT_NAMES.map((name) => ({ name, color: ACCENT_COLORS[name] })),
  dockLabels: false,
  theme: library[0],
  accentOverridesPrimary: false,
  resolved: resolvePreset('desk'),
  userId: 'owner',
};

function appThemes(): WebAppThemes {
  const { theme, accent } = fixture.choice as Choice;
  const chosenTheme = library.find(({ id }) => id === theme) ?? null;
  const own: WebAppTheme = {
    app: { id: 'garden', slug: 'garden', name: 'Garden' },
    chosenTheme,
    chosenAccent: accent,
    theme: chosenTheme ?? library[0],
    accent,
    accentOverridesPrimary: accent !== null,
    resolved: resolvePreset('desk'),
  };
  return { userId: 'owner', apps: theme || accent ? [own] : [] };
}

beforeEach(() => {
  vi.clearAllMocks();
  fixture.choice = { theme: null, accent: null };
  fixture.set.mockImplementation(async ({ data }) => {
    const { appId: _appId, ...change } = data as { appId: string };
    fixture.choice = { ...fixture.choice, ...change };
    return appThemes();
  });
  fixture.reset.mockImplementation(async () => {
    fixture.choice = { theme: null, accent: null };
    return appThemes();
  });
});

const renderSection = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ mutationCache: new MutationCache() })}
    >
      <MantineProvider>
        <AppThemeSection appId="garden" />
      </MantineProvider>
    </QueryClientProvider>,
  );

test('follows the platform until the App gets a theme or only an accent, and goes back', async () => {
  const screen = await renderSection();
  const themes = screen.getByRole('radiogroup', { name: 'Theme of this App' });
  const accents = screen.getByRole('radiogroup', { name: 'Accent colour' });
  await expect
    .element(themes.getByRole('radio', { name: /Same as Hatch/ }))
    .toBeChecked();
  await expect
    .element(accents.getByRole('radio', { name: 'Same as Hatch' }))
    .toBeChecked();
  const back = screen.getByRole('button', { name: 'Look the same as Hatch' });
  await expect.element(back).not.toBeInTheDocument();

  // Only an accent: the theme stays the platform's.
  await accents.getByRole('radio', { name: 'Teal' }).click();
  expect(fixture.set).toHaveBeenLastCalledWith({
    data: { appId: 'garden', accent: 'teal' },
  });
  await expect
    .element(accents.getByRole('radio', { name: 'Teal' }))
    .toBeChecked();
  await expect
    .element(themes.getByRole('radio', { name: /Same as Hatch/ }))
    .toBeChecked();

  await themes.getByRole('radio', { name: /Desk dark/ }).click();
  expect(fixture.set).toHaveBeenLastCalledWith({
    data: { appId: 'garden', theme: 'desk-dark' },
  });
  await expect
    .element(themes.getByRole('radio', { name: /Desk dark/ }))
    .toBeChecked();
  // With a theme of its own, no accent means that theme's primary.
  await expect
    .element(accents.getByRole('radio', { name: 'Theme colour' }))
    .toBeInTheDocument();

  await back.click();
  expect(fixture.reset).toHaveBeenCalledWith({ data: 'garden' });
  await expect
    .element(themes.getByRole('radio', { name: /Same as Hatch/ }))
    .toBeChecked();
  await expect.element(back).not.toBeInTheDocument();
});
