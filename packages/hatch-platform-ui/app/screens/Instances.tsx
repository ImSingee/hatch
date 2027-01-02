/**
 * The instance picker (capability `instances`): the screens
 * of an engine the host started, signed out, from its built-in copy. The
 * user adds an instance by its address (the host checks that it is a
 * Hatch instance before it saves it), signs in to one through the native
 * sign-in the Mobile app uses (the host's device login, approved in the
 * browser), switches to one they are signed in to, and removes one.
 *
 * The host keeps the instances and their sessions; this engine never sees
 * a token. Once the host switches, it stops this engine.
 */
import { Text as BaseText, View, cleanup } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Button,
  Card,
  Each,
  IconExternalLink,
  IconLogin,
  IconPlus,
  IconServer,
  IconTrash,
  If,
  List,
  ListItem,
  NavStack,
  Page,
  Skeleton,
  Stack,
  Text,
  TextField,
  Toast,
  createNavStack,
  signal,
} from '@hatch/ui';
import { deskPhone, PhonePageContext } from '@hatch/ui/surfaces';
import { instanceLabel, typedAddress } from '../core/instances';
import type { HostApi, HostInstances } from '../host/api';
import type {
  InstancesListResponse,
  SavedInstance,
  SignInAttempt,
} from '../host/contract';
import { errorText, isCancelled } from './context';
import { createInstanceList } from './instances-state';
import type { InstanceList } from './instances-state';
import { createSignIn } from './sign-in-state';
import type { Note } from './sign-in-state';
import { Wordmark } from './Wordmark';

type Route =
  | { name: 'list' }
  | { name: 'add' }
  | { name: 'signIn'; origin: string };

function noteText(note: Note, label: string): { title: string; body: string } {
  switch (note) {
    case 'cancelled':
      return {
        title: t('instances.cancelledTitle'),
        body: t('instances.cancelledBody'),
      };
    case 'denied':
      return {
        title: t('instances.deniedTitle'),
        body: t('instances.deniedBody', { instance: label }),
      };
    case 'expired':
      return {
        title: t('instances.expiredTitle'),
        body: t('instances.expiredBody'),
      };
    case 'too_new':
      return {
        title: t('instances.tooNewTitle'),
        body: t('instances.tooNewBody', { instance: label }),
      };
    case 'too_old':
      return {
        title: t('instances.tooOldTitle'),
        body: t('instances.tooOldBody', { instance: label }),
      };
    case 'unreachable':
      return {
        title: t('instances.unreachableTitle'),
        body: t('instances.unreachableBody', { instance: label }),
      };
    case 'refused':
      return {
        title: t('instances.refusedTitle'),
        body: t('instances.refusedBody', { instance: label }),
      };
    case 'other_origin':
      return {
        title: t('instances.otherOriginTitle'),
        body: t('instances.otherOriginBody', { instance: label }),
      };
    default:
      return {
        title: t('instances.failedTitle'),
        body: t('instances.failedBody'),
      };
  }
}

/** A problem to show: what went wrong, and what to try, if anything. */
type Shown = { title: string; body: string; hint?: string };

/** A problem, in a card the page keeps until the user tries again. */
function Problem(props: Shown) {
  return (
    <Card padding="sm">
      <Stack gap="xs">
        <Text size="sm" weight="strong" tone="danger">
          {props.title}
        </Text>
        <Text size="sm" tone="muted">
          {props.body}
        </Text>
        {props.hint ? (
          <Text size="sm" tone="muted">
            {props.hint}
          </Text>
        ) : null}
      </Stack>
    </Card>
  );
}

export function Instances(props: { host: HostApi; instances: HostInstances }) {
  const { instances } = props;
  const list = createInstanceList(instances);
  cleanup(list.dispose);
  const nav = createNavStack<Route>([{ name: 'list' }]);

  /** The first read ended. Only then is it known which page comes first, so
   * none shows before; the host answers at once, from its own list. */
  const ready = signal(false);

  const showFirst = (read: InstancesListResponse) => {
    const current = read.instances.find(
      (instance) => instance.origin === read.current,
    );
    // Nothing saved yet: the address comes first. A session that ended
    // there: sign in again, over the list.
    if (read.instances.length === 0) nav.setRoutes([{ name: 'add' }]);
    else if (current?.expired)
      nav.push({ name: 'signIn', origin: current.origin });
  };

  /** Reads the list again; the first list read also picks the first page. */
  const reads = { first: true };
  const load = async () => {
    const read = await list.load();
    if (read && reads.first) {
      reads.first = false;
      showFirst(read);
    }
    ready.set(true);
  };
  void load();

  const find = (origin: string) =>
    list.saved()?.instances.find((instance) => instance.origin === origin) ??
    null;

  /** Saved: the sign-in page takes the address page's place, over the
   * list. One saved before with a session needs no sign-in. */
  const added = (instance: SavedInstance) => {
    void load();
    nav.setRoutes(
      instance.user && !instance.expired
        ? [{ name: 'list' }]
        : [{ name: 'list' }, { name: 'signIn', origin: instance.origin }],
    );
  };

  return (
    <If when={ready()}>
      <NavStack stack={nav}>
        {(route) => {
          switch (route.name) {
            case 'add':
              return <AddInstance instances={instances} onAdded={added} />;
            case 'signIn':
              return (
                <SignIn
                  host={props.host}
                  instances={instances}
                  origin={route.origin}
                  saved={() => find(route.origin)}
                  onGone={() => {
                    void load();
                    nav.popToRoot();
                  }}
                />
              );
            default:
              return (
                <InstanceList
                  list={list}
                  reload={load}
                  open={(route) => nav.push(route)}
                />
              );
          }
        }}
      </NavStack>
    </If>
  );
}

