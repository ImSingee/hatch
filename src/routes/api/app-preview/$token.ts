import { createFileRoute } from '@tanstack/react-router';
import { handlePreviewLink } from '~server/apps/viewer';

export const Route = createFileRoute('/api/app-preview/$token')({
  server: { handlers: { GET: ({ request }) => handlePreviewLink(request) } },
});
