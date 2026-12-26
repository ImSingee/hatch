/**
 * The theme of one App inside the platform's page: the window or the card
 * around an App that has a theme of its own is drawn in that theme too.
 *
 * `AppThemeProvider` gives the components in it the App's Mantine theme and
 * writes its variables for elements marked with `useAppThemeScope()`. It adds
 * no element, and stays in the tree while the App follows the platform, so
 * giving the App a theme never remounts the App's frame.
 */
import { MantineProvider } from '@mantine/core';
import { type ReactNode, useContext, useMemo } from 'react';
import { cssVariablesResolver } from './cssVariableResolver';
import { deskThemeFor } from './theme';
import type { WebThemeState } from './theme-cache';
import { AppThemeContext, useThemeState } from './theme-store';

/** The page's root carries the platform's colour scheme, not the App's. */
const noRootElement = () => undefined;

export function AppThemeProvider({
  appId,
  state,
  children,
}: {
  appId: string;
  /** The theme the App draws; null while it follows the platform. */
  state: WebThemeState | null;
  children: ReactNode;
}) {
  const platform = useThemeState();
  const { theme } = state ?? platform;
  const context = useMemo(() => ({ appId, state }), [appId, state]);
  return (
    <AppThemeContext.Provider value={context}>
      <MantineProvider
        theme={deskThemeFor(theme)}
        forceColorScheme={theme.appearance}
        cssVariablesResolver={cssVariablesResolver}
        cssVariablesSelector={`[data-app-theme="${appId}"]`}
        withCssVariables={state !== null}
        withGlobalClasses={false}
        getRootElement={noRootElement}
      >
        {children}
      </MantineProvider>
    </AppThemeContext.Provider>
  );
}

/**
 * Attributes of the element an App's theme starts at (`desk.css` sets what
 * the page would otherwise pass down); none while it follows the platform.
 */
export function useAppThemeScope() {
  const app = useContext(AppThemeContext);
  return app?.state
    ? {
        'data-app-theme': app.appId,
        'data-mantine-color-scheme': app.state.theme.appearance,
      }
    : undefined;
}
