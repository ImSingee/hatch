/**
 * What the Me section and the Settings of the application of one App both
 * show: the user's language, the versions, the open source licences and
 * signing out.
 */
import { appInfo, cleanup, locale, platform } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Button,
  Dialog,
  IconCode,
  IconDeviceDesktop,
  IconDeviceMobile,
  IconFileText,
  IconLogout,
  IconMenu2,
  IconWorld,
  If,
  List,
  ListItem,
  RadioGroup,
  Section,
  Toast,
  signal,
} from '@hatch/ui';
import type { JSX } from 'nsh';
import { LANGUAGES } from '../core/account';
import type { Language, ServerBuild } from '../core/account';
import type { Instance } from '../core/instance';
import { oneAtATime } from '../core/promises';
import type { HostApi } from '../host/api';
import { errorText, isCancelled } from './context';
import type { LanguageState } from './language-state';
import { RetryNote } from './RetryNote';

/** Each language by its own name, as every language picker shows it. */
const LANGUAGE_NAMES: Record<Language, string> = {
  en: 'English',
  'zh-CN': '简体中文',
};

/** No language picked, among the picker's options. */
const DEVICE = 'device';

/** The user's language: its row, the note when it could not be read, and
 * the dialog that changes it. */
export function languagePicker(language: LanguageState): {
  item: () => JSX.Element;
  note: () => JSX.Element;
  dialog: () => JSX.Element;
} {
  const picking = signal(false);
  const saving = signal(false);
  const value = () => {
    const picked = language.language();
    return picked === undefined
      ? ''
      : picked === null
        ? t('me.languageDevice')
        : LANGUAGE_NAMES[picked];
  };
  const pick = async (next: Language | null) => {
    if (saving()) return;
    saving.set(true);
    try {
      await language.set(next);
      picking.set(false);
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(t('me.languageFailed'), errorText(error));
    } finally {
      saving.set(false);
    }
  };
  return {
    item: () => (
      <ListItem
        icon={IconWorld}
        title={t('me.language')}
        value={value()}
        disabled={language.language() === undefined}
        onPress={() => picking.set(true)}
      />
    ),
    note: () => (
      <If when={language.failed()}>
        {(error) => (
          <RetryNote
            title={t('me.languageReadFailed')}
            description={errorText(error())}
            onRetry={() => void language.load()}
          />
        )}
      </If>
    ),
    dialog: () => (
      <Dialog
        open={picking()}
        onOpenChange={(open) => {
          if (!open) picking.set(false);
        }}
        title={t('me.language')}
        description={t('me.languageDescription')}
      >
        <RadioGroup
          label={t('me.language')}
          options={[
            { value: DEVICE, label: t('me.languageDevice') },
            ...LANGUAGES.map((one) => ({
              value: one,
              label: LANGUAGE_NAMES[one],
            })),
          ].map((option) => ({ ...option, disabled: saving() }))}
          value={language.language() ?? DEVICE}
          onChange={(next) =>
            void pick(next === DEVICE ? null : (next as Language))
          }
        />
      </Dialog>
    ),
  };
}

/** What the instance runs, read once. */
export function ServerVersionItem(props: { instance: Instance }) {
  const controller = new AbortController();
  cleanup(() => controller.abort());
  const build = signal<ServerBuild | null>(null);
  const failed = signal(false);
  const read = oneAtATime(() => {
    failed.set(false);
    return props.instance
      .serverBuild(controller.signal)
      .then(build.set, (error) => {
        if (!isCancelled(error)) failed.set(true);
      });
  });
  void read();
  return (
    <ListItem
      icon={IconCode}
      title={t('me.serverVersion')}
      value={
        // As people read a commit: its first seven digits.
        build()?.commit?.slice(0, 7) ?? (build() ? t('me.unknown') : '')
      }
      onPress={failed() ? () => void read() : undefined}
      description={
        build()?.commitTime
          ? new Intl.DateTimeFormat(locale(), {
              dateStyle: 'medium',
            }).format(new Date(build()?.commitTime as string))
          : failed()
            ? t('app.retry')
            : undefined
      }
    />
  );
}

/** The versions of this application, and what it is built on. */
export function ThisApp(props: {
  host: HostApi;
  /** Opens the page of the menu bar. */
  onMenuBar?: () => void;
}) {
  const { host } = props;
  const { showLicenses } = host;
  return (
    <Section title={t('me.thisApp')}>
      <List>
        <ListItem
          icon={platform.desktop ? IconDeviceDesktop : IconDeviceMobile}
          title={host.hello.app?.name ?? host.hello.host.name}
          value={host.hello.host.version}
        />
        <ListItem
          icon={IconCode}
          title={t('me.interfaceVersion')}
          value={appInfo().version ?? ''}
        />
        {host.menuBar && props.onMenuBar ? (
          <ListItem
            icon={IconMenu2}
            title={t('menuBar.title')}
            description={t('menuBar.description')}
            onPress={props.onMenuBar}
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
  );
}

/** After the host answers that it signed out, how long the UI waits for
 * its `session.changed` before it says it could not sign out. */
const SIGNED_OUT_WAIT_MS = 30_000;

export function SignOutButton(props: {
  signOut: NonNullable<HostApi['signOut']>;
  /** What the user is asked before it, under "Sign out?". */
  description: string;
}) {
  const { signOut } = props;
  const controller = new AbortController();
  cleanup(() => controller.abort());
  const signingOut = signal(false);
  const ask = async () => {
    if (signingOut()) return;
    const sure = await AlertDialog.confirm({
      title: t('me.signOutTitle'),
      description: props.description,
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
      // `null`: this goes with the rest of the signed-in screens. A host
      // that never does leaves the user where they were.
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
  return (
    <Button
      label={t('me.signOut')}
      icon={IconLogout}
      kind="danger-tint"
      loading={signingOut()}
      onPress={() => void ask()}
    />
  );
}
