/** An App's backend, databases and files, as sections of its page. */
import { Text, View, signal, untracked } from 'nsh';
import type { Signal } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import {
  Badge,
  Button,
  Dialog,
  Icon,
  IconAlertTriangle,
  IconButton,
  IconDatabase,
  IconFolder,
  IconPlayerPlay,
  IconPlayerStop,
  IconRefresh,
  IconTable,
  IconTrash,
  If,
  TextField,
  Toast,
  Tooltip,
} from '@hatch/ui';
import { IconServerBolt } from '../icons';
import type { AppManage, NetworkAccess } from '../../../core/app-manage';
import type { AppBackend } from '../../../core/status';
import { createBackendActions, possible } from '../../backend-parts';
import { isCancelled } from '../../context';
import { changeErrorText } from '../../managed-app';
import { createRead } from '../../read';
import {
  Code,
  CodeChip,
  Dot,
  PartFact,
  PartHeading,
  Rich,
  When,
  Words,
} from '../parts';

import type { SectionProps } from './shared';

/** A backend starts on a request, and again by itself, with no event that
 * says so. */
const READ_AGAIN_MS = 2000;

const statusText = (backend: AppBackend) =>
  backend.state === 'running'
    ? t('web.backends.status.running')
    : backend.state === 'starting'
      ? t('web.backends.status.starting')
      : // It crashed, and is about to be started again.
        backend.keepAlive
        ? t('web.backends.status.restarting')
        : t('web.backends.status.stopped');

const count = (many: number, one: () => string, other: () => string) =>
  many === 1 ? one() : other();

/** Its state in words, with how often it was started again, what still
 * finishes and how it last failed. */
export function BackendStatus(props: {
  backend: () => AppBackend;
  size?: 'xs' | 'md';
  muted?: boolean;
}) {
  const { backend } = props;
  return (
    <View class="flex-row items-center gap-1.5">
      <Dot on={backend().state === 'running'} />
      <Words size={props.size} tone={props.muted ? 'muted' : 'default'}>
        {statusText(backend())}
      </Words>
      <If when={backend().restarts > 0}>
        <Tooltip
          label={count(
            backend().restarts,
            () => t('web.backends.autoRestarted.one', { count: 1 }),
            () =>
              t('web.backends.autoRestarted.other', {
                count: backend().restarts,
              }),
          )}
        >
          <Badge label={`×${backend().restarts}`} tone="warning" />
        </Tooltip>
      </If>
      <If when={backend().draining > 0}>
        <Tooltip
          label={count(
            backend().draining,
            () => t('web.backends.drainingHint.one', { count: 1 }),
            () =>
              t('web.backends.drainingHint.other', {
                count: backend().draining,
              }),
          )}
        >
          <Badge
            label={count(
              backend().draining,
              () => t('web.backends.draining.one', { count: 1 }),
              () =>
                t('web.backends.draining.other', { count: backend().draining }),
            )}
          />
        </Tooltip>
      </If>
      <If when={backend().lastError}>
        {(error) => (
          <Tooltip label={error()}>
            <Icon
              icon={IconAlertTriangle}
              size="sm"
              tone="danger"
              label={error()}
            />
          </Tooltip>
        )}
      </If>
    </View>
  );
}

/** Starting, stopping and restarting it. `name`: of its App, where the page
 * is about more than one. */
export function BackendControls(props: {
  backend: () => AppBackend;
  actions: ReturnType<typeof createBackendActions>;
  named?: boolean;
}) {
  const { backend, actions } = props;
  const can = () => possible(backend());
  const busy = () => actions.busy(backend().id) !== null;
  const run = (act: 'start' | 'stop' | 'forceStop' | 'restart') => () =>
    actions.run(untracked(backend), act);
  const name = () => backend().name;
  return (
    <View class="flex-row items-center gap-1">
      <IconButton
        size="sm"
        icon={IconPlayerPlay}
        label={
          props.named
            ? t('web.backends.action.startNamed', { name: name() })
            : t('web.backends.action.startBackend')
        }
        disabled={busy() || !can().start}
        onPress={run('start')}
      />
      <IconButton
        size="sm"
        icon={IconPlayerStop}
        label={
          can().forceStop
            ? props.named
              ? t('web.backends.action.forceStopNamed', { name: name() })
              : t('web.backends.action.forceStopBackend')
            : props.named
              ? t('web.backends.action.stopNamed', { name: name() })
              : t('web.backends.action.stopBackend')
        }
        disabled={busy() || !(can().stop || can().forceStop)}
        onPress={() => run(untracked(can).forceStop ? 'forceStop' : 'stop')()}
      />
      <IconButton
        size="sm"
        icon={IconRefresh}
        label={
          props.named
            ? t('web.backends.action.restartNamed', { name: name() })
            : t('web.backends.action.restartBackend')
        }
        disabled={busy() || !can().restart}
        onPress={run('restart')}
      />
    </View>
  );
}

