/**
 * The Me section, as the Mobile app's settings and the Web's account menu
 * show it: who is signed in and where, the user's language, how messages
 * reach a working Agent, their theme, this device's notifications, the
 * instance's settings, this app, and signing out (through the host,
 * `hatch.host.session.signOut` 1.4). It is the web's Settings: a page of
 * those this UI does not have yet opens on the web.
 */
import { View, cleanup, effect, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Avatar,
  Dialog,
  IconBell,
  IconBolt,
  IconCloud,
  IconHammer,
  IconInfoCircle,
  IconMessage,
  IconPalette,
  IconRepeat,
  IconRobot,
  IconServer,
  IconShield,
  IconSparkles,
  IconUser,
  IconUsers,
  If,
  List,
  ListItem,
  NavStack,
  Page,
  RadioGroup,
  Row,
  Section,
  Stack,
  Text,
  Toast,
  createNavStack,
  signal,
} from '@hatch/ui';
import { deskPhone } from '@hatch/ui/surfaces';
import type { SettingsPage } from '../core/links';
import { Wordmark } from './Wordmark';
import { oneAtATime } from '../core/promises';
import type { MessageMode } from '../core/account';
import type { HostConsents } from '../host/api';
import { browser } from '../host/browser';
import type { AccountState } from './account-state';
import type { Ctx } from './context';
import { DeskModeContext } from './desk-mode';
import { titleSearch } from './Search';
import { errorText, isCancelled } from './context';
import type { LanguageState } from './language-state';
import { MenuBarSettings } from './MenuBarSettings';
import {
  ServerVersionItem,
  SignOutButton,
  ThisApp,
  languagePicker,
} from './me-parts';
import { RetryNote } from './RetryNote';
import { Permissions } from './Permissions';
import type { SettingsScreens } from './screens';
import { SettingsPanes } from './SettingsPanes';
import { createThemeState } from './theme-state';
import type { ThemeState } from './theme-state';

type Route =
  | { name: 'me' }
  | { name: 'menuBar' }
  | { name: 'permissions' }
  | { name: 'settings'; page: SettingsPage };

export function Me(props: {
  ctx: Ctx;
  account: AccountState;
  language: LanguageState;
  screens: SettingsScreens;
  /** The page a link asked for, until Me shows it; `null`: Me's own. */
  opening: () => { page: SettingsPage | null } | null;
  onOpening: () => void;
  /** Shows what a path of the instance names, in another section too. */
  openLink: (path: string) => void;
}) {
  const nav = createNavStack<Route>([{ name: 'me' }]);
  const theme = createThemeState(props.ctx);
  const { account } = props;
  const windows = DeskModeContext();
  effect(() => {
    if (windows() && nav.routes().length === 1)
      untracked(() => nav.push({ name: 'settings', page: 'account' }));
  });
  effect(() => {
    const request = props.opening();
    if (!request) return;
    untracked(() => {
      nav.popToRoot();
      // A desk has no overview: its pages are beside each other.
      const page = request.page ?? (windows() ? 'account' : null);
      if (page) nav.push({ name: 'settings', page });
      props.onOpening();
    });
  });
  const {
    AboutHatch,
    Account,
    AgentRunner,
    AiProviders,
    Appearance,
    Backends,
    Builder,
    DeliverySettings,
    Tailscale,
    Users,
  } = props.screens;
  const settings = (page: SettingsPage) => {
    // Here, not in the page: its file may still be on its way, and a browser's
    // address changes with the step that leads to it.
    props.ctx.showsAt(() => `/settings/${page}`);
    switch (page) {
      case 'about':
        return <AboutHatch ctx={props.ctx} />;
      case 'account':
        return <Account ctx={props.ctx} account={account} />;
      case 'agent-runner':
        return (
          <AgentRunner
            ctx={props.ctx}
            openChat={(id) =>
              props.openLink(`/agent/${encodeURIComponent(id)}`)
            }
          />
        );
      case 'appearance':
        return (
          <Appearance ctx={props.ctx} theme={theme} language={props.language} />
        );
      case 'backends':
        return <Backends ctx={props.ctx} />;
      case 'builder':
        return <Builder ctx={props.ctx} />;
      case 'notifications':
        return <DeliverySettings ctx={props.ctx} />;
      case 'providers':
        return <AiProviders ctx={props.ctx} />;
      case 'tailscale':
        return <Tailscale ctx={props.ctx} />;
      case 'users':
        return <Users ctx={props.ctx} />;
    }
  };
  const stack = (
    <NavStack stack={nav}>
      {(route) => {
        switch (route.name) {
          case 'menuBar':
            return <MenuBarSettings ctx={props.ctx} />;
          case 'permissions':
            // Only opened where the host has them.
            return (
              <Permissions
                ctx={props.ctx}
                consents={props.ctx.host.consents as HostConsents}
              />
            );
          case 'settings':
            return settings(route.page);
          default:
            return (
              <Overview
                ctx={props.ctx}
                language={props.language}
                theme={theme}
                account={account}
                open={(name) => nav.push({ name })}
                openSettings={(page) => nav.push({ name: 'settings', page })}
              />
            );
        }
      }}
    </NavStack>
  );
  // Only a browser has windows wide enough, and a native stack keeps its place.
  return browser ? (
    <SettingsPanes
      ctx={props.ctx}
      account={account}
      page={() => {
        const top = nav.routes().at(-1);
        return top?.name === 'settings' ? top.page : null;
      }}
      show={(page) =>
        nav.setRoutes([{ name: 'me' }, { name: 'settings', page }])
      }
    >
      {stack}
    </SettingsPanes>
  ) : (
    stack
  );
}

