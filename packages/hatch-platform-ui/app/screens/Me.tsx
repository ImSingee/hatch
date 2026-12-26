/**
 * The Me section, as the Mobile app's settings and the Web's account menu
 * show it: who is signed in and where, the user's language, how messages
 * reach a working Agent, their theme, this device's notifications, this
 * app, and signing out (through the host, `hatch.host.session.signOut`
 * 1.4). The account itself (name, picture, password, sign-in methods, API
 * keys) is managed on the web.
 */
import { View, appInfo, cleanup, locale, platform, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Avatar,
  Button,
  Dialog,
  Icon,
  IconBell,
  IconCheck,
  IconCode,
  IconDeviceDesktop,
  IconDeviceMobile,
  IconExternalLink,
  IconFileText,
  IconLogout,
  IconMenu2,
  IconMessage,
  IconPalette,
  IconRepeat,
  IconServer,
  IconSettings,
  IconShield,
  IconWorld,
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
import type { JSX } from 'nsh';
import { LANGUAGES } from '../core/account';
import { oneAtATime } from '../core/promises';
import type {
  AccountUser,
  Language,
  MessageMode,
  ServerBuild,
  ThemeChoice,
  ThemeSettings,
} from '../core/account';
import type { HostConsents } from '../host/api';
import type { Ctx } from './context';
import { errorText, isCancelled } from './context';
import type { LanguageState } from './language-state';
import { MenuBarSettings } from './MenuBarSettings';
import { NotificationSettings } from './NotificationSettings';
import { RetryNote } from './notification-parts';
import { Permissions } from './Permissions';

type Route =
  | { name: 'me' }
  | { name: 'notifications' }
  | { name: 'menuBar' }
  | { name: 'appearance' }
  | { name: 'permissions' };

/** Each language by its own name, as every language picker shows it. */
const LANGUAGE_NAMES: Record<Language, string> = {
  en: 'English',
  'zh-CN': '简体中文',
};

/** An accent the instance offers, by the name it stores. */
function accentName(name: string): string {
  switch (name) {
    case 'indigo':
      return t('me.appearance.accentIndigo');
    case 'teal':
      return t('me.appearance.accentTeal');
    case 'clay':
      return t('me.appearance.accentClay');
    case 'violet':
      return t('me.appearance.accentViolet');
    default:
      return name;
  }
}

/** A commit as people read one: its first seven digits. */
function shortCommit(commit: string): string {
  return commit.slice(0, 7);
}

/** After the host answers that it signed out, how long the UI waits for
 * its `session.changed` before it says it could not sign out. */
const SIGNED_OUT_WAIT_MS = 30_000;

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

export function Me(props: { ctx: Ctx; language: LanguageState }) {
  const nav = createNavStack<Route>([{ name: 'me' }]);
  const theme = createThemeStore(props.ctx);
  cleanup(() => theme.dispose());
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
          default:
            return (
              <Overview
                ctx={props.ctx}
                language={props.language}
                theme={theme}
                open={(name) => nav.push({ name })}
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
}) {
  const { ctx, language } = props;
  const { host, instance } = ctx;
  const controller = new AbortController();
  cleanup(() => controller.abort());

  // What the host said at sign-in, until the instance answers.
  const account = signal<AccountUser>({ ...ctx.user });
  const avatar = signal<string | null>(null);
  const build = signal<ServerBuild | null>(null);
  const buildFailed = signal(false);
  const mode = signal<MessageMode | null>(null);
  const modeFailed = signal<unknown>(null);
  const picking = signal<'language' | 'mode' | null>(null);
  const saving = signal(false);
  const signingOut = signal(false);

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
  const readBuild = oneAtATime(() => {
    buildFailed.set(false);
    return settle(instance.serverBuild(controller.signal), build.set, () =>
      buildFailed.set(true),
    );
  });
  /** What Settings on the web changes too. */
  const readAll = () => {
    void readAccount();
    void readAvatar();
    void readMode();
    props.theme.readAgain();
  };
  readAll();
  cleanup(ctx.onPageLeft(readAll));
  void readBuild();

  const origin = instance.origin;
  const address = origin.replace(/^https?:\/\//, '');
  const openWeb = (path: string) =>
    void ctx.openUrl(`${origin}${path}`).catch((error) => {
      if (!isCancelled(error))
        Toast.error(t('me.webNotOpened'), errorText(error));
    });

  const pickLanguage = async (next: Language) => {
    if (saving()) return;
    saving.set(true);
    try {
      await language.set(next);
      picking.set(null);
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(t('me.languageFailed'), errorText(error));
    } finally {
      saving.set(false);
    }
  };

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

  const signOut = host.signOut;
  const askToSignOut = async () => {
    if (!signOut || signingOut()) return;
    const sure = await AlertDialog.confirm({
      title: t('me.signOutTitle'),
      description: t('me.signOutDescription', { address }),
      confirmLabel: t('me.signOut'),
      destructive: true,
    });
    // Another user signed in while it asked: this screen is gone, and the
    // host's sign-out would end their session.
    if (!sure || controller.signal.aborted) return;
    signingOut.set(true);
    const failed = (description?: string) => {
      signingOut.set(false);
      Toast.error(t('me.signOutFailed'), description);
    };
    try {
      const answer = await signOut();
      if ('error' in answer) failed(answer.error.message || undefined);
      else if (!answer.signedOut) failed();
      // The host ends every App session and sends `session.changed` with
      // `null`: this section goes with the rest of the signed-in screens.
      // A host that never does leaves the user where they were.
      else if (!controller.signal.aborted) {
        const timer = setTimeout(() => {
          if (!controller.signal.aborted) failed();
        }, SIGNED_OUT_WAIT_MS);
        controller.signal.addEventListener('abort', () => clearTimeout(timer));
      }
    } catch (error) {
      failed(errorText(error));
    }
  };

  const languageValue = () => {
    const picked = language.language();
    return picked === undefined
      ? ''
      : picked === null
        ? t('me.languageDevice')
        : LANGUAGE_NAMES[picked];
  };
  const modeLabel = (value: MessageMode) =>
    value === 'queue' ? t('me.messageModeQueue') : t('me.messageModeSteer');
  const showLicenses = host.showLicenses;
  const appVersion = appInfo().version ?? '';

  return (
    <Page title={t('me.title')} width="narrow">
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
            <ListItem
              icon={IconCode}
              title={t('me.serverVersion')}
              value={
                build()?.commit
                  ? shortCommit(build()?.commit as string)
                  : build()
                    ? t('me.unknown')
                    : ''
              }
              onPress={buildFailed() ? () => void readBuild() : undefined}
              description={
                build()?.commitTime
                  ? new Intl.DateTimeFormat(locale(), {
                      dateStyle: 'medium',
                    }).format(new Date(build()?.commitTime as string))
                  : buildFailed()
                    ? t('app.retry')
                    : undefined
              }
            />
            <ListItem
              icon={ctx.host.apps?.openPage ? IconSettings : IconExternalLink}
              title={t('me.openWeb')}
              description={t('me.openWebDescription')}
              onPress={() => openWeb('/settings')}
            />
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
              icon={IconWorld}
              title={t('me.language')}
              value={languageValue()}
              disabled={language.language() === undefined}
              onPress={() => picking.set('language')}
            />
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
          <If when={language.failed()}>
            {(error) => (
              <RetryNote
                title={t('me.languageReadFailed')}
                description={errorText(error())}
                onRetry={() => void language.load()}
              />
            )}
          </If>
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

        <Section title={t('me.thisApp')}>
          <List>
            <ListItem
              icon={platform.desktop ? IconDeviceDesktop : IconDeviceMobile}
              title={host.hello.host.name}
              value={host.hello.host.version}
            />
            <ListItem
              icon={IconCode}
              title={t('me.interfaceVersion')}
              value={appVersion}
            />
            {host.menuBar ? (
              <ListItem
                icon={IconMenu2}
                title={t('menuBar.title')}
                description={t('menuBar.description')}
                onPress={() => props.open('menuBar')}
              />
            ) : null}
            {showLicenses ? (
              <ListItem
                icon={IconFileText}
                title={t('me.licenses')}
                onPress={() =>
                  void showLicenses()
                    .catch(() => false)
                    .then((opened) => {
                      if (!opened) Toast.error(t('me.licensesNotOpened'));
                    })
                }
              />
            ) : null}
          </List>
        </Section>

        {signOut ? (
          <Button
            label={t('me.signOut')}
            icon={IconLogout}
            kind="danger-tint"
            loading={signingOut()}
            onPress={() => void askToSignOut()}
          />
        ) : (
          <Text size="sm" tone="muted">
            {t('me.signOutInHost')}
          </Text>
        )}
        <Text size="sm" tone="muted">
          {t('me.accountOnWeb')}
        </Text>
      </Stack>

      <Dialog
        open={picking() === 'language'}
        onOpenChange={(open) => {
          if (!open) picking.set(null);
        }}
        title={t('me.language')}
        description={t('me.languageDescription')}
      >
        <RadioGroup
          label={t('me.language')}
          options={LANGUAGES.map((value) => ({
            value,
            label: LANGUAGE_NAMES[value],
            disabled: saving(),
          }))}
          value={language.language() ?? null}
          onChange={(value) => void pickLanguage(value as Language)}
        />
      </Dialog>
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

/** A theme's or an accent's colour, as a dot. */
function Swatch(props: { color: string }): JSX.Element {
  return (
    <View
      class="size-5 rounded-full border border-border"
      style={{ backgroundColor: props.color }}
    />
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

  const chosen = (yes: boolean) =>
    yes ? <Icon icon={IconCheck} tone="accent" label={t('me.chosen')} /> : null;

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
              <List
                items={[
                  ...settings().accents.map((accent) => ({
                    value: accent.name,
                    label: accentName(accent.name),
                    color: accent.color,
                  })),
                  {
                    value: '',
                    label: t('me.appearance.themeColour'),
                    color: settings().theme?.primary ?? '#000000',
                  },
                ]}
                getKey={(option) => option.value}
                renderItem={(option) => (
                  <ListItem
                    title={option().label}
                    disabled={saving()}
                    control={
                      <Row gap="sm" align="center">
                        {chosen(settings().accent === option().value)}
                        <Swatch color={option().color} />
                      </Row>
                    }
                    onPress={() => void save({ accent: option().value })}
                  />
                )}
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
              <List
                items={list()}
                getKey={(theme) => theme.id}
                renderItem={(theme) => (
                  <ListItem
                    title={theme().name}
                    description={[
                      theme().appearance === 'dark'
                        ? t('me.appearance.dark')
                        : t('me.appearance.light'),
                      theme().source === 'custom'
                        ? t('me.appearance.custom')
                        : null,
                      theme().valid ? null : t('me.appearance.invalid'),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                    disabled={saving() || !theme().valid}
                    control={
                      <Row gap="sm" align="center">
                        {chosen(props.theme.value()?.theme?.id === theme().id)}
                        <Swatch color={theme().primary} />
                      </Row>
                    }
                    onPress={() => void save({ theme: theme().id })}
                  />
                )}
              />
            )}
          </If>
        </Section>
      </Stack>
    </Page>
  );
}
