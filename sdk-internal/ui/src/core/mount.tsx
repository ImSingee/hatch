import { View, host, mount as nshMount, platform, setTheme } from 'nsh';
import type { Component, JSX, Theme } from 'nsh';
import { Text } from '../display/Text';
import { AlertDialogHost } from '../feedback/Dialog';
import { ToastRegion } from '../feedback/Toast';
import builtInTheme from '../theme.json';
import { If } from './control';
import { deskPhone, look } from './env';
import { followLanguage } from './language';
import { toastsOnPage } from './overlay';
import { platformTheme } from './platform';
import { followTitle } from './shell';
import { keepTheme, scopedTokens } from './theme-scope';

type ThemeVars = Record<string, string | number>;
type ThemeDocument = { cssVars?: { theme?: ThemeVars; light?: ThemeVars } };

function isThemeDocument(value: unknown): value is ThemeDocument {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as ThemeDocument).cssVars === 'object'
  );
}

/**
 * The theme in what the host sent: `hatch.theme.get` answers
 * `{ ok: true, theme }`, the `hatch.theme` event carries `{ theme }` (see
 * `docs/app-native-runtime.md`); a bare theme is accepted too.
 */
function themeIn(value: unknown): ThemeDocument | null {
  if (isThemeDocument(value)) return value;
  if (typeof value !== 'object' || value === null) return null;
  const message = value as { ok?: boolean; theme?: unknown };
  if (message.ok === false) return null;
  return isThemeDocument(message.theme) ? message.theme : null;
}

type EngineTheme = Theme & { cssVars: { theme: ThemeVars } };

/** The engine's own theme, without the kept ones. */
let shownTheme: EngineTheme = builtInTheme;

/** Sets `theme` with the platform's font where it names none of its own, and
 * with the colours of the themes kept for parts of the UI. */
function applyTheme(theme: EngineTheme): void {
  const { cssVars } = platformTheme(theme, look, deskPhone);
  setTheme({
    cssVars: { ...cssVars, light: { ...cssVars.light, ...scopedTokens() } },
  });
  shownTheme = theme;
}

/**
 * Keeps `value`, a theme as a host sends one, under `name` for the parts of a
 * shell UI drawn in it (`ThemeScope`); one kept before by that name changes
 * where it is drawn. Whether NSH could read it.
 */
export function defineTheme(name: string, value: unknown): boolean {
  const theme = themeIn(value);
  if (!theme) return false;
  const restore = keepTheme(name, theme.cssVars?.light ?? {});
  try {
    applyTheme(shownTheme);
    return true;
  } catch (error) {
    restore();
    console.warn(`@hatch/ui: a theme was not kept: ${String(error)}`);
    return false;
  }
}

/**
 * Applies a theme the host sent, over the built-in Desk theme: NSH replaces
 * the whole theme, so a token the host left out keeps its built-in value
 * instead of leaving the classes that name it unresolved.
 */
export function applyHostTheme(value: unknown): void {
  const sent = themeIn(value);
  if (!sent) return;
  try {
    applyTheme({
      cssVars: {
        theme: { ...builtInTheme.cssVars.theme, ...sent.cssVars?.theme },
        light: { ...builtInTheme.cssVars.light, ...sent.cssVars?.light },
      },
    });
  } catch (error) {
    // NSH keeps the theme shown when it cannot read one.
    console.warn(
      `@hatch/ui: the host's theme was not applied: ${String(error)}`,
    );
  }
}

/**
 * Follows the shell's theme: the one it started the App with, which the
 * first frame draws in, then `hatch.theme.get` once and `hatch.theme`. An
 * older host starts the App with none; its first frames are the built-in
 * theme's.
 */
function followHostTheme(): void {
  if (!host.available()) return;
  applyHostTheme(host.params.theme);
  host.on('hatch.theme', applyHostTheme);
  host.call('hatch.theme.get').then(applyHostTheme, () => {
    // A host without the call keeps the built-in theme.
  });
}

function Root(props: { app: Component }): JSX.Element {
  const App = props.app;
  followTitle();
  return (
    <View class="flex-1 bg-surface-window text-foreground font-sans">
      <App />
      <If when={toastsOnPage()}>
        <ToastRegion />
      </If>
      <AlertDialogHost />
    </View>
  );
}

/**
 * What a widget engine reports to `@hatch/app/widget`, whose hooks read it:
 * `start` once its root renders (the host's widget events are heard from
 * then), `layout` with the root's size in points on every layout.
 */
export type WidgetSurfaceHost = {
  start(): void;
  layout(size: { width: number; height: number }): void;
};

type WidgetRegistry = {
  widgets: Readonly<Record<string, Component>>;
  host: WidgetSurfaceHost;
};

let registry: WidgetRegistry | undefined;
/** Set by `registerWidgets`: the generated entry starts the surface. */
let deferred = false;
let pendingApp: Component | undefined;
let shown: (() => void) | undefined;

