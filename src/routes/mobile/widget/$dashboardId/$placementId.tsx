import { useDocumentTitle } from '@mantine/hooks';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect, useLocation } from '@tanstack/react-router';
import { useCallback } from 'react';
import {
  MobileWidgetFrame,
  unitsFromHash,
  useReportedState,
} from '~components/dashboard/mobile-widget';
import type { WidgetUnits } from '~components/dashboard/mobile-widget';
import { useI18n } from '~i18n';
import { dashboardQueryOptions } from '~queries/dashboards';
import { themeQueries } from '~queries/theme';
import { hasActiveSession } from '~server/auth';
import { useNativeHostDocument } from '~ui/theme';

// One web widget of a dashboard for the platform UI's Desk, which shows it in
// a web view of its own (see mobile-widget.tsx); outside the web App shell.
export const Route = createFileRoute(
  '/mobile/widget/$dashboardId/$placementId',
)({
  beforeLoad: async () => {
    if (!(await hasActiveSession())) throw redirect({ to: '/login' });
  },
  component: MobileWidgetPage,
});

function MobileWidgetPage() {
  const { dashboardId, placementId } = Route.useParams();
  // `#w=4&h=2`: the widget's grid units when the web view opened it.
  const units = useLocation({
    select: (location) => unitsFromHash(location.hash),
  });
  // The web view sits over the platform UI's card; see native-host.ts.
  useNativeHostDocument();
  return (
    <MobileWidget
      key={`${dashboardId}/${placementId}`}
      dashboardId={dashboardId}
      placementId={placementId}
      units={units}
    />
  );
}

/** Reads the dashboard, then runs its widget `placementId`. */
function MobileWidget({
  dashboardId,
  placementId,
  units,
}: {
  dashboardId: string;
  placementId: string;
  units: WidgetUnits | null;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const onThemeChange = useCallback(
    () => void queryClient.invalidateQueries(themeQueries),
    [queryClient],
  );
  const data = useQuery(dashboardQueryOptions(dashboardId));
  const item = data.data?.widgets.find((entry) => entry.id === placementId);
  useDocumentTitle(item?.name ?? t('dashboard.fallbackName'));
  // Only web widgets run here; the host runs native ones.
  const runnable = item?.runtime === 'web' ? item : null;
  useReportedState({
    status: !runnable && (data.isError || data.isSuccess) ? 'error' : 'loading',
    refreshable: false,
    refreshing: false,
  });
  if (!runnable) return null;
  return (
    <MobileWidgetFrame
      onThemeChange={onThemeChange}
      item={runnable}
      units={units ?? runnable.defaultSize}
    />
  );
}
