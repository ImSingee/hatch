/** Settings, Backends: the backend of every deployed App that has one. */
import { effect, locale, signal } from 'nsh';
import { t } from 'nsh/i18n';
import { EmptyState, IconServer, If, List, ListItem } from '@hatch/ui';
import { managePath } from '../core/links';
import type { AppBackend } from '../core/status';
import {
  BackendDialog,
  backendBadge,
  backendLine,
  backendMenu,
  createBackendActions,
} from './backend-parts';
import type { Ctx } from './context';
import { BackendsCard } from './desk/StatusPages';
import { OnDesk } from './OnDesk';
import { createRead } from './read';
import { ReadPage } from './ReadPage';

/** Backends start on a request and start again by themselves: no event says
 * so. As often as the web's page reads them. */
const READ_AGAIN_MS = 2000;

const byName = (backends: readonly AppBackend[]): AppBackend[] =>
  [...backends].sort((a, b) => a.name.localeCompare(b.name, locale()));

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
  // One that is gone does not open again by itself when it is back.
  effect(() => {
    if (read.value() && !shown()) open.set(null);
  });
  const manage = (backend: AppBackend) => {
    open.set(null);
    ctx.openHere(managePath(backend.slug));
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
          <OnDesk
            desk={() => (
              <BackendsCard
                ctx={ctx}
                backends={() => byName(backends())}
                actions={actions}
              />
            )}
            else={() => (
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
                  items={byName(backends())}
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
          />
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
