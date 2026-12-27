/**
 * The Me section, as the Mobile app's settings and the Web's account menu
 * show it: who is signed in and where, the user's language, how messages
 * reach a working Agent, their theme, this device's notifications, the
 * instance's settings, this app, and signing out (through the host,
 * `hatch.host.session.signOut` 1.4). It is the web's Settings: a page of
 * those this UI does not have yet opens on the web.
 */
import { cleanup, effect, untracked } from 'nsh';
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
  IconSend,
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
  Skeleton,
  Stack,
  Text,
  Toast,
  createNavStack,
  signal,
} from '@hatch/ui';
import type { SettingsPage } from '../core/links';
import { oneAtATime } from '../core/promises';
import type {
  AccountUser,
  MessageMode,
  ThemeChoice,
  ThemeSettings,
} from '../core/account';
import type { HostConsents } from '../host/api';
import { browser } from '../host/browser';
import type { Ctx } from './context';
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
import { NotificationSettings } from './NotificationSettings';
import { RetryNote } from './RetryNote';
import { Permissions } from './Permissions';
import type { SettingsScreens } from './screens';
import { SwatchList, accentOption, themeOption } from './theme-parts';

type Route =
  | { name: 'me' }
  | { name: 'notifications' }
  | { name: 'menuBar' }
  | { name: 'appearance' }
  | { name: 'permissions' }
  | { name: 'settings'; page: SettingsPage };

/** The user's theme, shared by the overview and the appearance page. Its
 * reads and saves belong to the section, not to a page: one the user left
 * still lands, so the overview and the host follow a save made just
 * before going back. A read that began before a save answers with the
 * theme as it was, so it is dropped. */
type ThemeStore = {
  value: () => ThemeSettings | null;
  failed: () => unknown;
  saving: () => boolean;
  /** Reads the theme, unless a read is under way. */
  read: () => void;
  /** Reads it once more after a read under way: it may have changed since. */
  readAgain: () => void;
  /** Saves a change and has the host draw it; throws when the instance
   * refused it. */
  save: (change: { theme: string } | { accent: string }) => Promise<void>;
  dispose: () => void;
};

function createThemeStore(ctx: Ctx): ThemeStore {
  const controller = new AbortController();
  const value = signal<ThemeSettings | null>(null);
  const failed = signal<unknown>(null);
  const saving = signal(false);
  let saves = 0;
  let reading = false;
  const load = oneAtATime(() => {
    reading = true;
    const since = saves;
    failed.set(null);
    return ctx.instance
      .themeSettings(controller.signal)
      .then(
        (settings) => {
          if (since === saves) value.set(settings);
        },
        (error) => {
          if (since === saves && !isCancelled(error)) failed.set(error);
        },
      )
      .finally(() => {
        reading = false;
      });
  });
  return {
    value,
    failed,
    saving,
    read() {
      if (!reading) void load();
    },
    readAgain: () => void load(),
    async save(change) {
      if (untracked(saving)) return;
      saving.set(true);
      try {
        const settings = await ctx.instance.setTheme(change, controller.signal);
        saves++;
        failed.set(null);
        value.set(settings);
        // The host reads the theme again and draws it, here and in Apps.
        ctx.host.themeChanged?.();
      } finally {
        saving.set(false);
      }
    },
    dispose() {
      controller.abort();
    },
  };
}

