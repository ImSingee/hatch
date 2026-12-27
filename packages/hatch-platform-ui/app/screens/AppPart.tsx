/** The pages under an App's details, each about one part of it. */
import { untracked } from 'nsh';
import type { JSX } from 'nsh';
import type { AppPart, PartTarget } from './AppDetails';
import { AppAiPage } from './app-ai';
import { AppApi, AppApiItem } from './app-api';
import { AppCapabilities } from './app-capabilities';
import { AppDeployment } from './app-deployment';
import { AppDeployments } from './app-deployments';
import { AppDocs, AppDocument } from './app-docs';
import { AppJobs } from './app-jobs';
import { AppKeys } from './app-keys';
import { AppNotificationKinds, AppReach } from './app-reach';
import { AppRelease } from './app-release';
import { AppWebhook } from './app-webhook';
import type { Ctx } from './context';
import { DataTables } from './DataTables';

export type PartPageProps = {
  ctx: Ctx;
  appId: string;
  slug: string;
  /** Goes on to one thing of a part: a version, a document. */
  open: (part: AppPart, item: string) => void;
};

const PAGES: Record<AppPart, (props: PartPageProps) => JSX.Element> = {
  deployments: AppDeployments,
  'deployment-activity': AppDeployments,
  api: AppApi,
  docs: AppDocs,
  'data-tables': DataTables,
  schedules: AppJobs,
  webhook: AppWebhook,
  kv: AppKeys,
  notifications: AppNotificationKinds,
  ai: AppAiPage,
  'native-capabilities': AppCapabilities,
  'app-access': AppReach,
};

/** The parts with a page for each of their things. */
const ITEMS: Partial<
  Record<AppPart, (props: PartPageProps & { item: string }) => JSX.Element>
> = {
  deployments: AppRelease,
  'deployment-activity': AppDeployment,
  api: AppApiItem,
  docs: AppDocument,
};

export function AppPartPage(props: {
  ctx: Ctx;
  target: PartTarget;
  onPart: (target: PartTarget) => void;
}) {
  const { ctx } = props;
  const { appId, slug, part, item } = untracked(() => props.target);
  // The web's page names each part so.
  ctx.showsAt(() => ({
    path: `/app/${encodeURIComponent(slug)}/manage#${part}`,
    of: [part, appId, ...(item ? [item] : [])].join(':'),
  }));
  const page: PartPageProps = {
    ctx,
    appId,
    slug,
    open: (next, about) =>
      props.onPart({ appId, slug, part: next, item: about }),
  };
  const ItemPage = item === undefined ? undefined : ITEMS[part];
  if (ItemPage && item !== undefined) return <ItemPage {...page} item={item} />;
  const PartPage = PAGES[part];
  return <PartPage {...page} />;
}
