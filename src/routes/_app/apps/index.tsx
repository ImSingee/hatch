import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { AppLibrary } from '~components/apps/app-library';
import { DeskWindow } from '~components/desk/window';
import { useI18n } from '~i18n';
import { appsQueryOptions } from '~queries/apps';

export const Route = createFileRoute('/_app/apps/')({
  // Read afresh on every visit; the page then follows the query, which the
  // desk refreshes when the Apps change somewhere else (`LiveLists`).
  loader: ({ context }) => context.queryClient.fetchQuery(appsQueryOptions),
  component: AppsPage,
});

function AppsPage() {
  const { t } = useI18n();
  const { data: apps } = useSuspenseQuery(appsQueryOptions);
  return (
    <DeskWindow title={t('nav.allApps')} fill>
      <AppLibrary apps={apps} />
    </DeskWindow>
  );
}
