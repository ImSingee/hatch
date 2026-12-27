import { createFileRoute, redirect } from '@tanstack/react-router';
import { authClient } from '~auth/client';
import { AddPasskeyWindow } from '~components/settings/add-passkey-window';
import { passkeyOriginQueryOptions } from '~queries/passkeys';
import { hasActiveSession } from '~server/auth';

/** Where the platform UI's account page sends the user to add a passkey. */
export const Route = createFileRoute('/passkeys/add')({
  beforeLoad: async () => {
    if (!(await hasActiveSession()))
      throw redirect({ to: '/login', search: { redirect: '/passkeys/add' } });
  },
  loader: ({ context: { queryClient } }) =>
    queryClient.ensureQueryData(passkeyOriginQueryOptions),
  // The page's StandaloneWindow names the browser tab.
  component: AddPasskeyPage,
});

function AddPasskeyPage() {
  const session = authClient.useSession();
  return (
    <AddPasskeyWindow
      appOrigin={Route.useLoaderData()}
      account={session.data?.user.email ?? null}
    />
  );
}
