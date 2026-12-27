import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router';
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
  const navigate = useNavigate();
  const session = authClient.useSession();
  return (
    <AddPasskeyWindow
      appOrigin={Route.useLoaderData()}
      account={session.data?.user.email ?? null}
      onSwitchAccount={async () => {
        // Better Auth reports a failed sign-out in the result, not by throwing.
        const result = await authClient.signOut().catch(() => null);
        if (!result || result.error) throw new Error('Could not sign out');
        await navigate({
          to: '/login',
          search: { redirect: '/passkeys/add' },
        });
      }}
    />
  );
}