/** The signal or the code it last ended with. */
export const exitText = (backend: AppBackend): string =>
  backend.lastExitSignal ??
  (backend.lastExitCode === null
    ? '—'
    : t('web.backends.lastExitCode', { code: backend.lastExitCode }));

const networkText = (network: NetworkAccess) =>
  network.mode === 'blocked'
    ? t('web.network.blocked')
    : network.mode === 'restricted'
      ? t('web.network.restricted')
      : network.undeclared
        ? t('web.network.unrestrictedLegacy')
        : t('web.network.unrestricted');

/** What it may reach on the network. */
export function NetworkDetails(props: {
  access: NetworkAccess | null;
  /** It talks with the platform too. */
  platform?: boolean;
}) {
  return (
    <If
      when={props.access}
      else={<Words tone="muted">{t('web.permissions.notDeployed')}</Words>}
    >
      {(access) => (
        <>
          <Words>{networkText(access())}</Words>
          <If when={access().destinations.length > 0}>
            <View class="flex-row flex-wrap gap-1.5">
              {/* oxlint-disable-next-line react/jsx-key -- NSH has no key for a list that stays as it is. */}
              {access().destinations.map((destination) => (
                <CodeChip text={destination} />
              ))}
            </View>
          </If>
          <Words size="xs" tone="muted">
            {props.platform
              ? t('web.network.coverageWithPlatformChannels')
              : t('web.network.coverage')}
          </Words>
        </>
      )}
    </If>
  );
}

/** The permissions it runs with beyond the usual. */
export function PermissionDetails(props: {
  access: { flags: string[]; hostAccess: boolean } | null;
}) {
  return (
    <If
      when={props.access}
      else={<Words tone="muted">{t('web.permissions.notDeployed')}</Words>}
    >
      {(access) => (
        <If
          when={access().flags.length > 0}
          else={<Words tone="muted">{t('web.permissions.noneDeclared')}</Words>}
        >
          {/* oxlint-disable-next-line react/jsx-key -- NSH has no key for a list that stays as it is. */}
          {access().flags.map((flag) => (
            <Code text={flag} />
          ))}
          <If when={access().hostAccess}>
            <View class="gap-1 rounded-(--radius-md) bg-warning-tint px-3.5 py-3">
              <Words strong>{t('web.permissions.hostAccess')}</Words>
              <Words size="sm">{t('web.permissions.hostAccessBody')}</Words>
            </View>
          </If>
        </If>
      )}
    </If>
  );
}

type Backend = NonNullable<AppManage['backend']>;

export function BackendSection(
  props: SectionProps & { backend: () => Backend },
) {
  const { app, backend } = props;
  const mode = () =>
    backend().mode === 'long-running'
      ? t('web.ops.backend.mode.longRunning')
      : t('web.ops.backend.mode.serverless');
  /** The instance says nothing of an App that cannot run. */
  const there = () =>
    app().compatibility !== null && app().status !== 'archived';
  return (
    <If
      when={there()}
      else={
        <>
          <PartHeading
            icon={IconServerBolt}
            title={t('web.ops.backend.title')}
            meta={
              <Words size="xs" tone="muted">
                {t('web.ops.backend.notDeployed', { mode: mode() })}
              </Words>
            }
          />
          <Declared backend={backend} />
        </>
      }
    >
      <Running {...props} mode={mode} />
    </If>
  );
}

function Declared(props: { backend: () => Backend }) {
  const { backend } = props;
  return (
    <>
      <Words size="xs" tone="muted">
        {backend().mode === 'long-running'
          ? t('web.ops.backend.longRunningNote')
          : t('web.ops.backend.serverlessNote')}
      </Words>
      <PartFact label={t('web.ops.backend.network')}>
        <NetworkDetails access={backend().network} platform />
      </PartFact>
      <PartFact label={t('web.ops.backend.extraPermissions')}>
        <PermissionDetails access={backend().permissions} />
      </PartFact>
    </>
  );
}