function InstanceList(props: {
  list: InstanceList;
  reload: () => Promise<void>;
  open: (route: Route) => void;
}) {
  const { list } = props;

  const select = async (instance: SavedInstance) => {
    const outcome = await list.select(instance);
    switch (outcome.kind) {
      case 'signIn':
        props.open({ name: 'signIn', origin: instance.origin });
        return;
      case 'notSwitched':
        if (outcome.message)
          Toast.error(t('instances.switchFailed'), outcome.message);
        else Toast.error(t('instances.switchFailed'));
        return;
      case 'failed':
        if (!isCancelled(outcome.error))
          Toast.error(t('instances.switchFailed'), errorText(outcome.error));
        return;
      default:
        return;
    }
  };

  const remove = async (instance: SavedInstance) => {
    const label = instanceLabel(instance.origin);
    const sure = await AlertDialog.confirm({
      title: t('instances.removeTitle', { instance: label }),
      description: instance.user
        ? t('instances.removeSignedInDescription')
        : t('instances.removeDescription'),
      confirmLabel: t('instances.remove'),
      destructive: true,
    });
    if (!sure) return;
    const outcome = await list.remove(instance.origin);
    if (outcome.kind === 'failed' && !isCancelled(outcome.error))
      Toast.error(t('instances.removeFailed'), errorText(outcome.error));
  };

  const subtitle = (instance: SavedInstance) =>
    instance.expired
      ? t('instances.sessionEnded')
      : instance.user
        ? instance.user.name || instance.user.email || instance.user.id
        : t('instances.notSignedIn');

  return (
    <Page title={t('instances.title')} width="narrow">
      <Stack gap="lg" align="stretch">
        <Text tone="muted">{t('instances.description')}</Text>
        <If when={list.failed()}>
          {(error) => (
            <Stack gap="sm" align="stretch">
              <Problem
                title={t('instances.listFailed')}
                body={errorText(error())}
              />
              <Button
                label={t('app.retry')}
                onPress={() => void props.reload()}
              />
            </Stack>
          )}
        </If>
        <List
          items={list.saved()?.instances ?? []}
          loading={list.saved() === null && !list.failed()}
          getKey={(instance) => instance.origin}
          renderItem={(instance) => (
            <ListItem
              icon={IconServer}
              title={instanceLabel(instance().origin)}
              description={subtitle(instance())}
              badge={
                instance().origin === list.saved()?.current
                  ? { label: t('instances.current'), tone: 'accent' }
                  : undefined
              }
              disabled={list.waits(instance().origin)}
              onPress={() => void select(instance())}
              swipeActions={[
                {
                  label: t('instances.remove'),
                  icon: IconTrash,
                  destructive: true,
                  // Not the instance the host is switching to, nor one
                  // removed already.
                  disabled: !list.removable(instance().origin),
                  onPress: () => void remove(instance()),
                },
              ]}
              menu={[
                ...(instance().user && !instance().expired
                  ? []
                  : [
                      {
                        label: t('instances.signIn'),
                        icon: IconLogin,
                        onSelect: () =>
                          props.open({
                            name: 'signIn',
                            origin: instance().origin,
                          }),
                      },
                    ]),
                {
                  label: t('instances.remove'),
                  icon: IconTrash,
                  destructive: true,
                  disabled: !list.removable(instance().origin),
                  onSelect: () => void remove(instance()),
                },
              ]}
            />
          )}
        />
        <Button
          label={t('instances.add')}
          icon={IconPlus}
          onPress={() => props.open({ name: 'add' })}
        />
      </Stack>
    </Page>
  );
}

/** The top of the pages that connect a phone to an instance: what Hatch is,
 * and where in its three steps the user is. */
