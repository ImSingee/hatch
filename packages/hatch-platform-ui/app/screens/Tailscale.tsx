/**
 * Settings, Tailscale: a private address of the instance for the devices of a
 * Tailscale network. The instance connects by itself; the page follows it, and
 * leads to Tailscale's own pages where a person has to do something.
 */
import { View, locale, signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  IconCloud,
  IconCopy,
  IconExternalLink,
  If,
  List,
  ListItem,
  RadioGroup,
  Row,
  Section,
  Stack,
  Text,
  TextField,
  Toast,
} from '@hatch/ui';
import type { Tone } from '@hatch/ui';
import {
  closed,
  MAX_AUTH_KEY,
  MAX_HOSTNAME,
  canSignIn,
  connectStep,
  isAuthKey,
  isHostname,
  needsDnsSettings,
  tailscaleRequests,
} from '../core/tailscale';
import type { TailscaleProblem, TailscaleStatus } from '../core/tailscale';
import { UiError } from '../core/errors';
import { errorText, exactTime, isCancelled } from './context';
import type { Ctx } from './context';
import { DeskModeContext } from './desk-mode';
import { TailscaleCard } from './desk/TailscaleCard';
import { OnDesk } from './OnDesk';
import { createRead } from './read';
import { ReadPage } from './ReadPage';

/** No event says that the connection came further. As often as the web's page
 * reads it. */
const READ_AGAIN_MS = 2000;

const DNS_PAGE = 'https://login.tailscale.com/admin/dns';
const DEVICES_PAGE = 'https://login.tailscale.com/admin/machines';
const KEYS_PAGE = 'https://login.tailscale.com/admin/settings/keys';

type Method = 'account' | 'key';

function stateBadge(status: TailscaleStatus): { label: string; tone: Tone } {
  switch (status.state) {
    case 'disconnected':
      return { label: t('tailscale.state.disconnected'), tone: 'neutral' };
    case 'starting':
      return { label: t('tailscale.state.starting'), tone: 'info' };
    case 'preparing-https':
      return { label: t('tailscale.state.preparingHttps'), tone: 'info' };
    case 'needs-login':
      return { label: t('tailscale.state.needsLogin'), tone: 'info' };
    case 'needs-approval':
      return { label: t('tailscale.state.needsApproval'), tone: 'info' };
    case 'connected':
      return { label: t('tailscale.state.connected'), tone: 'success' };
    case 'error':
      return {
        label: t('tailscale.state.error'),
        tone: canSignIn(status) ? 'danger' : 'warning',
      };
  }
}

function problemText(problem: TailscaleProblem): string {
  switch (problem) {
    case 'auth-key-unreadable':
      return t('tailscale.problem.authKeyUnreadable');
    case 'auth-key-rejected':
      return t('tailscale.problem.authKeyRejected');
    case 'signed-out':
      return t('tailscale.problem.signedOut');
    case 'start-failed':
      return t('tailscale.problem.startFailed');
    case 'status-unreadable':
      return t('tailscale.problem.statusUnreadable');
    case 'listener-stopped':
      return t('tailscale.problem.listenerStopped');
    case 'unavailable':
      return t('error.tailscaleUnavailable');
    case 'settings-not-sent':
      return t('tailscale.problem.settingsNotSent');
    case 'invalid-status':
      return t('tailscale.problem.invalidStatus');
    case 'helper-not-started':
      return t('tailscale.problem.helperNotStarted');
    case 'stopped':
      return t('tailscale.problem.stopped');
    case 'not-responding':
      return t('tailscale.problem.notResponding');
    case 'certificate-delayed':
      return t('tailscale.problem.certificateDelayed');
    case 'rate-limited':
      return t('tailscale.problem.rateLimited');
    case 'listener-error':
      return t('tailscale.problem.listenerError');
    case 'magic-dns-unknown':
      return t('tailscale.problem.magicDnsUnknown');
    case 'dns-settings-disabled':
      return t('tailscale.problem.dnsSettingsDisabled');
    case 'magic-dns-disabled':
      return t('tailscale.problem.magicDnsDisabled');
    case 'https-certificates-disabled':
      return t('tailscale.problem.httpsCertificatesDisabled');
  }
}