function Running(
  props: SectionProps & { backend: () => Backend; mode: () => string },
) {
  const { ctx, app } = props;
  const { id } = untracked(app);
  const read = createRead(ctx, (stop) => ctx.instance.backend(id, stop), {
    every: () => READ_AGAIN_MS,
  });
  const actions = createBackendActions(ctx, read.follow);
  return (
    <>
      <PartHeading
        icon={IconServerBolt}
        title={t('web.ops.backend.title')}
        meta={
          <If when={read.value()}>
            {(now) => (
              <View class="flex-row items-center gap-2.5">
                <View class="flex-row items-center gap-1.5">
                  <BackendStatus backend={now} size="xs" muted />
                  <Words size="xs" tone="muted">{`· ${props.mode()}`}</Words>
                </View>
                <BackendControls backend={now} actions={actions} />
              </View>
            )}
          </If>
        }
      />
      <Declared backend={props.backend} />
      <If when={read.value()}>
        {(now) => (
          <View class="gap-1.5 pt-1">
            <PartFact label={t('web.ops.backend.pidPort')}>
              <Words
                mono
                size="sm"
                tone={now().state === 'running' ? 'default' : 'muted'}
              >
                {now().state === 'running' && now().pid !== null
                  ? `${now().pid} · :${now().port}`
                  : '—'}
              </Words>
            </PartFact>
            <PartFact label={t('web.ops.backend.started')}>
              <When size="sm" at={now().startedAt} />
            </PartFact>
            <PartFact label={t('web.ops.backend.lastStopped')}>
              <When size="sm" at={now().stoppedAt} />
            </PartFact>
            <PartFact label={t('web.ops.backend.lastExit')}>
              <Words mono size="sm" tone="muted">
                {exitText(now())}
              </Words>
            </PartFact>
          </View>
        )}
      </If>
    </>
  );
}

/** Whether a database is on, and its name. */
function DatabaseMeta(props: { on: boolean; name: string | null }) {
  return (
    <View class="min-w-0 flex-row items-center gap-1.5">
      <Dot on={props.on} />
      <Words size="xs" tone="muted">
        {`${props.on ? t('web.common.enabled') : t('web.common.disabled')} ·`}
      </Words>
      <Words size="xs" tone="muted" mono={props.name !== null} cut>
        {props.name ?? t('web.ops.database.notProvisionedStatus')}
      </Words>
    </View>
  );
}

export function DatabaseSection(props: SectionProps) {
  const { app } = props;
  const database = () => app().database;
  const deleting = signal(false);
  return (
    <>
      <PartHeading
        icon={IconDatabase}
        title={t('web.ops.database.title')}
        meta={<DatabaseMeta on={database().on} name={database().name} />}
        action={
          <If when={!database().on && database().name !== null}>
            <IconButton
              size="sm"
              icon={IconTrash}
              label={t('web.ops.database.deleteLabel', {
                name: database().name ?? '',
              })}
              onPress={() => deleting.set(true)}
            />
          </If>
        }
      />
      <Words size="xs" tone="muted">
        {database().on
          ? database().name !== null
            ? t('web.ops.database.dedicated')
            : t('web.ops.database.provisionedOnDeploy')
          : t('web.ops.database.disabledNote')}
      </Words>
      <DeleteDatabase
        {...props}
        open={deleting}
        kind="database"
        onDelete={async () => {
          const { requests, changed } = props.managed;
          // Also after a failure: it may have been deleted elsewhere.
          await requests.removeDatabase(untracked(app).id).finally(changed);
          Toast.success(t('web.ops.toast.databaseDeleted'));
        }}
      />
    </>
  );
}

