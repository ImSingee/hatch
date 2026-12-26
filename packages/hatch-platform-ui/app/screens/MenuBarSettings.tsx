/**
 * The Apps' items in this Mac's menu bar (through the host,
 * `hatch.host.menuBar.*` 1.18): which show here, and whether Hatch opens at
 * login, since they show only while it runs. Which Apps may have one is set
 * on the web, for every computer.
 */
import { cleanup, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  EmptyState,
  IconLogin,
  IconMenu2,
  If,
  List,
  ListItem,
  Page,
  Section,
  Skeleton,
  Stack,
  Switch,
  Text,
  Toast,
  signal,
} from '@hatch/ui';
import { oneAtATime } from '../core/promises';
import type { HostMenuBar } from '../host/api';
import type { MenuBarApp, MenuBarState } from '../host/contract';
import type { Ctx } from './context';
import { errorText } from './context';
import { RetryNote } from './notification-parts';

export function MenuBarSettings(props: { ctx: Ctx }) {
  const menuBar = props.ctx.host.menuBar;
  return (
    <Page title={t('menuBar.title')} width="narrow">
      {menuBar ? <Settings menuBar={menuBar} /> : null}
    </Page>
  );
}

/** What the host answers now, read again when it says that it changed. */
function following(menuBar: HostMenuBar) {
  const state = signal<MenuBarState | null>(null);
  const failed = signal<unknown>(null);
  /** Counts the states shown: a read may be older than one shown since it
   * began, and is made again. */
  let shown = 0;
  const show = (next: MenuBarState) => {
    shown++;
    state.set(next);
    failed.set(null);
  };
  const read = oneAtATime(async () => {
    for (;;) {
      const before = shown;
      try {
        const next = await menuBar.get();
        if (shown === before) return show(next);
      } catch (error) {
        if (shown === before) return failed.set(error);
      }
    }
  });
  /** Asks the host for a change. Its answer is no newer than the moment it
   * was asked: with a state shown since then, or an error, the switches show
   * what a new read says. */
  const change = async (
    ask: () => ReturnType<HostMenuBar['setOpenAtLogin']>,
  ) => {
    const before = shown;
    let answer: Awaited<ReturnType<HostMenuBar['setOpenAtLogin']>> | null =
      null;
    try {
      answer = await ask();
      return answer;
    } finally {
      if (answer && !('error' in answer) && shown === before) show(answer);
      else void read();
    }
  };
  void read();
  cleanup(menuBar.onChanged(() => void read()));
  return { state, failed, change, read };
}

/** Why an App's switch does not do what it says, if it does not. */
function note(item: MenuBarApp): string | undefined {
  if (item.elsewhere) return t('menuBar.elsewhere');
  return item.fits ? undefined : t('menuBar.full');
}

function NoApps() {
  return (
    <EmptyState
      icon={IconMenu2}
      title={t('menuBar.emptyTitle')}
      description={t('menuBar.emptyDescription')}
    />
  );
}

/** The host goes on trying, and says when it has them. */
function NotLoaded() {
  return (
    <EmptyState
      icon={IconMenu2}
      title={t('menuBar.notLoadedTitle')}
      description={t('menuBar.notLoadedDescription')}
    />
  );
}

function Settings(props: { menuBar: HostMenuBar }) {
  const { menuBar } = props;
  const { state, failed, change, read } = following(menuBar);
  const saving = signal(false);

  const save = async (
    ask: () => ReturnType<HostMenuBar['setOpenAtLogin']>,
    title: string,
  ) => {
    if (untracked(saving)) return;
    saving.set(true);
    try {
      const answer = await change(ask);
      if ('error' in answer)
        Toast.error(title, answer.error.message || undefined);
    } catch (error) {
      Toast.error(title, errorText(error));
    } finally {
      saving.set(false);
    }
  };

  const openAtLogin = () => state()?.openAtLogin ?? null;

  return (
    <Stack gap="xl" align="stretch">
      <If when={failed()}>
        {(error) => (
          <RetryNote
            title={t('menuBar.readFailed')}
            description={errorText(error())}
            onRetry={() => void read()}
          />
        )}
      </If>
      <If when={state()} else={failed() ? null : <Skeleton />}>
        {(current) => (
          <If when={current().items} else={<NotLoaded />}>
            {(items) => (
              <If when={items().length > 0} else={<NoApps />}>
                <Section
                  title={t('menuBar.apps')}
                  description={t('menuBar.appsDescription')}
                >
                  <List
                    items={items()}
                    getKey={(item) => item.appId}
                    renderItem={(item) => (
                      <ListItem
                        title={item().name}
                        description={note(item())}
                        control={
                          <Switch
                            label={t('menuBar.label', { name: item().name })}
                            labelHidden
                            checked={item().shown}
                            disabled={saving() || item().elsewhere}
                            onChange={(checked) =>
                              void save(
                                () => menuBar.set(item().appId, checked),
                                t('menuBar.changeFailed'),
                              )
                            }
                          />
                        }
                      />
                    )}
                  />
                </Section>
              </If>
            )}
          </If>
        )}
      </If>
      <If when={openAtLogin()}>
        {(login) => (
          <Stack gap="sm" align="stretch">
            <List>
              <ListItem
                icon={IconLogin}
                title={t('menuBar.login')}
                description={t('menuBar.loginDescription')}
                control={
                  <Switch
                    label={t('menuBar.login')}
                    labelHidden
                    checked={login() !== 'off'}
                    disabled={saving()}
                    onChange={(checked) =>
                      void save(
                        () => menuBar.setOpenAtLogin(checked),
                        t('menuBar.loginFailed'),
                      )
                    }
                  />
                }
              />
            </List>
            <If when={login() === 'needsApproval'}>
              <Text size="sm" tone="muted">
                {t('menuBar.needsApproval')}
              </Text>
            </If>
          </Stack>
        )}
      </If>
    </Stack>
  );
}