function Welcome(props: { step: number }) {
  const steps = [
    () => t('instances.step.address'),
    () => t('instances.step.approve'),
    () => t('instances.step.done'),
  ];
  return (
    <View class="gap-6 px-1 pt-6">
      <Wordmark />
      <View class="gap-2.5">
        <BaseText
          // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
          role="header"
          accessibilityLevel={1}
          maxFontSizeMultiplier={1.6}
          class="text-ios-large-title font-heading text-foreground"
        >
          {t('instances.welcome.title')}
        </BaseText>
        <BaseText class="text-body-lg font-body text-muted-foreground">
          {t('instances.welcome.lead')}
        </BaseText>
      </View>
      <View class="gap-2.5">
        <Each of={steps}>
          {(step, index) => {
            const now = () => index() === props.step;
            return (
              <View class="flex-row items-center gap-3">
                <View
                  class={`size-6 items-center justify-center rounded-full ${now() ? 'bg-primary' : 'bg-surface-hover'}`}
                >
                  <BaseText
                    maxFontSizeMultiplier={1.2}
                    class={`text-ios-caption font-label ${now() ? 'text-primary-foreground' : 'text-muted-foreground'}`}
                  >
                    {String(index() + 1)}
                  </BaseText>
                </View>
                <BaseText
                  class={`min-w-0 flex-1 text-control ${now() ? 'font-label text-foreground' : 'font-body text-muted-foreground'}`}
                >
                  {step()()}
                </BaseText>
              </View>
            );
          }}
        </Each>
      </View>
    </View>
  );
}

function AddInstance(props: {
  instances: HostInstances;
  onAdded: (instance: SavedInstance) => void;
}) {
  const address = signal('');
  /** Why the typed address is refused, if it is. */
  const invalid = signal<'invalid' | 'insecure' | null>(null);
  const checking = signal(false);
  const problem = signal<Shown | null>(null);
  let alive = true;
  cleanup(() => {
    alive = false;
  });

  const submit = async () => {
    if (checking()) return;
    problem.set(null);
    const typed = typedAddress(address());
    if (typed.kind !== 'origin') {
      invalid.set(typed.kind);
      return;
    }
    invalid.set(null);
    const { origin } = typed;
    const label = instanceLabel(origin);
    // `localhost:3000` reads as HTTPS; a dev instance there serves HTTP.
    const withHint = (shown: Shown): Shown =>
      typed.schemeAssumed && typed.loopback
        ? {
            ...shown,
            hint: t('instances.tryHttp', {
              address: origin.replace(/^https:/, 'http:'),
            }),
          }
        : shown;
    checking.set(true);
    try {
      // The host checks that it answers as a Hatch instance, then saves it.
      const answer = await props.instances.add(origin);
      if (!alive) return;
      if ('error' in answer) {
        switch (answer.error.code) {
          case 'invalid_origin':
            // A host may take plain HTTP on no address at all.
            invalid.set(origin.startsWith('http:') ? 'insecure' : 'invalid');
            break;
          case 'unreachable':
            problem.set(withHint(noteText('unreachable', label)));
            break;
          case 'not_hatch':
            problem.set(
              withHint({
                title: t('instances.notHatchTitle'),
                body: t('instances.notHatchBody', { instance: label }),
              }),
            );
            break;
          default:
            problem.set({
              title: t('instances.addFailed'),
              body: answer.error.message || t('instances.failedBody'),
            });
        }
        return;
      }
      props.onAdded(answer.instance);
    } catch (error) {
      if (alive && !isCancelled(error))
        problem.set({
          title: t('instances.addFailed'),
          body: errorText(error),
        });
    } finally {
      if (alive) checking.set(false);
    }
  };

  return (
    <PhonePageContext.Provider value={{ plain: true }}>
      <Page
        title={t('instances.addTitle')}
        width="narrow"
        hideTitle={deskPhone}
      >
        <Stack gap={deskPhone ? 'xl' : 'lg'} align="stretch">
          {deskPhone ? (
            <Welcome step={0} />
          ) : (
            <Text tone="muted">{t('instances.addDescription')}</Text>
          )}
          <TextField
            label={t('instances.address')}
            kind="url"
            placeholder="https://hatch.example.com"
            value={address()}
            onChange={(value) => {
              address.set(value);
              invalid.set(null);
            }}
            onSubmit={() => void submit()}
            error={
              invalid() === 'insecure'
                ? t('instances.insecureAddress')
                : invalid() === 'invalid'
                  ? t('instances.invalidAddress')
                  : undefined
            }
            disabled={checking()}
          />
          <If when={problem()}>
            {(shown) => (
              <Problem
                title={shown().title}
                body={shown().body}
                hint={shown().hint}
              />
            )}
          </If>
          <Button
            label={t('instances.continue')}
            kind="primary"
            size={deskPhone ? 'lg' : undefined}
            loading={checking()}
            disabled={address().trim() === ''}
            onPress={() => void submit()}
          />
        </Stack>
      </Page>
    </PhonePageContext.Provider>
  );
}