/** The Data Tables its live version does not use: only to be deleted. */
export function KeptTablesSection(props: SectionProps) {
  const { app } = props;
  const deleting = signal(false);
  const name = () => app().dataTables.name ?? '';
  return (
    <>
      <PartHeading
        icon={IconTable}
        title={t('web.ops.dataTable.title')}
        meta={<DatabaseMeta on={false} name={name()} />}
        action={
          <IconButton
            size="sm"
            icon={IconTrash}
            label={t('web.ops.retained.deleteLabel', { name: name() })}
            onPress={() => deleting.set(true)}
          />
        }
      />
      <Words size="xs" tone="muted">
        {t('web.ops.retained.body')}
      </Words>
      <If when={app().dataTables.schema}>
        {(hash) => (
          <Rich
            size="xs"
            tone="muted"
            mono={['hash']}
            text={t('web.ops.retained.latestSchema', {
              hash: hash().slice(0, 10),
            })}
          />
        )}
      </If>
      <DeleteDatabase
        {...props}
        open={deleting}
        kind="data"
        onDelete={async () => {
          const { requests, changed } = props.managed;
          await requests.removeDataTables(untracked(app).id).finally(changed);
          Toast.success(t('web.ops.toast.dataTableDeleted'));
        }}
      />
    </>
  );
}

/** Asks for the App's name before its database goes. */
function DeleteDatabase(
  props: SectionProps & {
    open: Signal<boolean>;
    kind: 'database' | 'data';
    onDelete: () => Promise<void>;
  },
) {
  const { open, app } = props;
  const data = untracked(() => props.kind) === 'data';
  const typed = signal('');
  const failed = signal<unknown>(null);
  const working = signal(false);
  const close = () => {
    open.set(false);
    typed.set('');
    failed.set(null);
  };
  const ready = () => typed().trim() === app().name.trim();
  const remove = async () => {
    if (untracked(working) || !untracked(ready)) return;
    working.set(true);
    failed.set(null);
    try {
      await props.onDelete();
      close();
    } catch (error) {
      if (!isCancelled(error)) failed.set(error);
    } finally {
      working.set(false);
    }
  };
  const names = () => ({ app: app().name });
  /** The text's three parts: a word, the name to press, and the rest. */
  const words = () =>
    [
      ...t('web.ops.deleteForm.typeToConfirm', names()).matchAll(
        /<(\w+)>(.*?)<\/\1>/gs,
      ),
    ].map((found) => found[2]);
  return (
    <Dialog
      open={open()}
      onOpenChange={(next) => {
        if (!next && !untracked(working)) close();
      }}
      title={
        data
          ? t('web.ops.retained.deleteTitle')
          : t('web.ops.database.deleteTitle')
      }
    >
      <View class="gap-3">
        <Rich
          text={
            data
              ? t('web.ops.deleteForm.dataBody', names())
              : t('web.ops.deleteForm.databaseBody', names())
          }
        />
        <Words tone="muted">
          {data
            ? t('web.ops.deleteForm.dataAgain')
            : t('web.ops.deleteForm.databaseAgain')}
        </Words>
        <View class="gap-1">
          <View class="flex-row flex-wrap items-center gap-1">
            <Words>{words()[0] ?? ''}</Words>
            <BaseButton
              accessibilityLabel={t('web.ops.deleteForm.fillName', names())}
              disabled={working()}
              onPress={() => typed.set(untracked(app).name)}
            >
              <Text class="text-body font-heading text-foreground underline">
                {app().name}
              </Text>
            </BaseButton>
            <Words>{words()[2] ?? ''}</Words>
          </View>
          <TextField
            label={t('web.ops.deleteForm.inputLabel', names())}
            labelHidden
            value={typed()}
            disabled={working()}
            onChange={(value) => typed.set(value)}
          />
        </View>
        <If when={failed()}>
          {(error) => (
            <Words tone="danger" alert>
              {changeErrorText(error())}
            </Words>
          )}
        </If>
        <View class="flex-row justify-end gap-3">
          <Button
            label={t('web.common.cancel')}
            disabled={working()}
            onPress={close}
          />
          <Button
            kind="danger"
            label={
              data
                ? t('web.ops.deleteForm.deleteData')
                : t('web.ops.database.delete')
            }
            loading={working()}
            disabled={!ready()}
            onPress={() => void remove()}
          />
        </View>
      </View>
    </Dialog>
  );
}

export function StorageSection() {
  return (
    <>
      <PartHeading
        icon={IconFolder}
        title={t('web.ops.storage.title')}
        meta={
          <Words size="xs" tone="muted">
            {t('web.ops.storage.enabled')}
          </Words>
        }
      />
      <Words size="xs" tone="muted">
        {t('web.ops.storage.body')}
      </Words>
    </>
  );
}