function Overview(props: {
  ctx: Ctx;
  language: LanguageState;
  theme: ThemeState;
  account: AccountState;
  open: (name: 'menuBar' | 'permissions') => void;
  openSettings: (page: SettingsPage) => void;
}) {
  const { ctx, language, account } = props;
  const { host, instance } = ctx;
  const controller = new AbortController();
  cleanup(() => controller.abort());

  const mode = signal<MessageMode | null>(null);
  const modeFailed = signal<unknown>(null);
  const picking = signal<'mode' | null>(null);
  const saving = signal(false);

  const settle = <T,>(
    promise: Promise<T>,
    done: (value: T) => void,
    failed?: (error: unknown) => void,
  ) =>
    promise.then(done, (error) => {
      if (!isCancelled(error)) failed?.(error);
    });

  /** Counts the user's own picks: a read is older than any since it began. */
  const modePicks = signal(0);
  const readMode = oneAtATime(() => {
    const before = untracked(modePicks);
    modeFailed.set(null);
    return settle(
      instance.messageMode(controller.signal),
      (next) => {
        if (untracked(modePicks) === before) mode.set(next);
      },
      (error) => {
        if (untracked(modePicks) === before) modeFailed.set(error);
      },
    );
  });
  /** What Settings on the web changes too. */
  const readAll = () => {
    account.read();
    void readMode();
  };
  readAll();
  cleanup(ctx.onPageLeft(readAll));

  const origin = instance.origin;
  const address = origin.replace(/^https?:\/\//, '');

  const languages = languagePicker(language);

  const pickMode = async (next: MessageMode) => {
    if (saving()) return;
    if (next === mode()) {
      picking.set(null);
      return;
    }
    saving.set(true);
    try {
      const saved = await instance.setMessageMode(next, controller.signal);
      modePicks.set(modePicks() + 1);
      mode.set(saved);
      picking.set(null);
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(t('me.messageModeFailed'), errorText(error));
    } finally {
      saving.set(false);
    }
  };

  // The host shows its instance picker: it may stop this engine.
  const chooseInstance = host.chooseInstance;
  const choosing = signal(false);
  const switchInstance = async (choose: () => Promise<boolean>) => {
    // One request at a time: a second tap waits for the host's answer.
    if (choosing()) return;
    choosing.set(true);
    try {
      if (!(await choose())) Toast.error(t('instances.chooseFailed'));
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(t('instances.chooseFailed'), errorText(error));
    } finally {
      choosing.set(false);
    }
  };

  const modeLabel = (value: MessageMode) =>
    value === 'queue' ? t('me.messageModeQueue') : t('me.messageModeSteer');
  const { signOut } = host;

  const findButton = titleSearch();
  return (
    <Page
      title={t('me.title')}
      description={deskPhone ? address : undefined}
      width="narrow"
      actions={findButton()}
    >
      <Stack gap="xl" align="stretch">
        <View class={deskPhone ? 'pt-4' : ''}>
          <Row gap="md" align="center">
            <Avatar
              name={account.user().name || account.user().email || '?'}
              src={account.picture() ?? undefined}
              colorKey={account.user().id}
              size="xl"
              decorative
            />
            <Stack gap="xs" grow>
              <Text size="lg" weight="strong">
                {account.user().name || t('me.unnamed')}
              </Text>
              <If when={account.user().email}>
                {(email) => (
                  <Text size="sm" tone="muted" selectable>
                    {email()}
                  </Text>
                )}
              </If>
            </Stack>
          </Row>
        </View>

        <Section title={t('me.instance')}>
          <List>
            <ListItem
              icon={IconServer}
              title={t('me.address')}
              value={address}
            />
            <ServerVersionItem instance={instance} />
            {chooseInstance ? (
              <ListItem
                icon={IconRepeat}
                title={t('me.switchInstance')}
                description={t('me.switchInstanceDescription')}
                disabled={choosing()}
                onPress={() => void switchInstance(chooseInstance)}
              />
            ) : null}
          </List>
        </Section>

        <Section title={t('me.preferences')}>
          <List>
            <ListItem
              icon={IconUser}
              title={t('me.account')}
              description={t('me.accountDescription')}
              onPress={() => props.openSettings('account')}
            />
            {languages.item()}
            <ListItem
              icon={IconMessage}
              title={t('me.messageMode')}
              value={mode() ? modeLabel(mode() as MessageMode) : ''}
              disabled={mode() === null}
              onPress={() => picking.set('mode')}
            />
            <ListItem
              icon={IconPalette}
              title={t('appearance.title')}
              value={props.theme.value()?.theme?.name ?? ''}
              onPress={() => props.openSettings('appearance')}
            />
            <ListItem
              icon={IconBell}
              title={t('me.notifications')}
              onPress={() => props.openSettings('notifications')}
            />
            {host.consents ? (
              <ListItem
                icon={IconShield}
                title={t('me.permissions.title')}
                onPress={() => props.open('permissions')}
              />
            ) : null}
          </List>
          {languages.note()}
          <If when={modeFailed()}>
            {(error) => (
              <RetryNote
                title={t('me.messageModeReadFailed')}
                description={errorText(error())}
                onRetry={() => void readMode()}
              />
            )}
          </If>
          <If when={!props.theme.asked() && props.theme.failed()}>
            {(error) => (
              <RetryNote
                title={t('appearance.readFailed')}
                description={errorText(error())}
                onRetry={() => void props.theme.refresh()}
              />
            )}
          </If>
        </Section>

        <Section title={t('me.space')}>
          <List>
            <ListItem
              icon={IconSparkles}
              title={t('providers.title')}
              onPress={() => props.openSettings('providers')}
            />
            <ListItem
              icon={IconUsers}
              title={t('users.title')}
              onPress={() => props.openSettings('users')}
            />
            <ListItem
              icon={IconCloud}
              title={t('tailscale.title')}
              onPress={() => props.openSettings('tailscale')}
            />
          </List>
        </Section>

        <Section title={t('me.status')}>
          <List>
            <ListItem
              icon={IconBolt}
              title={t('backends.title')}
              onPress={() => props.openSettings('backends')}
            />
            <ListItem
              icon={IconHammer}
              title={t('builder.title')}
              onPress={() => props.openSettings('builder')}
            />
            <ListItem
              icon={IconRobot}
              title={t('runner.title')}
              onPress={() => props.openSettings('agent-runner')}
            />
            <ListItem
              icon={IconInfoCircle}
              title={t('about.title')}
              onPress={() => props.openSettings('about')}
            />
          </List>
        </Section>

        <ThisApp host={host} onMenuBar={() => props.open('menuBar')} />

        {signOut ? (
          <SignOutButton
            signOut={signOut}
            description={
              // What Apps keep in a browser stays there.
              browser
                ? t('me.signOutPageDescription', { address })
                : t('me.signOutDescription', { address })
            }
          />
        ) : (
          <Text size="sm" tone="muted">
            {t('me.signOutInHost')}
          </Text>
        )}
        {deskPhone ? (
          <View class="gap-2 px-1 pt-4">
            <Wordmark />
            <Text size="sm" tone="muted">
              {t('me.tagline')}
            </Text>
          </View>
        ) : null}
      </Stack>

      {languages.dialog()}
      <Dialog
        open={picking() === 'mode'}
        onOpenChange={(open) => {
          if (!open) picking.set(null);
        }}
        title={t('me.messageMode')}
        description={t('me.messageModeDescription')}
      >
        <RadioGroup
          label={t('me.messageMode')}
          options={(['steer', 'queue'] as const).map((value) => ({
            value,
            label: modeLabel(value),
            description:
              value === 'queue'
                ? t('me.messageModeQueueDescription')
                : t('me.messageModeSteerDescription'),
            disabled: saving(),
          }))}
          value={mode()}
          onChange={(value) => void pickMode(value as MessageMode)}
        />
      </Dialog>
    </Page>
  );
}
