/**
 * Settings of the application of one App, where it has no menu (a phone):
 * a page in place of the App, which keeps running under it. The quick action
 * of its icon opens it (the host's `settings` command), and so does every
 * screen that is not the App itself, signed out too.
 */
import { View, cleanup, platform, safeArea, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Button,
  IconBell,
  IconExternalLink,
  IconServer,
  IconSettings,
  IconShield,
  IconUser,
  If,
  List,
  ListItem,
  Page,
  Section,
  Stack,
  Toast,
  signal,
} from '@hatch/ui';
import { OverPage } from '@hatch/ui/surfaces';
import { appPageUrl } from '../core/apps';
import type { Instance } from '../core/instance';
import type { HostApi } from '../host/api';
import type { HostUser, StandaloneApp } from '../host/contract';
import { errorText, isCancelled } from './context';
import type { LanguageState } from './language-state';
import {
  ServerVersionItem,
  SignOutButton,
  ThisApp,
  languagePicker,
} from './me-parts';
import { NotificationSettings } from './NotificationSettings';
import { Permissions } from './Permissions';

/** Who is signed in, for what Settings shows of them. */
export type SettingsSession = {
  instance: Instance;
  user: HostUser;
  language: LanguageState;
};

/** The App, or what shows while there is none, with Settings over it. */
export function WithSettings(props: {
  host: HostApi;
  app: StandaloneApp;
  /** The App's slug now. */
  slug: () => string;
  /** `null`: signed out. */
  session: SettingsSession | null;
  /** Whether Settings shows. */
  open: () => boolean;
  onOpen: (open: boolean) => void;
  /** Whether the App itself shows, which leaves no room for a button. */
  appShown: () => boolean;
  children?: JSX.Element;
}) {
  // A computer's application has a menu with all of it.
  if (platform.desktop) return <>{props.children}</>;
  const { commands } = props.host;
  if (commands)
    cleanup(
      commands.onCommand(({ command }) => {
        if (command === 'settings') props.onOpen(true);
      }),
    );
  return (
    <OverPage
      open={props.open}
      onBack={() => props.onOpen(false)}
      page={() => (
        <Settings
          host={props.host}
          app={props.app}
          slug={props.slug}
          session={props.session}
        />
      )}
    >
      <View class="flex-1 self-stretch">{props.children}</View>
      <If when={!props.appShown()}>
        <View
          class="self-stretch items-center px-4 pt-2 bg-background"
          style={{ paddingBottom: Math.max(16, safeArea().bottom) }}
        >
          <Button
            label={t('standalone.settings')}
            icon={IconSettings}
            kind="subtle"
            onPress={() => props.onOpen(true)}
          />
        </View>
      </If>
    </OverPage>
  );
}

function Settings(props: {
  host: HostApi;
  app: StandaloneApp;
  slug: () => string;
  session: SettingsSession | null;
}) {
  const { host, app, session } = props;
  const address = app.origin.replace(/^https?:\/\//, '');
  /** The page over Settings. It stays named as it leaves. */
  const page = signal<'notifications' | 'permissions'>('notifications');
  const paged = signal(false);
  const show = (next: 'notifications' | 'permissions') => {
    page.set(next);
    paged.set(true);
  };
  const languages = session ? languagePicker(session.language) : null;
  const inBrowser = () =>
    void host
      .openUrl(appPageUrl(app.origin, { slug: untracked(props.slug) }))
      .catch((error) => {
        if (!isCancelled(error))
          Toast.error(t('apps.openFailed'), errorText(error));
      });
  return (
    <OverPage
      open={paged}
      onBack={() => paged.set(false)}
      page={() => {
        if (!session) return <></>;
        const ctx = { ...session, host, showsAt: () => undefined };
        return page() === 'permissions' && host.consents ? (
          <Permissions ctx={ctx} consents={host.consents} />
        ) : (
          <NotificationSettings
            ctx={ctx}
            note={t('standalone.notificationsNote', { name: app.name })}
          />
        );
      }}
    >
      <Page title={t('standalone.settings')} width="narrow">
        <Stack gap="xl" align="stretch">
          <Section title={t('me.instance')}>
            <List>
              <ListItem
                icon={IconServer}
                title={t('me.address')}
                value={address}
              />
              {session ? (
                <ListItem
                  icon={IconUser}
                  title={t('standalone.signedInAs')}
                  value={session.user.name || session.user.email || ''}
                />
              ) : null}
              {session ? (
                <ServerVersionItem instance={session.instance} />
              ) : null}
              <ListItem
                icon={IconExternalLink}
                title={t('apps.openInBrowser')}
                onPress={inBrowser}
              />
            </List>
          </Section>
          {languages ? (
            <Section title={t('me.preferences')}>
              <List>
                {host.push ? (
                  <ListItem
                    icon={IconBell}
                    title={t('me.notifications')}
                    onPress={() => show('notifications')}
                  />
                ) : null}
                {host.consents ? (
                  <ListItem
                    icon={IconShield}
                    title={t('me.permissions.title')}
                    onPress={() => show('permissions')}
                  />
                ) : null}
                {languages.item()}
              </List>
              {languages.note()}
            </Section>
          ) : null}
          <ThisApp host={host} />
          {session && host.signOut ? (
            <SignOutButton
              signOut={host.signOut}
              description={t('standalone.signOutDescription', {
                name: app.name,
                address,
              })}
            />
          ) : null}
        </Stack>
        {languages?.dialog()}
      </Page>
    </OverPage>
  );
}
