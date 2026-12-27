/** Settings, Backends: the backend of every deployed App that has one. */
import { signal } from 'nsh';
import { t } from 'nsh/i18n';
import { EmptyState, IconServer, If, List, ListItem, Toast } from '@hatch/ui';
import type { AppBackend } from '../core/status';
import {
  BackendDialog,
  backendBadge,
  backendLine,
  backendMenu,
  createBackendActions,
} from './backend-parts';
import type { Ctx } from './context';
import { errorText, isCancelled } from './context';
import { createRead } from './read';
import { ReadPage } from './ReadPage';

/** Backends start on a request and start again by themselves: no event says
 * so. As often as the web's page reads them. */
const READ_AGAIN_MS = 2000;

export function Backends(props: { ctx: Ctx }) {
  const { ctx } = props;
  const read = createRead(ctx, (stop) => ctx.instance.backends(stop), {
    every: () => READ_AGAIN_MS,
  });
  const actions = createBackendActions(ctx, read.follow);
  /** The App whose backend the dialog shows. */
  const open = signal<string | null>(null);
  const shown = () =>
    read.value()?.find((backend) => backend.id === open()) ?? null;
  const manage = (backend: AppBackend) => {
    open.set(null);
    ctx
      .openUrl(
        `${ctx.instance.origin}/app/${encodeURIComponent(backend.slug)}/manage`,
      )
      .catch((error: unknown) => {
        if (!isCancelled(error))
          Toast.error(t('appDetails.manageFailed'), errorText(error));
      });
  };
  return (
    <>
      <ReadPage
        title={t('backends.title')}
        description={t('backends.description')}
        read={read}
        failedTitle={t('backends.loadFailed')}
      >
        {(backends) => (
          <If
            when={backends().length > 0}
            else={
              <EmptyState
                icon={IconServer}
                title={t('backends.emptyTitle')}
                description={t('backends.emptyDescription')}
              />
            }
          >
            <List
              items={backends()}
              getKey={(backend) => backend.id}
              renderItem={(backend) => (
                <ListItem
                  avatar={{
                    name: backend().name,
                    shape: 'tile',
                    colorKey: backend().id,
                  }}
                  title={backend().name}
                  description={backendLine(backend())}
                  badge={backendBadge(backend())}
                  menu={backendMenu(backend(), actions, () =>
                    manage(backend()),
                  )}
                  onPress={() => open.set(backend().id)}
                />
              )}
            />
          </If>
        )}
      </ReadPage>
      <BackendDialog
        backend={shown}
        actions={actions}
        onManage={manage}
        onClose={() => open.set(null)}
      />
    </>
  );
}
