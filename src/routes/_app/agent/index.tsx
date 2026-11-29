import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { NewChat } from '~components/agent/new-chat';
import { appsQueryOptions } from '~queries/apps';

export const Route = createFileRoute('/_app/agent/')({
  validateSearch: (search): { prompt?: string; appId?: string } => ({
    prompt: typeof search.prompt === 'string' ? search.prompt : undefined,
    appId: typeof search.appId === 'string' ? search.appId : undefined,
  }),
  loader: async ({ context, location }) => {
    const search = location.search as { appId?: unknown };
    if (typeof search.appId !== 'string') return;
    // Resolve the mention before the Composer mounts so a slow App list cannot
    // overwrite text the user starts typing.
    await context.queryClient
      .ensureQueryData({
        ...appsQueryOptions,
        staleTime: Number.POSITIVE_INFINITY,
      })
      .catch(() => undefined);
  },
  component: AgentIndex,
});

function AgentIndex() {
  const { prompt, appId } = Route.useSearch();
  const navigate = useNavigate();

  return (
    <NewChat
      initialPrompt={prompt}
      initialAppId={appId}
      onStart={(id) => {
        void navigate({ to: '/agent/$threadId', params: { threadId: id } });
      }}
    />
  );
}