const settingText = (on: boolean | null): string =>
  on === null
    ? t('tailscale.dns.unknown')
    : on
      ? t('tailscale.dns.on')
      : t('tailscale.dns.off');

/** What the user has to know or do before the address is there. */
function Note(props: {
  title: string;
  description?: string;
  children?: JSX.Element;
}) {
  return (
    <Card padding="md">
      <Stack gap="sm">
        <View>
          <Text weight="strong">{props.title}</Text>
          <If when={props.description}>
            {(description) => (
              <Text size="sm" tone="muted">
                {description()}
              </Text>
            )}
          </If>
        </View>
        {props.children}
      </Stack>
    </Card>
  );
}

/** Connecting is over, whether it worked or not. */
const settled = (status: TailscaleStatus) =>
  status.enabled && (status.state === 'connected' || status.state === 'error');

export function Tailscale(props: { ctx: Ctx }) {
  const { ctx } = props;
  const windows = DeskModeContext();
  const requests = tailscaleRequests(ctx.instance);
  const read = createRead(ctx, requests.read, { every: () => READ_AGAIN_MS });
  const busy = signal(false);
  /** As typed; `null`: the device keeps its name. */
  const typedName = signal<string | null>(null);
  const method = signal<Method>('account');
  const key = signal('');

  /** What the page shows since it closed the address it is at itself: nothing
   * can be read there any more. A read that answers after all replaces it. */
  const gone = signal<TailscaleStatus | null>(null);
  const isGone = () => gone() !== null && gone() === read.value();

  const change = async (
    failedTitle: string,
    work: () => Promise<TailscaleStatus>,
  ) => {
    if (untracked(busy)) return false;
    busy.set(true);
    try {
      read.put(await work());
      return true;
    } catch (error) {
      if (!isCancelled(error)) Toast.error(failedTitle, errorText(error));
      void read.follow();
      return false;
    } finally {
      busy.set(false);
    }
  };
  const connect = (hostname: string, authKey: string | null) => {
    // Used once: it leaves the page with the request.
    key.set('');
    return change(t('tailscale.connectFailed'), () =>
      requests.connect({ hostname, ...(authKey ? { authKey } : {}) }),
    );
  };
  const disconnect = async (status: TailscaleStatus) => {
    const here = status.origin === ctx.instance.origin;
    if (
      here &&
      !(await AlertDialog.confirm({
        title: t('tailscale.inUseTitle'),
        description: t('tailscale.inUseDescription'),
        confirmLabel: t('tailscale.disconnect'),
        cancelLabel: windows()
          ? t('web.tailscale.disconnectConfirm.keep')
          : undefined,
        destructive: true,
      }))
    )
      return;
    key.set('');
    await change(t('tailscale.disconnectFailed'), () =>
      requests.disconnect().catch((error: unknown) => {
        // The answer would come over the connection this closes.
        if (!here || !(error instanceof UiError) || error.code !== 'network')
          throw error;
        const after = closed(status);
        gone.set(after);
        return after;
      }),
    );
  };
  const openPage = (url: string) =>
    // Not `ctx.openUrl`: these are Tailscale's pages.
    void ctx.host.openUrl(url).catch((error: unknown) => {
      Toast.error(t('tailscale.openFailed'), errorText(error));
    });
  const link = (label: string, url: string) => (
    <Button
      size="sm"
      label={label}
      icon={IconExternalLink}
      onPress={() => openPage(url)}
    />
  );
  const stop = (label: string, status: () => TailscaleStatus) => (
    <Button
      size="sm"
      label={label}
      disabled={busy()}
      onPress={() => void disconnect(untracked(status))}
    />
  );
  const copy = (address: string) =>
    (ctx.host.copy?.(address) ?? Promise.reject(new Error())).then(
      () => {
        Toast.success(t('tailscale.copied'));
        return true;
      },
      () => {
        Toast.error(t('tailscale.copyFailed'));
        return false;
      },
    );

  /** What connecting the device takes. */
  const connection = (status: () => TailscaleStatus) => {
    const name = () =>
      status().enabled ? status().hostname : (typedName() ?? status().hostname);
    const nameWrong = () => !isHostname(name());
    const withKey = () => canSignIn(status()) && method() === 'key';
    const typedKey = () => key().trim();
    const step = () => connectStep(status(), withKey());
    const ready = () =>
      status().available &&
      !busy() &&
      !nameWrong() &&
      (!withKey() || isAuthKey(typedKey()));
    const submit = () => {
      if (untracked(ready) && untracked(step))
        void connect(
          untracked(name),
          untracked(withKey) ? untracked(typedKey) : null,
        );
    };
    return (
      <Stack gap="lg" align="stretch">
        <If when={!status().enabled}>
          <TextField
            label={t('tailscale.name')}
            description={t('tailscale.nameDescription')}
            kind="code"
            value={name()}
            onChange={typedName.set}
            maxLength={MAX_HOSTNAME}
            disabled={busy()}
            error={nameWrong() ? t('tailscale.nameInvalid') : undefined}
            onSubmit={submit}
          />
        </If>
        <If when={canSignIn(status())}>
          <RadioGroup
            label={t('tailscale.method.label')}
            options={[
              {
                value: 'account',
                label: t('tailscale.method.account'),
                description: t('tailscale.method.accountDescription'),
              },
              {
                value: 'key',
                label: t('tailscale.method.key'),
                description: t('tailscale.method.keyDescription'),
              },
            ]}
            value={method()}
            disabled={busy()}
            onChange={(value) => {
              key.set('');
              method.set(value as Method);
            }}
          />
        </If>
        <If when={withKey()}>
          <Stack gap="sm" align="stretch">
            <TextField
              label={t('tailscale.method.key')}
              description={t('tailscale.keyDescription')}
              kind="secret"
              revealable
              placeholder="tskey-auth-…"
              value={key()}
              onChange={key.set}
              maxLength={MAX_AUTH_KEY}
              disabled={busy()}
              error={
                typedKey() && !isAuthKey(typedKey())
                  ? t('tailscale.keyInvalid')
                  : undefined
              }
              onSubmit={submit}
            />
            <Row>{link(t('tailscale.createKey'), KEYS_PAGE)}</Row>
          </Stack>
        </If>
        <If when={step()}>
          {(now) => (
            <Row>
              <Button
                kind="primary"
                label={
                  now() === 'connect'
                    ? t('tailscale.connect')
                    : t('tailscale.reconnect')
                }
                loading={busy()}
                disabled={!ready()}
                onPress={submit}
              />
            </Row>
          )}
        </If>
      </Stack>
    );
  };

  return (
    <ReadPage
      title={t('tailscale.title')}
      description={t('tailscale.description')}
      read={{ ...read, failed: () => (isGone() ? null : read.failed()) }}
      failedTitle={t('tailscale.loadFailed')}
    >
      {(status) => (
        <OnDesk
          desk={() => (
            <If when={!isGone()} else={<Closed />}>
              <TailscaleCard
                status={status}
                badge={() => stateBadge(status())}
                problem={() => problemLine(status())}
                busy={busy}
                connect={connect}
                disconnect={() => void disconnect(untracked(status))}
                openPage={openPage}
                copy={ctx.host.copy ? copy : null}
              />
            </If>
          )}
          else={() => (
            <>
              <List>
                <ListItem
                  icon={IconCloud}
                  title={
                    status().enabled ? status().hostname : t('tailscale.device')
                  }
                  badge={stateBadge(status())}
                />
              </List>

              <If when={!isGone()} else={<Closed />}>
                <If when={!status().available}>
                  <Note
                    title={t('tailscale.missingTitle')}
                    description={t('tailscale.missingDescription', {
                      command: 'pnpm tailscale:build',
                    })}
                  />
                </If>
                <If
                  when={status().state === 'needs-login' && method() !== 'key'}
                >
                  <Note
                    title={t('tailscale.login.title')}
                    description={
                      status().loginUrl
                        ? t('tailscale.login.description')
                        : t('tailscale.login.preparing')
                    }
                  >
                    <If when={status().loginUrl}>
                      {(url) => (
                        <Button
                          kind="primary"
                          label={t('tailscale.login.open')}
                          icon={IconExternalLink}
                          onPress={() => openPage(url())}
                        />
                      )}
                    </If>
                  </Note>
                </If>
                <If when={status().state === 'needs-approval'}>
                  <Note
                    title={t('tailscale.approval.title')}
                    description={t('tailscale.approval.description', {
                      name: status().hostname,
                    })}
                  >
                    {link(t('tailscale.approval.open'), DEVICES_PAGE)}
                  </Note>
                </If>
                <If when={status().state === 'preparing-https'}>
                  <Note
                    title={t('tailscale.preparing.title')}
                    description={t('tailscale.preparing.description')}
                  />
                </If>
                <If when={status().enabled && !settled(status())}>
                  {stop(t('tailscale.cancel'), status)}
                </If>
                <If when={status().state === 'error' && status().available}>
                  <Problem status={status} link={link} />
                </If>
                <If
                  when={status().state === 'connected' ? status().origin : null}
                >
                  {(origin) => (
                    <Section
                      title={t('tailscale.address')}
                      description={t('tailscale.addressHint')}
                    >
                      <Stack gap="md" align="stretch">
                        <Card padding="md">
                          <Text mono selectable>
                            {origin()}
                          </Text>
                        </Card>
                        <Row gap="sm" wrap>
                          {ctx.host.copy ? (
                            <Button
                              label={t('tailscale.copy')}
                              icon={IconCopy}
                              onPress={() => void copy(origin())}
                            />
                          ) : null}
                          <If when={origin() !== ctx.instance.origin}>
                            <Button
                              label={t('tailscale.openAddress')}
                              icon={IconExternalLink}
                              onPress={() => openPage(origin())}
                            />
                          </If>
                        </Row>
                      </Stack>
                    </Section>
                  )}
                </If>

                <If
                  when={
                    canSignIn(status()) || connectStep(status(), false) !== null
                  }
                >
                  {connection(status)}
                </If>
                <Stack gap="sm">
                  <Text size="sm" tone="muted">
                    {t('tailscale.footer')}
                  </Text>
                  <If when={settled(status())}>
                    {stop(t('tailscale.disconnect'), status)}
                  </If>
                </Stack>
              </If>
            </>
          )}
        />
      )}
    </ReadPage>
  );
}

