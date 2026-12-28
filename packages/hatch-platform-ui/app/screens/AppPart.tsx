/** The pages under an App's details, each about one part of it. */
import { untracked } from 'nsh';
import type { AppPart, DetailsTarget, PartTarget } from './AppDetails';
import { AppAiPage } from './app-ai';
import { AppCapabilities } from './app-capabilities';
import { AppJobs } from './app-jobs';
import { AppKeys } from './app-keys';
import { AppNotificationKinds, AppReach } from './app-reach';
import { AppWebhook } from './app-webhook';
import type { Ctx } from './context';
import { DataTables } from './DataTables';

type PartPageProps = {
  ctx: Ctx;
  appId: string;
  /** Goes on to another App. */
  onApp: (app: DetailsTarget) => void;
};

const PAGES: Record<
  AppPart,
  (props: PartPageProps) => ReturnType<typeof DataTables>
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

/** Its place (`partPlace`) is for the screen that shows it to say: this file
 * may still be on its way, and the address would name another page. */
export function AppPartPage(props: {
  ctx: Ctx;
  target: PartTarget;
  onApp: (app: DetailsTarget) => void;
}) {
  const { appId, part } = untracked(() => props.target);
  const PartPage = PAGES[part];
  return <PartPage ctx={props.ctx} appId={appId} onApp={props.onApp} />;
}
