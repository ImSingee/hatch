import { defineAppManifest } from '@hatch/app';

export default defineAppManifest({
  id: __APP_ID__,
  name: __APP_NAME__,
  description: __APP_DESCRIPTION__,
  compatibilityVersion: 2,
  capabilities: {
    database: false,
    frontend: true,
    widgets: true,
    backend: true,
    storage: false,
    cron: false,
    webhook: false,
    kv: false,
    dataTable: true,
  },
  backendMode: 'serverless',
  rpc: {
    proto: 'proto/service.proto',
    service: 'app.v1.CounterService',
  },
  backend: {
    entry: 'backend/main.ts',
    runtime: 'deno-serve',
    network: [],
  },
  app: {
    entry: 'app/main.tsx',
    // Hatch's native runtime: the UI comes from `@hatch/ui`.
    runtime: 'native',
    routes: [
      { path: '/', description: 'Persistent counter' },
      { path: '/about', description: 'About this app' },
    ],
  },
  widgets: [
    {
      id: 'counter',
      name: 'Counter',
      entry: 'app/widgets/counter.tsx',
      // Rendered by the App's native bundle on a surface of its own.
      runtime: 'native',
      defaultSize: { w: 4, h: 3 },
    },
  ],
});
