import { Stack, useCanGoBack } from 'expo-router';
import { HeaderHeightContext } from 'expo-router/react-navigation';
import { createContext, useContext, type ReactNode } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import type { Edge } from 'react-native-safe-area-context';
import { appBarClearance } from './app-bar';
import { IconButton } from './button';
import { glyphs } from './glyph.types';
import { byLook, controls, look } from './look';
import { usePalette } from './theme-context';

/**
 * The App screen's navigation bar. The App names itself, so the shell shows
 * no title, only back and reload (`AppControls`). iOS keeps the native bar,
 * transparent and untitled: its back and reload float over the App, which
 * extends under the bar and gets it in its top safe area, so the App's own
 * title sits below them (on an iPhone Duo the items move to the vertical
 * bar). Android's toolbar adds nothing to an App's insets, so the screen
 * hides it and the App's column draws its controls in a row above the App.
 */
export const appScreenOptions = byLook({
  ios: {
    title: '',
    headerTransparent: true,
    // A transparent bar still paints its own background, which would leave
    // a band the bar's height above the App.
    headerStyle: { backgroundColor: 'transparent' },
    headerShadowVisible: false,
  },
  android: { headerShown: false },
});

/**
 * The App screen's safe area edges: on iOS the App reaches the top under the
 * transparent bar; on Android the screen starts below the status bar.
 */
export const appScreenEdges: Edge[] = byLook<Edge[]>({
  ios: ['left', 'right'],
  android: ['top', 'left', 'right'],
});

/** The App screen's bar is drawn over its content (`appScreenOptions`). */
const overlaid = look === 'ios';

/** Set by the App screen, whose content extends under its bar. */
const UnderAppBar = createContext(false);

/**
 * The App screen's content, under its bar. Only here does `ClearOfAppBar`
 * clear the bar: other screens that show the same surfaces (a dashboard in
 * Library) lay their content out below an opaque bar.
 */
export function AppScreenContent({ children }: { children: ReactNode }) {
  return (
    <UnderAppBar.Provider value={overlaid}>{children}</UnderAppBar.Provider>
  );
}

/**
 * What the shell draws in an App's place (an error, a failure notice), clear
 * of the bar on the App screen (`appBarClearance`).
 */
export function ClearOfAppBar({
  style,
  children,
}: {
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const clearance = appBarClearance({
    overlaid: useContext(UnderAppBar),
    height: useContext(HeaderHeightContext),
  });
  return <View style={[style, { paddingTop: clearance }]}>{children}</View>;
}

/** Padding around a row of floating controls. */
const rowPadding = byLook({ ios: 8, android: 4 });
/** The drawn size of a floating control, inside the full touch target. */
const floatSize = byLook({ ios: 36, android: 40 });

/**
 * An App's controls, never its title. On its own screen: back and reload,
 * as iOS bar buttons (`appScreenOptions`) or, on Android, tonal icon buttons
 * in a row above the App. Beside the screen in front: reload, hide and close
 * in a row above the App. A row sits on the ground, which an App's own
 * background matches by default, and the App starts below it, so a control
 * never covers the App's title.
 */
export function AppControls({
  onReload,
  onBack,
  inPageBack,
  beside,
}: {
  onReload: () => void;
  /**
   * Android's back button: what the back gesture does on the App's screen
   * (the App's own pages first, then the screen). iOS uses the bar's own
   * back button.
   */
  onBack: () => void;
  /**
   * The App's page has history of its own: the native edge swipe yields to
   * WKWebView's (`useWebHistoryBack`).
   */
  inPageBack: boolean;
  beside?: { onHide: () => void; onClose: () => void };
}) {
  const canGoBack = useCanGoBack();
  if (beside) {
    return (
      <ControlRow>
        <View style={{ flex: 1 }} />
        <ReloadButton onPress={onReload} />
        <IconButton
          label="Hide app"
          glyph="minus"
          tone="float"
          size={floatSize}
          onPress={beside.onHide}
        />
        <IconButton
          label="Close app"
          glyph="close"
          tone="float"
          size={floatSize}
          onPress={beside.onClose}
        />
      </ControlRow>
    );
  }
  const screen = <Stack.Screen options={{ gestureEnabled: !inPageBack }} />;
  if (look === 'ios') {
    return (
      <>
        {screen}
        {/* A native bar item, not a custom view, so the system can move it
          to the vertical bar on iPhone Duo or into the overflow menu. */}
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button icon={glyphs.refresh} onPress={onReload}>
            Reload app
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
      </>
    );
  }
  return (
    <>
      {screen}
      <ControlRow>
        {/* As the native bar did, back shows only with a screen to return to. */}
        {canGoBack ? (
          <IconButton
            label="Back"
            glyph="back"
            tone="float"
            size={floatSize}
            onPress={onBack}
          />
        ) : null}
        <View style={{ flex: 1 }} />
        <ReloadButton onPress={onReload} />
      </ControlRow>
    </>
  );
}

function ControlRow({ children }: { children: ReactNode }) {
  const c = usePalette();
  return (
    <View
      style={{
        minHeight: controls.target + rowPadding * 2,
        paddingHorizontal: rowPadding,
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: c.ground,
      }}
    >
      {children}
    </View>
  );
}

function ReloadButton({ onPress }: { onPress: () => void }) {
  return (
    <IconButton
      label="Reload app"
      glyph="refresh"
      tone="float"
      size={floatSize}
      onPress={onPress}
    />
  );
}