export function Me(props: {
  ctx: Ctx;
  language: LanguageState;
  screens: SettingsScreens;
  /** The page a link asked for, until Me shows it; `null`: Me's own. */
  opening: () => { page: SettingsPage | null } | null;
  onOpening: () => void;
  /** Shows what a path of the instance names, in another section too. */
  openLink: (path: string) => void;
}) {
  const nav = createNavStack<Route>([{ name: 'me' }]);
  const theme = createThemeStore(props.ctx);
  cleanup(() => theme.dispose());
  effect(() => {
    const request = props.opening();
    if (!request) return;
    untracked(() => {
      nav.popToRoot();
      if (request.page) nav.push({ name: 'settings', page: request.page });
      props.onOpening();
    });
  });
  const { AboutHatch, AgentRunner, Backends, Builder } = props.screens;
  const settings = (page: SettingsPage) => {
    // Here, not in the page: its file may still be on its way, and a browser's
    // address changes with the step that leads to it.
    props.ctx.showsAt(() => `/settings/${page}`);
    switch (page) {
      case 'about':
        return <AboutHatch ctx={props.ctx} />;
      case 'agent-runner':
        return (
          <AgentRunner
            ctx={props.ctx}
            openChat={(id) =>
              props.openLink(`/agent/${encodeURIComponent(id)}`)
            }
          />
        );
      case 'backends':
        return <Backends ctx={props.ctx} />;
      case 'builder':
        return <Builder ctx={props.ctx} />;
    }
  };
  return (
    <NavStack stack={nav}>
      {(route) => {
        switch (route.name) {
          case 'notifications':
            return <NotificationSettings ctx={props.ctx} />;
          case 'menuBar':
            return <MenuBarSettings ctx={props.ctx} />;
          case 'appearance':
            return <Appearance ctx={props.ctx} theme={theme} />;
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
                open={(name) => nav.push({ name })}
                openSettings={(page) => nav.push({ name: 'settings', page })}
              />
            );
        }
      }}
    </NavStack>
  );
}

function Overview(props: {
  ctx: Ctx;
  language: LanguageState;
  theme: ThemeStore;
  open: (
    name: 'notifications' | 'menuBar' | 'appearance' | 'permissions',
  ) => void;
  openSettings: (page: SettingsPage) => void;
}) {
  const { ctx, language } = props;
  const { host, instance } = ctx;
  const controller = new AbortController();
  cleanup(() => controller.abort());

  // What the host said at sign-in, until the instance answers.
  const account = signal<AccountUser>({ ...ctx.user });
  const avatar = signal<string | null>(null);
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

  // Each read one at a time, so the later answer is the one that stays.
  const readAccount = oneAtATime(() =>
    settle(instance.account(controller.signal), account.set),
  );
  const readAvatar = oneAtATime(() =>
    settle(instance.userAvatar(ctx.user.id, controller.signal), avatar.set),
  );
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
  const readTheme = () => props.theme.read();
  /** What Settings on the web changes too. */
  const readAll = () => {
    void readAccount();
    void readAvatar();
    void readMode();
    props.theme.readAgain();
  };
  readAll();
  cleanup(ctx.onPageLeft(readAll));

  const origin = instance.origin;
  const address = origin.replace(/^https?:\/\//, '');
  /** On a row that leaves the installed app; in a browser it is one more page
   * of the site. */
  const onWeb = () => (browser ? undefined : t('me.onWeb'));
  const openWeb = (path: string) =>
    void ctx.openUrl(`${origin}${path}`).catch((error) => {
      if (!isCancelled(error))
        Toast.error(t('me.webNotOpened'), errorText(error));
    });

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
    <Page title={t('me.title')} width="narrow" actions={findButton()}>
      <Stack gap="xl" align="stretch">
        <Row gap="md" align="center">
          <Avatar
            name={account().name || account().email || '?'}
            src={avatar() ?? undefined}
            colorKey={account().id}
            size="xl"
            decorative
          />
          <Stack gap="xs" grow>
            <Text size="lg" weight="strong">
              {account().name || t('me.unnamed')}
            </Text>
            <If when={account().email}>
              {(email) => (
                <Text size="sm" tone="muted" selectable>
                  {email()}
                </Text>
              )}
            </If>
          </Stack>
        </Row>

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
              value={onWeb()}
              onPress={() => openWeb('/settings/account')}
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
              title={t('me.appearance.title')}
              value={props.theme.value()?.theme?.name ?? ''}
              description={
                host.themeChanged ? undefined : t('me.appearance.onWeb')
              }
              onPress={
                host.themeChanged ? () => props.open('appearance') : undefined
              }
            />
            <ListItem
              icon={IconBell}
              title={t('me.notifications')}
              onPress={() => props.open('notifications')}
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
          <If when={props.theme.failed()}>
            {(error) => (
              <RetryNote
                title={t('me.appearance.readFailed')}
                description={errorText(error())}
                onRetry={readTheme}
              />
            )}
          </If>
        </Section>

        <Section title={t('me.space')}>
          <List>
            <ListItem
              icon={IconSparkles}
              title={t('me.providers')}
              value={onWeb()}
              onPress={() => openWeb('/settings/providers')}
            />
            <ListItem
              icon={IconUsers}
              title={t('me.users')}
              value={onWeb()}
              onPress={() => openWeb('/settings/users')}
            />
            <ListItem
              icon={IconSend}
              title={t('me.delivery')}
              description={t('me.deliveryDescription')}
              value={onWeb()}
              onPress={() => openWeb('/settings/notifications')}
            />
            <ListItem
              icon={IconCloud}
              title={t('me.tailscale')}
              value={onWeb()}
              onPress={() => openWeb('/settings/tailscale')}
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
            description={t('me.signOutDescription', { address })}
          />
        ) : (
          <Text size="sm" tone="muted">
            {t('me.signOutInHost')}
          </Text>
        )}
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

