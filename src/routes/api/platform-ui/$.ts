import { createFileRoute } from '@tanstack/react-router';
import { serveWebUiFile } from '~server/web-ui';

/** The files of the platform UI for browsers. They are the same for every
 * viewer and hold no data, so they need no session. */
export const Route = createFileRoute('/api/platform-ui/$')({
  server: {
    handlers: {
      GET: ({ request, params }) =>
        serveWebUiFile(
          params._splat ?? '',
          request.headers.get('accept-encoding'),
        ),
    },
  },
});
