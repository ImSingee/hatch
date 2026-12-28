import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';
import viteReact from '@vitejs/plugin-react';
import type { Plugin } from 'vite';

// `nsh` exists only inside the NSH runtime; unit tests of the native SDK
// entries resolve it to a stub they mock.
const NSH_MODULE_STUB_PATH = fileURLToPath(
  new URL(
    './src/server/apps/native/test-fixtures/nsh-module.ts',
    import.meta.url,
  ),
);

const NATIVE_PLAYER_FIXTURE = `<!doctype html>
<meta name="hatch-app-runtime" content="native">
<title>Native player</title>
<script>
  window.received = [];
  // Every \`connect\` the card sends; like the player, the page takes only
  // the first.
  window.connects = 0;
  addEventListener('message', (event) => {
    if (event.data?.type === 'connect') window.connects += 1;
  });
  addEventListener('message', function onConnect(event) {
    if (event.data?.protocol !== 'hatch.app-surface/1' || !event.ports[0]) return;
    removeEventListener('message', onConnect);
    const port = event.ports[0];
    window.surfacePort = port;
    port.onmessage = (message) => {
      window.received.push(message.data);
      if (message.data.type === 'init') {
        port.postMessage({ type: 'hello', appId: 'native-app', deploymentId: 'd1' });
        port.postMessage({ type: 'title', title: 'Native home' });
        port.postMessage({ type: 'route', route: message.data.route });
      }
      if (message.data.type === 'navigate') {
        port.postMessage({ type: 'route', route: message.data.route });
      }
    };
  });
</script>`;

// The two web UIs' pages in a browser that chose NSH, for `web-ui.browser.test.ts`:
// Settings is React's, a chat the platform UI's.
const REACT_PAGE = `<!doctype html><html data-web-ui="nsh"><title>React</title>
<script type="module">
  import { leaveForNsh } from '/src/web-ui.ts';
  // As the router does: the link is in the history before the root route
  // hands over.
  window.follow = (href) => {
    history.pushState(null, '', href);
    return leaveForNsh(href);
  };
</script>`;

// App views embed `/app/<slug>/embed/`, and the web host's widgets
// `/mobile/widget/<dashboard>/<placement>`. Serve a blank same-origin document
// there so the iframe never boots the Browser Mode runner page instead.
function appEmbedFixture(): Plugin {
  return {
    name: 'app-embed-test-fixture',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const page = /^\/(settings|agent)\/handover/.exec(req.url ?? '')?.[1];
        if (page) {
          res.setHeader('Content-Type', 'text/html');
          res.end(
            page === 'settings'
              ? REACT_PAGE
              : '<!doctype html><title>NSH</title>',
          );
          return;
        }
        if (!/^\/(app\/[^/]+\/embed|mobile\/widget)\//.test(req.url ?? ''))
          return next();
        res.setHeader('Content-Type', 'text/html');
        // `native-*` slugs get a stand-in for the native player page: it
        // records what the surface sends and answers like the player.
        if (/^\/app\/native-[^/]+\/embed\//.test(req.url ?? '')) {
          res.end(NATIVE_PLAYER_FIXTURE);
          return;
        }
        // `/app/<slug>/embed/404` answers with that status.
        const status = /\/embed\/([45]\d\d)$/.exec(req.url ?? '')?.[1];
        if (status) res.statusCode = Number(status);
        res.end('<!doctype html><title>Embedded app</title>');
      });
    },
  };
}

export default defineConfig({
  test: {
    maxWorkers: 2,
    passWithNoTests: true,
    projects: [
      {
        resolve: {
          tsconfigPaths: true,
          alias: { nsh: NSH_MODULE_STUB_PATH },
        },
        test: {
          name: 'unit',
          environment: 'node',
          env: {
            // Runner code resolves its env snapshot when no OS sandbox is
            // available (e.g. Linux without root), which requires APP_URL.
            APP_URL: 'http://localhost:3700',
          },
          include: [
            'src/**/*.{test,spec}.{ts,tsx}',
            'packages/hatch-cli/src/**/*.{test,spec}.ts',
            'packages/hatch-platform-api/*.test.ts',
            'packages/hatch-design-tokens/test/**/*.test.ts',
            'scripts/**/*.test.ts',
            'clients/{android,ios}/scripts/*.test.ts',
            'sdk-internal/ui/test/**/*.test.ts',
            'packages/hatch-platform-ui/test/**/*.test.ts',
          ],
          exclude: ['src/**/*.browser.{test,spec}.{ts,tsx}'],
        },
      },
      {
        define: {
          __RPC_BASE_URL__: JSON.stringify('/test-rpc'),
        },
        resolve: {
          tsconfigPaths: true,
        },
        server: {
          // Skip warming server-backed modules that browser tests mock.
          preTransformRequests: false,
        },
        optimizeDeps: {
          exclude: ['@tanstack/react-start', '@tanstack/react-start/server'],
          // The Composer imports these entry points directly. Prebundle
          // them before Browser Mode starts so Vite never reloads the page
          // mid-test when it discovers a lazily rendered Composer.
          include: [
            '@floating-ui/dom',
            '@tiptap/pm/history',
            '@tiptap/pm/state',
            '@tiptap/suggestion',
          ],
        },
        plugins: [appEmbedFixture(), viteReact()],
        test: {
          name: 'browser',
          globals: true,
          setupFiles: ['./vitest.browser.setup.ts'],
          include: [
            'src/**/*.browser.{test,spec}.{ts,tsx}',
            'clients/web/test/**/*.browser.test.ts',
          ],
          deps: {
            optimizer: {
              client: {
                enabled: false,
              },
            },
          },
          browser: {
            enabled: true,
            provider: playwright(),
            instances: [{ browser: 'chromium' }],
            headless: true,
            viewport: {
              width: 1280,
              height: 720,
            },
            screenshotFailures: true,
          },
        },
      },
    ],
  },
});
