/** The pages under an App's details, each about one part of it. */
import { untracked } from 'nsh';
import type { AppPart, PartTarget } from './AppDetails';
import { AppAiPage } from './app-ai';
import { AppCapabilities } from './app-capabilities';
import { AppJobs } from './app-jobs';
import { AppKeys } from './app-keys';
import { AppNotificationKinds, AppReach } from './app-reach';
import { AppWebhook } from './app-webhook';
import type { Ctx } from './context';
import { DataTables } from './DataTables';

const PAGES: Record<
  AppPart,
  (props: { ctx: Ctx; appId: string }) => ReturnType<typeof DataTables>
> = {
  'data-tables': DataTables,
  schedules: AppJobs,
  webhook: AppWebhook,
  kv: AppKeys,
  notifications: AppNotificationKinds,
  ai: AppAiPage,
  'native-capabilities': AppCapabilities,
  'app-access': AppReach,
};

export function AppPartPage(props: { ctx: Ctx; target: PartTarget }) {
  const { ctx } = props;
  const { appId, slug, part } = untracked(() => props.target);
  // The web's page names each part so.
  ctx.showsAt(() => ({
    path: `/app/${encodeURIComponent(slug)}/manage#${part}`,
    of: `${part}:${appId}`,
  }));
  const PartPage = PAGES[part];
  return <PartPage ctx={ctx} appId={appId} />;
}