export function SignIn(props: {
  host: HostApi;
  instances: HostInstances;
  origin: string;
  /** The page's title; "Sign in" without one. */
  title?: string;
  saved: () => SavedInstance | null;
  onGone: () => void;
}) {
  const { host, origin } = props;
  const label = instanceLabel(origin);
  const signIn = createSignIn(props.instances, origin);
  // Leaving the page gives the sign-in up.
  cleanup(signIn.dispose);
  const { phase, waiting } = signIn;

  const openPage = (attempt: SignInAttempt) =>
    void host.openUrl(attempt.verificationUrl).catch((error) => {
      if (!isCancelled(error))
        Toast.error(t('instances.pageNotOpened'), errorText(error));
    });

  const begin = async () => {
    const started = await signIn.begin();
    if (started === 'gone') {
      Toast.error(t('instances.gone', { instance: label }));
      props.onGone();
    } else if (started)
      // The approval happens in the browser, where passkeys, password
      // managers and a session the user already has all work.
      openPage(started);
  };
  const cancel = signIn.cancel;

  const note = () => {
    const now = phase();
    if (now.kind === 'idle' && now.note) return noteText(now.note, label);
    return null;
  };

  return (
    <PhonePageContext.Provider value={{ plain: true }}>
      <Page
        title={props.title ?? t('instances.signInTitle')}
        width="narrow"
        hideTitle={deskPhone && props.title === undefined}
      >
        <Stack gap="lg" align="stretch">
          {deskPhone && props.title === undefined ? (
            <Welcome step={phase().kind === 'signedIn' ? 2 : 1} />
          ) : null}
          <Stack gap="xs">
            <Text size="lg" weight="strong">
              {label}
            </Text>
            <Text tone="muted">{t('instances.signInDescription')}</Text>
          </Stack>
          <If
            when={
              phase().kind === 'idle' &&
              note() === null &&
              props.saved()?.expired === true
            }
          >
            <Problem
              title={t('instances.sessionEndedTitle')}
              body={t('instances.sessionEndedBody', { instance: label })}
            />
          </If>
          <If when={note()}>
            {(shown) => <Problem title={shown().title} body={shown().body} />}
          </If>
          <If when={waiting()}>
            {(attempt) => (
              <Card title={t('instances.codeTitle')} padding="md">
                <Stack gap="md" align="stretch">
                  {deskPhone ? (
                    <View selectable>
                      <BaseText class="text-ios-large-title font-mono font-label tracking-widest text-foreground">
                        {attempt().userCode}
                      </BaseText>
                    </View>
                  ) : (
                    <Text size="lg" weight="bold" mono selectable>
                      {attempt().userCode}
                    </Text>
                  )}
                  <Text size="sm" tone="muted">
                    {t('instances.codeDescription')}
                  </Text>
                  <Button
                    label={t('instances.reopen')}
                    icon={IconExternalLink}
                    onPress={() => openPage(attempt())}
                  />
                  <Button label={t('instances.cancel')} onPress={cancel} />
                </Stack>
              </Card>
            )}
          </If>
          <If when={phase().kind === 'signedIn'}>
            <Stack gap="sm" align="stretch">
              <Text weight="strong">
                {t('instances.signedIn', { instance: label })}
              </Text>
              <Skeleton />
            </Stack>
          </If>
          <If when={phase().kind === 'idle' || phase().kind === 'starting'}>
            <Button
              label={t('instances.signInWithBrowser')}
              kind="primary"
              size={deskPhone ? 'lg' : undefined}
              icon={IconLogin}
              loading={phase().kind === 'starting'}
              onPress={() => void begin()}
            />
          </If>
          <If when={phase().kind === 'idle' && note() !== null}>
            <Text size="sm" tone="muted">
              {t('instances.tryAgain')}
            </Text>
          </If>
        </Stack>
      </Page>
    </PhonePageContext.Provider>
  );
}

/** The signed-out screen of an engine that is not the picker, on a host
 * that has one (`instances.choose`): the way to it. */
export function ChooseInstance(props: { choose: () => Promise<boolean> }) {
  const busy = signal(false);
  const go = async () => {
    if (busy()) return;
    busy.set(true);
    try {
      if (!(await props.choose())) Toast.error(t('instances.chooseFailed'));
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(t('instances.chooseFailed'), errorText(error));
    } finally {
      busy.set(false);
    }
  };
  return (
    <Page title={t('app.signedOutTitle')} width="narrow">
      <Stack gap="lg" align="stretch">
        <Text tone="muted">{t('instances.signedOutDescription')}</Text>
        <Button
          label={t('instances.choose')}
          kind="primary"
          icon={IconServer}
          loading={busy()}
          onPress={() => void go()}
        />
      </Stack>
    </Page>
  );
}