const Closed = () => (
  <Note
    title={t('tailscale.closedTitle')}
    description={t('tailscale.closedDescription')}
  />
);

/** Why the address is not there, and the settings of the network it needs. */
function Problem(props: {
  status: () => TailscaleStatus;
  link: (label: string, url: string) => JSX.Element;
}) {
  const { status } = props;
  const knowsDns = () =>
    status().magicDns !== null || status().httpsCertificates !== null;
  return (
    <Note
      title={
        canSignIn(status())
          ? t('tailscale.problem.connection')
          : t('tailscale.problem.attention')
      }
      description={problemLine(status())}
    >
      <Stack gap="sm">
        <If when={status().retryAt}>
          {(at) => (
            <Text size="sm">
              {t('tailscale.nextTry', { when: exactTime(at()) })}
            </Text>
          )}
        </If>
        <If when={knowsDns()}>
          <Row gap="sm" wrap>
            <Badge
              label={t('tailscale.dns.magicDns', {
                state: settingText(status().magicDns),
              })}
              tone={status().magicDns === false ? 'warning' : 'neutral'}
            />
            <Badge
              label={t('tailscale.dns.certificates', {
                state: settingText(status().httpsCertificates),
              })}
              tone={
                status().httpsCertificates === false ? 'warning' : 'neutral'
              }
            />
          </Row>
        </If>
        <If when={needsDnsSettings(status())}>
          {props.link(t('tailscale.dns.open'), DNS_PAGE)}
        </If>
      </Stack>
    </Note>
  );
}

/** The instance's own words are English. */
const problemLine = ({ problem, message }: TailscaleStatus): string =>
  problem
    ? problemText(problem)
    : ((locale().startsWith('en') ? message : null) ??
      t('tailscale.problem.other'));