/** The user's theme and accent, which every client draws (the host
 * applies them: `theme`). */
function Appearance(props: { ctx: Ctx; theme: ThemeStore }) {
  const { ctx } = props;
  ctx.showsAt(() => '/settings/appearance');
  const controller = new AbortController();
  cleanup(() => controller.abort());
  const themes = signal<ThemeChoice[] | null>(null);
  const failed = signal<unknown>(null);
  const saving = () => props.theme.saving();
  const read = () => {
    failed.set(null);
    ctx.instance.themes(controller.signal).then(themes.set, (error) => {
      if (!isCancelled(error)) failed.set(error);
    });
    if (!untracked(props.theme.value)) props.theme.read();
  };
  read();

  // Outlives the page: a failure shows wherever the user went.
  const save = (change: { theme: string } | { accent: string }) =>
    props.theme.save(change).catch((error) => {
      if (!isCancelled(error))
        Toast.error(t('me.appearance.saveFailed'), errorText(error));
    });

  return (
    <Page title={t('me.appearance.title')} width="narrow">
      <Stack gap="xl" align="stretch">
        <Section
          title={t('me.appearance.accent')}
          description={t('me.appearance.accentDescription')}
        >
          <If
            when={props.theme.value()}
            else={
              props.theme.failed() ? (
                <RetryNote
                  title={t('me.appearance.readFailed')}
                  description={errorText(props.theme.failed())}
                  onRetry={() => props.theme.read()}
                />
              ) : (
                <Skeleton />
              )
            }
          >
            {(settings) => (
              <SwatchList
                options={[
                  ...settings().accents.map(accentOption),
                  {
                    value: '',
                    title: t('me.appearance.themeColour'),
                    color: settings().theme?.primary ?? '#000000',
                  },
                ]}
                chosen={settings().accent}
                disabled={saving()}
                onPick={(accent) => void save({ accent })}
              />
            )}
          </If>
        </Section>
        <Section
          title={t('me.appearance.theme')}
          description={t('me.appearance.themeDescription')}
        >
          <If
            when={themes()}
            else={
              failed() ? (
                <RetryNote
                  title={t('me.appearance.themesFailed')}
                  description={errorText(failed())}
                  onRetry={read}
                />
              ) : (
                <Skeleton />
              )
            }
          >
            {(list) => (
              <SwatchList
                options={list().map(themeOption)}
                chosen={props.theme.value()?.theme?.id ?? null}
                disabled={saving()}
                onPick={(theme) => void save({ theme })}
              />
            )}
          </If>
        </Section>
      </Stack>
    </Page>
  );
}
