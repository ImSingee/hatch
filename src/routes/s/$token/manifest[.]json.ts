import { createFileRoute } from '@tanstack/react-router';
import { handleShortcutRequest } from '~server/shortcut-page';

export const Route = createFileRoute('/s/$token/manifest.json')({
  server: { handlers: { GET: handleShortcutRequest } },
});
