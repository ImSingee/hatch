import { effect, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import { IconPlus, If, List, ListItem, Section, Toast } from '@hatch/ui';
import type { AppManage } from '../core/app-manage';
import { newestAnswers } from '../core/promises';
import type { HostActions } from '../host/api';
import type { HostAppAction } from '../host/contract';
import { errorText, isCancelled } from './context';
import { RetryNote } from './RetryNote';

/** What the App offers to run from the home screen, where the launcher takes
 * it. Read again with every answer about the App. */
export function AppHomeActions(props: {
  host: HostActions;
  app: () => AppManage;
}) {
  const actions = signal<readonly HostAppAction[]>([]);
  const failed = signal<unknown>(null);
  const newest = newestAnswers(() => props.host.list(untracked(props.app).id));
  /** Reads them again; a failed read keeps what showed. */
  const read = () =>
    newest().then(
      (offered) => {
        // Null: a later read answered before this one.
        if (!offered) return;
        actions.set(offered);
        failed.set(null);
      },
      (error) => {
        if (!isCancelled(error)) failed.set(error);
      },
    );
  effect(() => {
    props.app();
    untracked(() => void read());
  });

  const pin = async (action: HostAppAction) => {
    const app = untracked(props.app);
    try {
      // Once the launcher asks, it says the rest itself.
      if (await props.host.pin({ appId: app.id, name: action.name })) return;
      // The launcher did not take it, or there is no such action to take.
      await read();
      const unread = untracked(failed);
      if (unread) throw unread;
      if (untracked(actions).some((offered) => offered.name === action.name))
        Toast.error(t('appDetails.addActionRefused'));
      else
        Toast.error(
          t('appDetails.actionGone', { app: app.name, action: action.title }),
        );
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(t('appDetails.addActionFailed'), errorText(error));
    }
  };

  return (
    <If when={actions().length > 0 || failed() !== null}>
      <Section
        title={t('appDetails.actions')}
        description={t('appDetails.actionsDescription')}
      >
        <If when={failed()}>
          {(error) => (
            <RetryNote
              title={t('appDetails.actionsFailed')}
              description={errorText(error())}
              onRetry={() => void read()}
            />
          )}
        </If>
        <List
          items={actions()}
          getKey={(action) => action.name}
          renderItem={(action) => (
            <ListItem
              icon={IconPlus}
              title={action().title}
              description={t('appDetails.addAction')}
              onPress={() => void pin(action())}
            />
          )}
        />
      </Section>
    </If>
  );
}
