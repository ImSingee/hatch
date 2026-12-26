/** The player page around a native App, run in a page as the build serves it. */
import { afterEach, expect, test, vi } from 'vitest';
import {
  startNativePlayer,
  type NativePlayerConfig,
} from '../../../../sdk-internal/app/src/native-player';
import { NATIVE_SURFACE_PROTOCOL } from '../../../../sdk-internal/app/src/native-surface';

const themeOf = (background: string, foreground: string) => ({
  cssVars: { light: { background, foreground } },
});
const DARK = { key: 'dark', theme: themeOf('#262933', '#f1f2f6') };
const LIGHT = { key: 'light', theme: themeOf('#f6f7fb', '#1e2230') };

// Stands in for the packaged NSH runtime: the App runs, and its engine can
// panic later, which NSH reports with `trapped` set.
const RUNTIME = `data:text/javascript,${encodeURIComponent(`
export async function createPlayer(element, options) {
  const player = {
    trapped: false,
    runModule: async () => {},
    hostEvent: (event, payload) =>
      globalThis.playerStandIn.events.push({ event, payload }),
    loadSides: async () => {},
    prefetchSides: () => {},
    preloadSides: () => {},
  };
  globalThis.playerStandIn = {
    events: [],
    panic(message) {
      player.trapped = true;
      options.onError(message);
    },
  };
  return player;
}`)}`;

const standIn = () =>
  (
    globalThis as unknown as {
      playerStandIn?: {
        events: { event: string; payload: { theme?: unknown } }[];
        panic: (message: string) => void;
      };
    }
  ).playerStandIn;

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  document.documentElement.removeAttribute('style');
});

test('the page behind the App takes a theme change too', async () => {
  const config: NativePlayerConfig = {
    appId: 'app-1',
    deploymentId: '',
    name: 'Tasks',
    nshAppId: 'dev.hatch.app.app-1',
    runtime: { base: '/', module: RUNTIME, wasm: '', data: {}, sides: {} },
    app: {
      code: '',
      chunks: {},
      assets: {},
      fonts: [],
      chunkFonts: {},
      chunkSides: {},
      entryChunks: [],
      nativeExports: {},
    },
    grant: '{}',
    rpc: null,
    data: null,
    themes: {},
    theme: DARK,
    defaultAccent: 'indigo',
  };
  // As the page is served: its stylesheet carries the theme of the load.
  document.body.innerHTML = `
    <style>
      :root { --hatch-player-background: #262933; }
      #ground { background: var(--hatch-player-background); }
      #status { color: #f1f2f6; }
    </style>
    <div id="ground"></div><div id="app"></div><div id="status"></div>`;
  const script = document.createElement('script');
  script.type = 'application/json';
  script.id = 'hatch-player';
  script.textContent = JSON.stringify(config);
  document.body.append(script);
  let answer = DARK;
  vi.stubGlobal('fetch', async () => Response.json(answer));

  void startNativePlayer();
  const { port1: surface, port2 } = new MessageChannel();
  window.dispatchEvent(
    new MessageEvent('message', {
      source: window.parent,
      origin: location.origin,
      data: { protocol: NATIVE_SURFACE_PROTOCOL, type: 'connect' },
      ports: [port2],
    }),
  );
  surface.postMessage({
    type: 'init',
    route: '',
    accent: 'indigo',
    themeKey: 'one',
    visible: true,
  });
  const styleOf = (id: string) =>
    getComputedStyle(document.getElementById(id)!);
  await vi.waitFor(() =>
    expect(standIn()?.events.at(-1)?.payload.theme).toEqual(DARK.theme),
  );
  expect(styleOf('ground').backgroundColor).toBe('rgb(38, 41, 51)');

  answer = LIGHT;
  surface.postMessage({ type: 'theme', accent: 'indigo', themeKey: 'two' });
  await vi.waitFor(() =>
    expect(standIn()?.events.at(-1)?.payload.theme).toEqual(LIGHT.theme),
  );
  // An error shown from now on is dark text over the light App.
  standIn()!.panic('it stopped');
  expect(document.getElementById('status')!.textContent).toContain(
    'it stopped',
  );
  expect(styleOf('status').color).toBe('rgb(30, 34, 48)');
  expect(styleOf('ground').backgroundColor).toBe('rgb(246, 247, 251)');
});
