import { createFileRoute } from '@tanstack/react-router';
import { handleShortcutRequest } from '~server/shortcut-page';

/** The page an App's home-screen icon opens; answers without a session. */
export const Route = createFileRoute('/s/$token/')({
  server: { handlers: { GET: handleShortcutRequest } },
});
