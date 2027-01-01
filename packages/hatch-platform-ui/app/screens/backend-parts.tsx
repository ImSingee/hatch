/**
 * An App's backend: its state in words, and starting, stopping and
 * restarting it. The page of all backends shows it, as the web's does.
 */
import { signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Button,
  Dialog,
  IconPlayerPlay,
  IconPlayerStop,
  IconRefresh,
  IconSettings,
  If,
  List,
  ListItem,
  Row,
  Stack,
  Text,
  Toast,
  memo,
} from '@hatch/ui';
import type { BadgeProps, MenuEntry } from '@hatch/ui';
import type { AppBackend } from '../core/status';
import type { Ctx } from './context';
import { agoText, errorText, exactTime, isCancelled } from './context';

export function backendBadge(backend: AppBackend): BadgeProps {
  switch (backend.state) {
    case 'running':
      return { label: t('backends.running'), tone: 'success', dot: true };
    case 'starting':
      return { label: t('backends.starting'), tone: 'info', dot: true };
    case 'stopped':
      // It ended by itself, and the platform is about to start it again.
      return backend.keepAlive
        ? { label: t('backends.restarting'), tone: 'warning', dot: true }
        : { label: t('backends.stopped'), tone: 'neutral', dot: true };
  }
}

const modeText = (backend: AppBackend) =>
  backend.mode === 'long-running'
    ? t('backends.longRunning')
    : t('backends.serverless');

const exitText = (backend: AppBackend): string | null =>
  backend.lastExitSignal ??
  (backend.lastExitCode === null
    ? null
    : t('backends.exitCode', { code: backend.lastExitCode }));

/** What matters of it now, in a line. */
export function backendLine(backend: AppBackend): string {
  if (backend.lastError) return backend.lastError;
  const since =
    backend.state === 'running' && backend.startedAt
      ? t('backends.startedAgo', { when: agoText(backend.startedAt) })
      : backend.state === 'stopped' && backend.stoppedAt
        ? t('backends.stoppedAgo', { when: agoText(backend.stoppedAt) })
        : null;
  return [
    modeText(backend),
    since,
    backend.draining > 0
      ? t('backends.draining', { count: backend.draining })
      : null,
  ]
    .filter((part) => part !== null)
    .join(' · ');
}

type Act = 'start' | 'stop' | 'forceStop' | 'restart';

/** What can be asked of a backend now. Stopping one that is starting, or
 * about to be started again, ends that. */
export function possible(backend: AppBackend): Record<Act, boolean> {
  const stoppable = backend.state !== 'stopped' || backend.keepAlive;
  return {
    start: backend.supported && backend.state === 'stopped',
    stop: stoppable,
    // Nothing is left to stop but instances that finish their requests.
    forceStop: !stoppable && backend.draining > 0,
    restart: backend.supported,
  };
}

export type BackendActions = {
  /** What an App's backend is being asked now. */
  busy: (appId: string) => Act | null;
  run: (backend: AppBackend, act: Act) => void;
};

/** `done`: reads the backends again, also after a failure, which often
 * means that it had changed. */
export function createBackendActions(
  ctx: Ctx,
  done: () => Promise<void>,
): BackendActions {
  const asking = signal<Readonly<Record<string, Act>>>({});
  const busy = (appId: string) => asking()[appId] ?? null;
  const { instance } = ctx;
  const said: Record<Act, () => string> = {
    start: () => t('backends.started'),
    stop: () => t('backends.stoppedNow'),
    forceStop: () => t('backends.stoppedNow'),
    restart: () => t('backends.restarted'),
  };
  const ask = (id: string, act: Act) => {
    switch (act) {
      case 'start':
        return instance.startBackend(id);
      case 'restart':
        return instance.restartBackend(id);
      default:
        return instance.stopBackend(id, act === 'forceStop');
    }
  };
  return {
    busy,
    run(backend, act) {
      const { id } = backend;
      if (untracked(() => busy(id))) return;
      asking.set({ ...untracked(asking), [id]: act });
      ask(id, act)
        .then(
          () => Toast.success(said[act](), backend.name),
          (error: unknown) => {
            if (!isCancelled(error))
              Toast.error(
                t('backends.changeFailed', { name: backend.name }),
                errorText(error),
              );
          },
        )
        .then(done)
        .finally(() => {
          const { [id]: _done, ...others } = untracked(asking);
          asking.set(others);
        });
    },
  };
}

