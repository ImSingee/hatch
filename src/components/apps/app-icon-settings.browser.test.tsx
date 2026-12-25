import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { AppIconSettings } from './app-icon-settings';
import { ShortcutSection } from './shortcut-section';

const instance = vi.hoisted(() => ({ hasIcon: true }));

vi.mock('sonner', () => ({ toast: { success: vi.fn<() => void>() } }));
vi.mock('~components/apps/app-glyph', () => ({ AppGlyph: () => null }));
vi.mock('~components/apps/use-app-icon', () => ({
  appIconsQueryOptions: {
    queryKey: ['app-icons'],
    queryFn: async () => (instance.hasIcon ? { 'app-1': 'v1' } : {}),
  },
}));
vi.mock('~server/app-icons', () => ({
  uploadAppIconFn: async () => {},
  clearAppIconFn: async () => {
    instance.hasIcon = false;
  },
}));
vi.mock('~server/app-shortcuts', () => ({
  getAppShortcutFn: async () => ({
    enabled: true,
    url: 'https://hatch.example.test/s/token',
    iconSource: instance.hasIcon ? 'app' : 'monogram',
    iconPath: instance.hasIcon
      ? '/s/token/icon.png?v=app'
      : '/s/token/icon.png',
  }),
  changeAppShortcutFn: async () => {},
  uploadAppShortcutIconFn: async () => {},
}));

test("the home-screen picture follows the App's own icon", async () => {
  const screen = await render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineProvider>
        <AppIconSettings appId="app-1" appName="Tracker" />
        <ShortcutSection appId="app-1" />
      </MantineProvider>
    </QueryClientProvider>,
  );
  const picture = () =>
    screen.container.querySelector('#home-screen img')?.getAttribute('src');
  await expect.poll(picture).toBe('/s/token/icon.png?v=app');
  await screen.getByRole('button', { name: 'Remove' }).click();
  await expect.poll(picture).toBe('/s/token/icon.png');
});
