/** The Tailscale connection of the instance, on a desk: one card of what it
 * does now, what it needs and how to connect it. */
import { Text, View, cleanup, effect, locale, signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import {
  Badge,
  Button,
  Each,
  Icon,
  IconAlertCircle,
  IconAlertTriangle,
  IconCheck,
  IconCircleCheck,
  IconCircleX,
  IconCopy,
  IconExternalLink,
  IconHelpCircle,
  IconInfoCircle,
  If,
  TextField,
} from '@hatch/ui';
import type { BadgeProps, IconData } from '@hatch/ui';
import type { SignInWindow } from '../../core/browser';
import {
  MAX_AUTH_KEY,
  MAX_HOSTNAME,
  canSignIn,
  connectStep,
  isAuthKey,
  isHostname,
  needsDnsSettings,
} from '../../core/tailscale';
import type { TailscaleStatus } from '../../core/tailscale';
import { browser } from '../../host/browser';
import { GroupCard } from './kit';
import { Rich, TextLink, Words } from './parts';

const DNS_PAGE = 'https://login.tailscale.com/admin/dns';
const DEVICES_PAGE = 'https://login.tailscale.com/admin/machines';
const KEYS_PAGE = 'https://login.tailscale.com/admin/settings/keys';

/** What only waits for its certificate has a word of its own. */
function httpsProblem(
  status: TailscaleStatus,
): { title: string; badge: BadgeProps } | null {
  if (status.state !== 'error' || !status.https) return null;
  switch (status.problem) {
    case 'certificate-delayed':
      return {
        title: t('web.tailscale.https.delayedTitle'),
        badge: {
          label: t('web.tailscale.https.delayedBadge'),
          tone: 'warning',
        },
      };
    case 'rate-limited':
      return {
        title: t('web.tailscale.https.rateLimitedTitle'),
        badge: {
          label: t('web.tailscale.https.rateLimitedBadge'),
          tone: 'warning',
        },
      };
    case 'listener-error':
      return {
        title: t('web.tailscale.https.listenerErrorTitle'),
        badge: { label: t('web.tailscale.state.error'), tone: 'danger' },
      };
    default:
      return null;
  }
}

const grave = (status: TailscaleStatus) =>
  httpsProblem(status)
    ? httpsProblem(status)?.badge.tone === 'danger'
    : canSignIn(status);

function problemTitle(status: TailscaleStatus): string {
  const https = httpsProblem(status);
  if (https) return https.title;
  if (!status.https && status.magicDns && status.httpsCertificates)
    return t('web.tailscale.problem.httpsNotReady');
  return canSignIn(status)
    ? t('web.tailscale.problem.connectionFailed')
    : t('web.tailscale.problem.needsAttention');
}

/** When it tries again: the time, with the day unless that is today. */
function retryText(iso: string): string {
  const at = new Date(iso);
  const time = new Intl.DateTimeFormat(locale(), {
    hour: 'numeric',
    minute: '2-digit',
  }).format(at);
  return at.toDateString() === new Date().toDateString()
    ? time
    : t('web.tailscale.retry.dateTime', {
        date: new Intl.DateTimeFormat(locale(), {
          month: 'short',
          day: 'numeric',
        }).format(at),
        time,
      });
}

const NOTE = {
  info: ['bg-primary-tint', IconInfoCircle, 'info'],
  warning: ['bg-warning-tint', IconAlertTriangle, 'warning'],
  danger: ['bg-danger-tint', IconAlertCircle, 'danger'],
} as const;

/** What the user has to know or do. */
function Note(props: {
  tone: keyof typeof NOTE;
  title: string;
  children?: JSX.Element;
}) {
  return (
    <View
      class={`flex-row gap-3.5 self-stretch rounded-(--radius-lg) px-4 py-3.5 ${NOTE[props.tone][0]}`}
    >
      <Icon icon={NOTE[props.tone][1]} size="lg" tone={NOTE[props.tone][2]} />
      <View class="min-w-0 flex-1 items-start gap-2.5">
        <Words strong>{props.title}</Words>
        {props.children}
      </View>
    </View>
  );
}

/** A setting of the network: one that is not known is not off. */
function DnsSetting(props: { name: string; on: boolean | null }) {
  const face = (): [IconData, 'success' | 'danger' | 'muted', string] =>
    props.on === null
      ? [IconHelpCircle, 'muted', t('web.common.unknown')]
      : props.on
        ? [IconCircleCheck, 'success', t('web.common.enabled')]
        : [IconCircleX, 'danger', t('web.tailscale.dns.notEnabled')];
  return (
    <View class="flex-row items-center gap-6">
      <View style={{ width: 110 }}>
        <Words>{props.name}</Words>
      </View>
      <View class="flex-row items-center gap-1.5">
        <Icon icon={face()[0]} tone={face()[1]} />
        <Words strong>{face()[2]}</Words>
      </View>
    </View>
  );
}

type Method = 'account' | 'key';

/** How the device signs in, as two cards side by side. */
function Methods(props: {
  value: Method;
  disabled: boolean;
  onChange: (method: Method) => void;
}) {
  const options = () =>
    [
      {
        id: 'account',
        label: t('web.tailscale.method.interactive'),
        text: t('web.tailscale.method.interactiveDescription'),
      },
      {
        id: 'key',
        label: t('web.tailscale.method.authKey'),
        text: t('web.tailscale.method.authKeyDescription'),
      },
    ] as const;
  return (
    <View class="gap-2.5">
      <Words strong>{t('web.tailscale.method.label')}</Words>
      <View
        class="grid gap-3 self-stretch"
        style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(224px, 1fr))' }}
        role="radiogroup"
        accessibilityLabel={t('web.tailscale.method.label')}
      >
        <Each of={options()} key={(option) => option.id}>
          {(option) => {
            const on = () => option().id === props.value;
            return (
              <BaseButton
                // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role, jsx-a11y/role-has-required-aria-props -- NSH has no input element; accessibilityState says which one is on.
                role="radio"
                accessibilityLabel={option().label}
                accessibilityState={{ checked: on() }}
                disabled={props.disabled}
                class={`flex-row items-start gap-3 rounded-(--radius-lg) border px-4 py-3 hover:bg-surface-hover disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${on() ? 'border-primary bg-primary-tint' : 'border-hairline'}`}
                onPress={() => props.onChange(untracked(option).id)}
              >
                <View
                  class={`mt-0.5 size-5 items-center justify-center rounded-full border ${on() ? 'border-primary bg-primary' : 'border-control-border bg-card'}`}
                >
                  <If when={on()}>
                    <View class="size-2 rounded-full bg-primary-foreground" />
                  </If>
                </View>
                <View class="min-w-0 flex-1">
                  <Text class="text-body font-label text-foreground">
                    {option().label}
                  </Text>
                  <Text class="text-body text-muted-foreground">
                    {option().text}
                  </Text>
                </View>
              </BaseButton>
            );
          }}
        </Each>
      </View>
    </View>
  );
}

