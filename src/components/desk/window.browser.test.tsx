import { MantineProvider } from '@mantine/core';
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { useState } from 'react';
import { expect, test } from 'vitest';
import { render } from 'vitest-browser-react';
import { WindowFrameProvider, type WindowFrame } from './desk-context';
import { DeskWindow, type WindowTarget } from './window';

async function renderPage(component: () => React.ReactNode) {
  const rootRoute = createRootRoute();
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  return render(
    <MantineProvider>
      <RouterProvider router={router} />
    </MantineProvider>,
  );
}

async function renderWindow(frame?: WindowFrame, closeTo?: WindowTarget) {
  const rootRoute = createRootRoute();
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: '/settings',
    component: () => {
      const window = (
        <DeskWindow
          title="Settings"
          closeTo={closeTo}
          toolbar={<button type="button">Save</button>}
        >
          Body
        </DeskWindow>
      );
      return frame ? (
        <WindowFrameProvider value={frame}>{window}</WindowFrameProvider>
      ) : (
        window
      );
    },
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ['/settings'] }),
  });
  const screen = await render(
    <MantineProvider>
      <RouterProvider router={router} />
    </MantineProvider>,
  );
  await expect
    .element(screen.getByRole('heading', { name: 'Settings' }))
    .toBeVisible();
  return Object.assign(screen, { router });
}

test('a window on the desk keeps its own close, with minimise shown but disabled', async () => {
  const screen = await renderWindow();
  await expect
    .element(screen.getByRole('button', { name: 'Minimise window' }))
    .toBeDisabled();
  await expect
    .element(screen.getByRole('link', { name: /^Close window/ }))
    .toBeVisible();
});

test('inside a Hatch client a window leads back to pages that show there only', async () => {
  // The Desk is the client's own screen: its back button leads there.
  const settings = await renderWindow('page');
  expect(settings.container.querySelector('header a')).toBeNull();
  expect(settings.container.querySelectorAll('header button')).toHaveLength(1);
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  await new Promise((done) => setTimeout(done, 50));
  expect(settings.router.state.location.pathname).toBe('/settings');
  await settings.unmount();

  const beyond = await renderWindow('page', {
    link: { to: '/passkeys/add' } as never,
    label: 'Passkeys',
  });
  await expect
    .element(beyond.getByRole('link', { name: 'Back to Passkeys' }))
    .toBeVisible();
});

test('the open window names the browser tab, and its page name overrides and follows the window title', async () => {
  function Chat() {
    const [chatTitle, setChatTitle] = useState<string>();
    return (
      <DeskWindow title="Agent" documentTitle={chatTitle}>
        <button type="button" onClick={() => setChatTitle('Habit tracker')}>
          Name chat
        </button>
      </DeskWindow>
    );
  }
  const screen = await renderPage(Chat);
  await expect.poll(() => document.title).toBe('Agent');
  await screen.getByRole('button', { name: 'Name chat' }).click();
  await expect.poll(() => document.title).toBe('Habit tracker');
});
