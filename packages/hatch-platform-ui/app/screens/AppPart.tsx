/** The pages under an App's details, each about one part of it. */
import { untracked } from 'nsh';
import type { JSX } from 'nsh';
import { If } from '@hatch/ui';
import { t } from 'nsh/i18n';
import { manageRequests } from '../core/app-manage';
import type { DeskChange } from '../core/desk';
import { hasItems } from '../core/links';
import type { AppPart, AppPartWithItems } from '../core/links';
import type { DetailsTarget, PartTarget } from './AppDetails';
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
import type { Screens } from './screens';

export type PartPageProps = {
  ctx: Ctx;
  appId: string;
  slug: string;
  Markdown: Screens['AppMarkdown'];
  /** Calls `listener` for each change the instance tells of. */
  onChanged: (listener: (what: DeskChange) => void) => () => void;
  /** Goes on to one thing of a part: a version, a document. */
  open: (part: AppPartWithItems, item: string) => void;
  /** Goes on to another App. */
  onApp: (app: DetailsTarget) => void;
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

export type AppPartProps = {
  ctx: Ctx;
  Markdown: PartPageProps['Markdown'];
  target: PartTarget;
  onChanged: PartPageProps['onChanged'];
  onPart: (target: PartTarget) => void;
  onApp: (app: DetailsTarget) => void;
  /** Hears the App's slug where the target may have another one. */
  onSlug: (slug: string) => void;
};

/** Its place (`partPlace`) is for `PartRoute` to say. */
export function AppPartPage(props: AppPartProps) {
  const { ctx } = props;
  const { appId, slug, part, item } = untracked(() => props.target);
  if (appId !== slug) return <Part {...props} />;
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
        props.onSlug(now);
        return (
          <Part {...props} target={{ appId: id, slug: now, part, item }} />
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
    Markdown: props.Markdown,
    onChanged: props.onChanged,
    open: (next, about) =>
      props.onPart({ appId, slug, part: next, item: about }),
    onApp: props.onApp,
  };
  if (item !== undefined && hasItems(part)) {
    const ItemPage = ITEMS[part];
    return <ItemPage {...page} item={item} />;
  }
  const PartPage = PAGES[part];
  return <PartPage {...page} />;
}