export function TailscaleCard(props: {
  status: () => TailscaleStatus;
  badge: () => BadgeProps;
  problem: () => string;
  busy: () => boolean;
  /** Resolves once the instance has the request; `false`: it refused. */
  connect: (hostname: string, authKey: string | null) => Promise<boolean>;
  disconnect: () => void;
  openPage: (url: string) => void;
  /** `null`: nothing can copy here. */
  copy: ((address: string) => Promise<boolean>) | null;
}) {
  const { status, busy } = props;
  /** As typed; `null`: the device keeps its name. */
  const typedName = signal<string | null>(null);
  const method = signal<Method>('account');
  const key = signal('');
  const copied = signal<string | null>(null);

  /** The window the user signs in in, kept from the press that asked for it:
   * later the browser would not open one. */
  let waiting: { window: SignInWindow; asked: boolean } | null = null;
  const closeWindow = () => {
    waiting?.window.close();
    // oxlint-disable-next-line react/immutability -- NSH runs a component once; this is its state.
    waiting = null;
  };
  const follow = (now: TailscaleStatus) => {
    if (!waiting?.asked) return;
    if (now.state === 'needs-login') {
      if (now.loginUrl && waiting.window.go(now.loginUrl)) waiting = null;
    } else if (now.state !== 'starting') closeWindow();
  };
  effect(() => follow(status()));
  cleanup(closeWindow);

  const name = () =>
    status().enabled ? status().hostname : (typedName() ?? status().hostname);
  const withKey = () => canSignIn(status()) && method() === 'key';
  const typedKey = () => key().trim();
  const step = () => connectStep(status(), withKey());
  const ready = () =>
    status().available &&
    !busy() &&
    isHostname(name()) &&
    (!withKey() || isAuthKey(typedKey()));
  const submit = async () => {
    if (!untracked(ready) || !untracked(step)) return;
    const authKey = untracked(withKey) ? untracked(typedKey) : null;
    closeWindow();
    const window =
      authKey === null
        ? browser?.signInWindow({
            title: t('web.tailscale.popup.title'),
            heading: t('web.tailscale.popup.heading'),
            message: t('web.tailscale.popup.message'),
          })
        : null;
    const mine = window ? { window, asked: false } : null;
    // oxlint-disable-next-line react/immutability -- NSH runs a component once; this is its state.
    waiting = mine;
    // Used once: it leaves the page with the request.
    key.set('');
    const done = await props.connect(untracked(name), authKey);
    if (!mine || waiting !== mine) return;
    if (!done) return closeWindow();
    mine.asked = true;
    follow(untracked(status));
  };

  const badge = () => httpsProblem(status())?.badge ?? props.badge();
  const working = () =>
    status().state === 'starting' || status().state === 'preparing-https';
  const link = (label: string, url: string) => (
    <Button
      size="sm"
      label={label}
      icon={IconExternalLink}
      onPress={() => props.openPage(url)}
    />
  );
  return (
    <GroupCard padded>
      <View class="flex-row flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <View
          class="min-w-0 flex-row items-center gap-3"
          accessibilityLiveRegion="polite"
        >
          <Badge {...badge()} dot={working()} />
          <If when={status().enabled}>
            <Rich
              tone="muted"
              text={t('web.tailscale.device', { hostname: status().hostname })}
            />
          </If>
        </View>
        <If when={status().enabled}>
          <Button
            label={
              working() || status().state === 'needs-login'
                ? t('web.tailscale.cancelConnection')
                : t('web.tailscale.disconnect')
            }
            loading={busy()}
            onPress={() => {
              closeWindow();
              key.set('');
              props.disconnect();
            }}
          />
        </If>
      </View>

      <If when={!status().available}>
        <Note tone="warning" title={t('web.tailscale.notInstalled.title')}>
          <Rich
            text={t('web.tailscale.notInstalled.body', {
              command: 'pnpm tailscale:build',
            })}
          />
        </Note>
      </If>
      <If when={status().state === 'starting'}>
        <Words tone="muted">{t('web.tailscale.startingBody')}</Words>
      </If>
      <If when={status().state === 'needs-login' && method() === 'account'}>
        <Note tone="info" title={t('web.tailscale.login.title')}>
          <Words>{t('web.tailscale.login.body')}</Words>
          <If
            when={status().loginUrl}
            else={<Words>{t('web.tailscale.login.preparing')}</Words>}
          >
            {(url) => link(t('web.tailscale.login.continue'), url())}
          </If>
        </Note>
      </If>
      <If when={status().state === 'needs-approval'}>
        <Note tone="info" title={t('web.tailscale.approval.title')}>
          <Rich
            text={t('web.tailscale.approval.body', {
              hostname: status().hostname,
            })}
          />
          {link(t('web.tailscale.approval.openDevices'), DEVICES_PAGE)}
        </Note>
      </If>
      <If when={status().state === 'preparing-https'}>
        <Note tone="info" title={t('web.tailscale.preparing.title')}>
          <Words>{t('web.tailscale.preparing.body')}</Words>
        </Note>
      </If>
      <If when={status().state === 'error' && status().available}>
        <Note
          tone={grave(status()) ? 'danger' : 'warning'}
          title={problemTitle(status())}
        >
          <Words>{props.problem()}</Words>
          <If
            when={status().problem === 'rate-limited' ? status().retryAt : null}
          >
            {(at) => (
              <Rich
                text={t('web.tailscale.retry.next', { when: retryText(at()) })}
              />
            )}
          </If>
          <If
            when={
              status().magicDns !== null || status().httpsCertificates !== null
            }
          >
            <View
              class="gap-2"
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no fieldset; the role is its group.
              role="group"
              accessibilityLabel={t('web.tailscale.dns.tableLabel')}
            >
              <DnsSetting name="MagicDNS" on={status().magicDns} />
              <DnsSetting
                name={t('web.tailscale.dns.httpsCertificates')}
                on={status().httpsCertificates}
              />
            </View>
          </If>
          <If when={needsDnsSettings(status())}>
            {link(t('web.tailscale.dns.openSettings'), DNS_PAGE)}
          </If>
        </Note>
      </If>
      <If when={status().state === 'connected' ? status().origin : null}>
        {(origin) => (
          <View class="items-start gap-2.5">
            <Words strong>{t('web.tailscale.address.title')}</Words>
            <TextLink
              label={origin()}
              onPress={() => props.openPage(origin())}
            />
            <Words tone="muted">{t('web.tailscale.address.hint')}</Words>
            <View class="flex-row flex-wrap gap-3">
              {props.copy ? (
                <Button
                  label={t('web.tailscale.address.copy')}
                  icon={copied() === origin() ? IconCheck : IconCopy}
                  onPress={() => {
                    const address = untracked(origin);
                    void props.copy?.(address).then((done) => {
                      if (done) copied.set(address);
                    });
                  }}
                />
              ) : null}
              <Button
                kind="tint"
                label={t('web.tailscale.address.open')}
                icon={IconExternalLink}
                onPress={() => props.openPage(untracked(origin))}
              />
            </View>
          </View>
        )}
      </If>

      <If when={canSignIn(status()) || step() !== null}>
        <View class="gap-5 py-1">
          <If when={!status().enabled}>
            <TextField
              label={t('web.tailscale.deviceName.label')}
              description={t('web.tailscale.deviceName.description')}
              kind="code"
              value={name()}
              onChange={typedName.set}
              maxLength={MAX_HOSTNAME}
              disabled={busy()}
              error={
                isHostname(name())
                  ? undefined
                  : t('web.tailscale.deviceName.invalid')
              }
              onSubmit={() => void submit()}
            />
          </If>
          <If when={canSignIn(status())}>
            <Methods
              value={method()}
              disabled={busy()}
              onChange={(next) => {
                // The same again must not close the window of a sign-in.
                if (next === untracked(method)) return;
                closeWindow();
                key.set('');
                method.set(next);
              }}
            />
          </If>
          <If when={withKey()}>
            <View class="gap-1.5">
              <Words strong>{t('web.tailscale.method.authKey')}</Words>
              <Rich
                size="sm"
                tone="muted"
                text={t('web.tailscale.authKey.description')}
                links={{ link: () => props.openPage(KEYS_PAGE) }}
              />
              <TextField
                label={t('web.tailscale.method.authKey')}
                labelHidden
                kind="secret"
                revealable
                placeholder="tskey-auth-…"
                value={key()}
                onChange={key.set}
                maxLength={MAX_AUTH_KEY}
                disabled={busy()}
                error={
                  typedKey() && !isAuthKey(typedKey())
                    ? t('web.tailscale.authKey.invalid')
                    : undefined
                }
                onSubmit={() => void submit()}
              />
            </View>
          </If>
          <If when={step()}>
            {(now) => (
              <View class="flex-row">
                <Button
                  kind="primary"
                  label={
                    now() === 'connect'
                      ? t('web.tailscale.connect')
                      : t('web.tailscale.reconnect')
                  }
                  loading={busy()}
                  disabled={!ready()}
                  onPress={() => void submit()}
                />
              </View>
            )}
          </If>
        </View>
      </If>

      <View class="border-t border-hairline pt-4">
        <Words tone="muted">{t('web.tailscale.footer')}</Words>
      </View>
    </GroupCard>
  );
}
