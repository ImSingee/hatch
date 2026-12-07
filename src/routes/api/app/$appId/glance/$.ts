import { createFileRoute } from '@tanstack/react-router';
import { handleGlanceRequest } from '~server/apps/runtime-api/glance';

/** `widgets/*` and `live-activities/*`; the handler rejects any other path. */
export const Route = createFileRoute('/api/app/$appId/glance/$')({
  server: {
    handlers: {
      POST: handleGlanceRequest,
    },
  },
});