/**
 * Registers the App's native widgets by id, for the surface the host asks
 * for (`host.params.surface` is `widget:<id>`). The build generates the call
 * from the manifest (`app/__hatch_widgets.tsx`) and runs it before the App's
 * entry; App source does not call it.
 *
 * From then on `mount` only records the App, and the generated entry's own
 * code shows the surface (`startSurfaces`). NSH takes in `nsh.json`'s theme
 * and Tailwind tokens when the entry module's own code runs, after the
 * modules it imports: a surface rendered from inside an imported module
 * draws before that, and NSH warns about every token class it meets.
 */
export function registerWidgets(
  widgets: Readonly<Record<string, Component>>,
  host: WidgetSurfaceHost,
): void {
  registry = { widgets, host };
  deferred = true;
}

/**
 * Shows the surface the host asked for: the widget, or the App `mount`
 * recorded (or, once the App calls `mount`, that). Called by the generated
 * entry of an App with native widgets, after the App's entry has run.
 */
export function startSurfaces(): void {
  if (!deferred) return;
  deferred = false;
  shown ??= show(pendingApp);
}

/**
 * What this engine renders, from `host.params.surface`: the App (no
 * surface, `app` or anything else a host names), or `widget:<id>`.
 */
export function surfaceOf(
  params: Readonly<Record<string, unknown>>,
): { kind: 'app' } | { kind: 'widget'; id: string } {
  const surface = params.surface;
  if (typeof surface === 'string' && surface.startsWith('widget:')) {
    return { kind: 'widget', id: surface.slice('widget:'.length) };
  }
  return { kind: 'app' };
}

/**
 * What a widget's engine draws on. The host draws the card around it
 * (background, padding, title) and shows it through, but on Windows: there
 * NSH gives a view in another program an opaque ground, white for every App
 * (`nsh.json` pins `appearance` to light, and a dark theme only brings its
 * colors), so the root draws the card's own.
 */
const WIDGET_ROOT =
  platform.os === 'windows'
    ? 'flex-1 bg-card text-foreground font-sans'
    : 'flex-1 text-foreground font-sans';

/**
 * A widget's engine: the widget alone, filling the host's view, with no
 * shell title; its root's size goes to the widget hooks.
 */
function WidgetRoot(props: { id: string }): JSX.Element {
  // Only the registry's own entries: `constructor` is no widget.
  const found =
    registry && Object.hasOwn(registry.widgets, props.id)
      ? registry.widgets[props.id]
      : undefined;
  if (!registry || !found) return <MissingWidget id={props.id} />;
  const Widget = found;
  const host = registry.host;
  host.start();
  return (
    <View testID="hatch-widget" class={WIDGET_ROOT}>
      {/* The widget's content box: the size `useWidgetSize` reports. */}
      <View
        class="flex-1"
        onLayout={(event) => {
          const { width, height } = event.bounds.size;
          host.layout({ width, height });
        }}
      >
        <Widget />
      </View>
      <If when={toastsOnPage()}>
        <ToastRegion />
      </If>
      <AlertDialogHost />
    </View>
  );
}

/** A host asked for a widget this version of the App does not have. */
function MissingWidget(props: { id: string }): JSX.Element {
  return (
    <View testID="hatch-widget" class={WIDGET_ROOT}>
      <View class="flex-1 items-center justify-center p-4">
        <Text tone="muted" align="center">
          {`This App has no widget "${props.id}" any more.`}
        </Text>
      </View>
    </View>
  );
}

/**
 * Starts the App: renders `app` into the shell, follows the shell's theme,
 * keeps the shell's title on the shown page's and hosts toasts. Call it
 * once, in `app/main.tsx`. An App with translations (`nsh/i18n`) shows in the
 * user's language also where the device's tag names a script the App's does
 * not (`zh-Hans-CN` finds `zh-CN`), until the App sets one (`setLocale`).
 *
 * A host that shows one of the App's widgets starts the same bundle with
 * `host.params.surface` set to `widget:<id>`: `mount` then renders that
 * widget instead of `app`, never the App around it.
 */
export function mount(app: Component): () => void {
  if (deferred) pendingApp ??= app;
  else shown ??= show(app);
  return () => shown?.();
}

/** Renders this engine's surface; nothing while the App is not known yet. */
function show(app: Component | undefined): (() => void) | undefined {
  const surface = surfaceOf(host.available() ? host.params : {});
  if (surface.kind === 'app' && !app) return undefined;
  // The built-in theme (`nsh.json`) names the Desk font: on iOS and Android
  // the first frame draws with the platform's already.
  if (look !== 'web') applyTheme(builtInTheme);
  followHostTheme();
  followLanguage();
  return surface.kind === 'widget'
    ? nshMount(WidgetRoot, { id: surface.id })
    : nshMount(Root, { app: app! });
}