/** The same actions as a row's context menu. */
export function backendMenu(
  backend: AppBackend,
  actions: BackendActions,
  manage: () => void,
): MenuEntry[] {
  const can = possible(backend);
  const disabled = actions.busy(backend.id) !== null;
  return [
    {
      label: t('backends.start'),
      icon: IconPlayerPlay,
      disabled: disabled || !can.start,
      onSelect: () => actions.run(backend, 'start'),
    },
    {
      label: can.forceStop ? t('backends.forceStop') : t('backends.stop'),
      icon: IconPlayerStop,
      disabled: disabled || !(can.stop || can.forceStop),
      onSelect: () =>
        actions.run(backend, can.forceStop ? 'forceStop' : 'stop'),
    },
    {
      label: t('backends.restart'),
      icon: IconRefresh,
      disabled: disabled || !can.restart,
      onSelect: () => actions.run(backend, 'restart'),
    },
    'separator',
    { label: t('backends.manage'), icon: IconSettings, onSelect: manage },
  ];
}

/** Everything known of a backend, and what can be done with it. */
export function BackendDialog(props: {
  /** `null`: closed. */
  backend: () => AppBackend | null;
  actions: BackendActions;
  onManage: (backend: AppBackend) => void;
  onClose: () => void;
}) {
  const { actions } = props;
  /** The last one it showed, which it still shows as it closes. */
  const shown = memo<AppBackend | null>(
    (last) => props.backend() ?? last ?? null,
  );
  return (
    <Dialog
      open={props.backend() !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      title={shown()?.name ?? ''}
      description={shown()?.slug}
    >
      <If when={shown()}>
        {(backend) => (
          <Stack gap="lg" align="stretch">
            <BackendButtons backend={backend} actions={actions} />
            <If when={!backend().supported}>
              <Text size="sm" tone="muted">
                {t('backends.unsupported')}
              </Text>
            </If>
            <BackendFacts backend={backend} />
            <Row>
              <Button
                label={t('backends.manage')}
                icon={IconSettings}
                onPress={() => props.onManage(backend())}
              />
            </Row>
          </Stack>
        )}
      </If>
    </Dialog>
  );
}

export function BackendButtons(props: {
  backend: () => AppBackend;
  actions: BackendActions;
}) {
  const { backend, actions } = props;
  const can = () => possible(backend());
  const busy = () => actions.busy(backend().id);
  const doing = (act: Act) => busy() === act;
  const run = (act: Act) => () => actions.run(backend(), act);
  return (
    <Row gap="sm" wrap>
      <Button
        label={t('backends.start')}
        icon={IconPlayerPlay}
        loading={doing('start')}
        disabled={busy() !== null || !can().start}
        onPress={run('start')}
      />
      <If
        when={can().forceStop}
        else={
          <Button
            label={t('backends.stop')}
            icon={IconPlayerStop}
            loading={doing('stop')}
            disabled={busy() !== null || !can().stop}
            onPress={run('stop')}
          />
        }
      >
        <Button
          label={t('backends.forceStop')}
          icon={IconPlayerStop}
          kind="danger-tint"
          loading={doing('forceStop')}
          disabled={busy() !== null}
          onPress={run('forceStop')}
        />
      </If>
      <Button
        label={t('backends.restart')}
        icon={IconRefresh}
        loading={doing('restart')}
        disabled={busy() !== null || !can().restart}
        onPress={run('restart')}
      />
    </Row>
  );
}

export function BackendFacts(props: { backend: () => AppBackend }) {
  const { backend } = props;
  const time = (iso: string | null) => (iso ? exactTime(iso) : '—');
  return (
    <Stack gap="md" align="stretch">
      <List>
        <ListItem
          title={t('backends.status')}
          badge={backendBadge(backend())}
        />
        <ListItem title={t('backends.mode')} value={modeText(backend())} />
        <ListItem
          title={t('backends.process')}
          value={
            backend().state === 'running' && backend().pid !== null
              ? `${backend().pid} · :${backend().port ?? '—'}`
              : '—'
          }
        />
        <ListItem
          title={t('backends.startedAt')}
          value={time(backend().startedAt)}
        />
        <ListItem
          title={t('backends.stoppedAt')}
          value={time(backend().stoppedAt)}
        />
        <ListItem
          title={t('backends.lastExit')}
          value={exitText(backend()) ?? '—'}
        />
      </List>
      <If when={backend().restarts > 0}>
        <Text size="sm" tone="muted">
          {backend().restarts === 1
            ? t('backends.restarts.one')
            : t('backends.restarts.other', { count: backend().restarts })}
        </Text>
      </If>
      <If when={backend().draining > 0}>
        <Text size="sm" tone="muted">
          {backend().draining === 1
            ? t('backends.drainingNote.one')
            : t('backends.drainingNote.other', { count: backend().draining })}
        </Text>
      </If>
      <If when={possible(backend()).forceStop}>
        <Text size="sm" tone="muted">
          {t('backends.drainingEnd')}
        </Text>
      </If>
      <If when={backend().lastError}>
        {(error) => (
          <Stack gap="xs">
            <Text size="sm" weight="strong">
              {t('backends.lastError')}
            </Text>
            <Text size="sm" tone="danger" mono selectable>
              {error()}
            </Text>
          </Stack>
        )}
      </If>
    </Stack>
  );
}
