/** What an App's management page reads and does, however it is laid out. */
import { cleanup, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import { AlertDialog, Toast } from '@hatch/ui';
import { UnsettledError, manageRequests } from '../core/app-manage';
import type { AppManage } from '../core/app-manage';
import type { AppSummary } from '../core/apps';
import type { DeskChange } from '../core/desk';
import { UiError } from '../core/errors';
import type { Ctx } from './context';
import { errorText, isCancelled } from './context';
import { changeErrorText } from './managed-app';
import type { ManagedApp } from './managed-app';
import { createPicture } from './picture-state';
import { createRead } from './read';

const isGone = (error: unknown) =>
  error instanceof UiError && error.code === 'not_found';

export type AppDetailsState = ReturnType<typeof createAppDetails>;

export function createAppDetails(props: {
  ctx: Ctx;
  appId: string;
  /** The App was deleted: the page has nothing to show any more. */
  onGone: () => void;
  /** Hears what the instance's events say of the Apps and the pins. */
  onChanged: (listener: (what: DeskChange) => void) => () => void;
}) {
  const { ctx } = props;
  const requests = manageRequests(ctx.instance);
  /** Its id once read: its slug may change. */
  const id = signal(untracked(() => props.appId));
  const read = createRead(ctx, async (stop) => {
    const found = await requests.read(untracked(id), stop);
    id.set(found.id);
    return found;
  });
  const pins = createRead(ctx, requests.pinned);
  const busy = signal<string | null>(null);
  /** Nothing once the App is gone, as when it was deleted elsewhere. While
   * this page deletes it, the answer decides. */
  const app = () =>
    isGone(read.failed()) && busy() === null ? null : read.value();
  cleanup(
    props.onChanged((what) => {
      if (what === 'pins' || what === 'all') void pins.follow();
      if (what === 'apps' || what === 'all') {
        void read.follow();
        followOthers();
      }
    }),
  );
  /** The page may be asked for by slug (a link): the pins have the id the App
   * answered with. */
  const pinCount = () => pins.value()?.get(id()) ?? 0;
  const pinned = () => pinCount() > 0;
  const icon = createPicture(
    () => app()?.iconPath ?? null,
    (path, stop) => ctx.instance.appIcon(path, 128, stop),
  );
  /** What else the page reads of the App, again with it. */
  const others = new Set<() => void>();
  const followOthers = () => {
    for (const again of others) again();
  };
  const refresh = async () => {
    void pins.follow();
    followOthers();
    await read.refresh();
  };
  const managed: ManagedApp = {
    ctx,
    requests,
    busy,
    also(again) {
      others.add(again);
      cleanup(() => others.delete(again));
    },
    async changed() {
      followOthers();
      await read.follow();
      const now = untracked(app);
      if (now) ctx.appChanged(now);
    },
  };
  const failed = () => (read.asked() ? null : read.failed());

  /** One change of the menu's, with what to say of it. */
  const act = async (failedTitle: string, work: () => Promise<void>) => {
    if (untracked(busy)) return;
    busy.set('menu');
    try {
      await work();
    } catch (error) {
      if (error instanceof UnsettledError)
        Toast.show({
          title: t('appDetails.unsettledTitle'),
          description: changeErrorText(error),
          tone: 'warning',
        });
      else if (!isCancelled(error)) Toast.error(failedTitle, errorText(error));
      void read.follow();
    } finally {
      busy.set(null);
    }
  };
  const pin = (current: AppManage) => {
    const on = !untracked(pinned);
    return act(t('appDetails.pinFailed'), async () => {
      if (on) await requests.pin(current.id);
      else await requests.unpin(current.id);
      await pins.follow();
      ctx.appChanged(current);
      Toast.success(
        on ? t('web.dock.pinned') : t('web.library.removedFromDock'),
      );
    });
  };
  const archive = (current: AppManage) => {
    const archived = current.status !== 'archived';
    return act(
      archived ? t('appDetails.archiveFailed') : t('appDetails.restoreFailed'),
      async () => {
        const complete = await requests.archive(current.id, archived);
        ctx.appChanged(current, archived);
        await read.follow();
        if (!complete)
          Toast.show({
            title: archived
              ? t('appDetails.archivePartlyTitle')
              : t('appDetails.restorePartlyTitle'),
            description: archived
              ? t('appDetails.archivePartly')
              : t('appDetails.restorePartly'),
            tone: 'warning',
          });
        else
          Toast.success(
            archived
              ? t('web.appManage.archived')
              : t('web.appManage.unarchived'),
          );
      },
    );
  };
  const remove = async (current: AppManage) => {
    if (
      !(await AlertDialog.confirm({
        title: t('web.appManage.deleteConfirm.title', { name: current.name }),
        description: t('web.appManage.deleteConfirm.body'),
        confirmLabel: t('web.appManage.deleteApp'),
        destructive: true,
      }))
    )
      return;
    await act(t('appDetails.deleteFailed'), async () => {
      const complete = await requests.remove(current.id);
      ctx.appChanged(current, true);
      const title = t('web.appManage.deleted', { name: current.name });
      if (complete) Toast.success(title);
      else
        Toast.show({
          title,
          description: t('appDetails.deletePartly'),
          tone: 'warning',
        });
      props.onGone();
    });
  };

  const { download } = ctx.host;
  const save = (current: AppSummary, mode: 'source' | 'repo') =>
    void download?.(
      `${ctx.instance.origin}/api/app/${encodeURIComponent(current.id)}/download?mode=${mode}`,
    ).catch((error) => {
      if (!isCancelled(error))
        Toast.error(t('appDetails.downloadFailed'), errorText(error));
    });
  const agent = () => {
    const current = untracked(app);
    if (current) ctx.openHere(`/agent?appId=${encodeURIComponent(current.id)}`);
  };
  /** Only an App the host draws takes a theme, and only while it can run. */
  const themed = (current: AppManage) =>
    ctx.host.themeChanged !== undefined &&
    current.runtime === 'native' &&
    current.status !== 'archived' &&
    current.compatibility?.supported !== false;

  return {
    id,
    read,
    app,
    pins,
    pinCount,
    pinned,
    icon,
    busy,
    managed,
    failed,
    refresh,
    pin,
    archive,
    remove,
    save: download === null ? null : save,
    agent,
    themed,
  };
}
