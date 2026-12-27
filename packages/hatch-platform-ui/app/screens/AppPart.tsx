/** The pages under an App's details, each about one part of it. */
import { untracked } from 'nsh';
import type { JSX } from 'nsh';
import { If } from '@hatch/ui';
import { t } from 'nsh/i18n';
import { manageRequests } from '../core/app-manage';
import { hasItems } from '../core/links';
import type { AppPart, AppPartWithItems } from '../core/links';
import type { PartTarget } from './AppDetails';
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
import { createRead } from './read';
import { ReadPage } from './ReadPage';

export type PartPageProps = {
  ctx: Ctx;
  appId: string;
  slug: string;
  /** Goes on to one thing of a part: a version, a document. */
  open: (part: AppPartWithItems, item: string) => void;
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
const ITEMS: Record<
  AppPartWithItems,
  (props: PartPageProps & { item: string }) => JSX.Element
> = {
  deployments: AppRelease,
  'deployment-activity': AppDeployment,
  api: AppApiItem,
  docs: AppDocument,
};

type AppPartProps = {
  ctx: Ctx;
  target: PartTarget;
  onPart: (target: PartTarget) => void;
};

/** Its place (`partPlace`) is for the screen that shows it to say: this file
 * may still be on its way, and the address would name another page. */
export function AppPartPage(props: AppPartProps) {
  const { ctx } = props;
  const { appId, slug, part, item } = untracked(() => props.target);
  if (appId !== slug)
    return <Part ctx={ctx} target={props.target} onPart={props.onPart} />;
  // From a link, which has one name for both: the parts ask by the id.
  const app = createRead(ctx, (stop) =>
    manageRequests(ctx.instance).read(appId, stop),
  );
  return (
    <If
      when={app.value()}
      else={
        <ReadPage
          title={t('appDetails.title')}
          read={app}
          failedTitle={t('appDetails.loadFailed')}
        >
          {() => null}
        </ReadPage>
      }
    >
      {(found) => {
        const { id, slug: now } = untracked(found);
        return (
          <Part
            ctx={ctx}
            target={{ appId: id, slug: now, part, item }}
            onPart={props.onPart}
          />
        );
      }}
    </If>
  );
}

function Part(props: AppPartProps) {
  const { ctx } = props;
  const { appId, slug, part, item } = untracked(() => props.target);
  const page: PartPageProps = {
    ctx,
    appId,
    slug,
    open: (next, about) =>
      props.onPart({ appId, slug, part: next, item: about }),
  };
  if (item !== undefined && hasItems(part)) {
    const ItemPage = ITEMS[part];
    return <ItemPage {...page} item={item} />;
  }
  const PartPage = PAGES[part];
  return <PartPage {...page} />;
}
