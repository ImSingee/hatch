import { createFileRoute } from '@tanstack/react-router';
import { handleShortcutRequest } from '~server/shortcut-page';

export const Route = createFileRoute('/s/$token/icon.png')({
  server: { handlers: { GET: handleShortcutRequest } },
});
