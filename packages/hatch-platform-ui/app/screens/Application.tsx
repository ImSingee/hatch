/**
 * The application of one App on this computer, in the App's details: made,
 * opened, made again and removed by the host (`standalone`). Only where the
 * host makes them: the macOS app.
 */
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  IconArrowUpRight,
  IconDeviceDesktop,
  IconRefresh,
  IconTrash,
  List,
  ListItem,
  Section,
  Toast,
  signal,
} from '@hatch/ui';
import type { AppSummary } from '../core/apps';
import type { HostStandalone } from '../host/api';
import type { StandaloneError } from '../host/contract';
import { errorText } from './context';

/** What the host said, in the UI's words; its message is for its log. */
function reason(error: StandaloneError): string | undefined {
  switch (error.code) {
    case 'running':
      return t('application.running');
    case 'not_writable':
      return t('application.notWritable');
    case 'not_signed':
      return t('application.notSigned');
    case 'not_deployed':
      return t('application.notDeployed');
    case 'not_found':
      return t('error.notFound');
    case 'package_unavailable':
      return t('error.network');
    default:
      return undefined;
  }
}

type Busy = 'create' | 'remove' | null;

/** An App as far as it is known: nothing but its id when it is gone, or the
 * instance does not answer. */
type Known = Pick<AppSummary, 'id'> & Partial<AppSummary>;

/** The application of the App `app` names now. */
function application(host: HostStandalone, app: () => Known) {
  /** `null` until the host said. */
  const made = signal<boolean | null>(null);
  const busy = signal<Busy>(null);

  const read = () =>
    host.made(app().id).then(
      (now) => made.set(now),
      (error) =>
        console.warn(`platform-ui: no word of an application: ${error}`),
    );
  void read();

  /** One thing at a time; what the host did shows even when it failed
   * half way. */
  const run = async (what: Busy, failed: string, work: () => Promise<void>) => {
    if (busy()) return;
    busy.set(what);
    try {
      await work();
    } catch (error) {
      Toast.error(failed, errorText(error));
    }
    await read();
    busy.set(null);
  };

  return {
    made,
    busy,
    create: () =>
      run('create', t('application.createFailed'), async () => {
        const { id, name = '' } = app();
        const before = made();
        const answer = await host.create(id);
        if ('error' in answer)
          Toast.error(t('application.createFailed'), reason(answer.error));
        else if (before) Toast.success(t('application.updated'));
        else
          Toast.show({
            title: t('application.created', { name }),
            tone: 'success',
            action: { label: t('apps.open'), onPress: () => void open() },
          });
      }),
    open: () => open(),
    remove: async () => {
      const { id, name } = app();
      const sure = await AlertDialog.confirm({
        title: name
          ? t('application.removeTitle', { name })
          : t('application.removeUnnamedTitle'),
        description: t('application.removeConfirm'),
        confirmLabel: t('application.removeAction'),
        cancelLabel: t('application.cancel'),
        destructive: true,
      });
      if (!sure) return;
      await run('remove', t('application.removeFailed'), async () => {
        const answer = await host.remove(id);
        if ('error' in answer)
          Toast.error(t('application.removeFailed'), reason(answer.error));
        else if (answer.signedOut) Toast.success(t('application.removed'));
        else
          Toast.show({
            title: t('application.removed'),
            description: t('application.stillSignedIn'),
            tone: 'warning',
            duration: 15,
          });
      });
    },
  };

  async function open() {
    const opened = await host.open(app().id).catch(() => false);
    if (opened) return;
    Toast.error(t('application.openFailed'));
    await read();
  }
}

export function ApplicationSection(props: {
  host: HostStandalone;
  app: Known;
}) {
  const own = application(props.host, () => props.app);
  /** Only an App that opens gets one; one made before can still go. */
  const opens = () =>
    props.app.live === true &&
    props.app.runtime !== null &&
    props.app.status !== 'archived';
  return (
    <>
      {own.made() === true || (own.made() === false && opens()) ? (
        <Section title={t('application.title')}>
          {own.made() ? (
            <List>
              <ListItem
                icon={IconArrowUpRight}
                title={t('application.open')}
                description={
                  props.app.name
                    ? t('application.openDescription', { name: props.app.name })
                    : undefined
                }
                disabled={own.busy() !== null}
                onPress={() => void own.open()}
              />
              {opens() ? (
                <ListItem
                  icon={IconRefresh}
                  title={
                    own.busy() === 'create'
                      ? t('application.creating')
                      : t('application.again')
                  }
                  description={t('application.againDescription')}
                  disabled={own.busy() !== null}
                  onPress={() => void own.create()}
                />
              ) : null}
              <ListItem
                icon={IconTrash}
                title={
                  own.busy() === 'remove'
                    ? t('application.removing')
                    : t('application.remove')
                }
                description={
                  props.app.name
                    ? t('application.removeDescription')
                    : undefined
                }
                disabled={own.busy() !== null}
                onPress={() => void own.remove()}
              />
            </List>
          ) : (
            <List>
              <ListItem
                icon={IconDeviceDesktop}
                title={
                  own.busy()
                    ? t('application.creating')
                    : t('application.create')
                }
                description={t('application.createDescription', {
                  name: props.app.name ?? '',
                })}
                disabled={own.busy() !== null}
                onPress={() => void own.create()}
              />
            </List>
          )}
        </Section>
      ) : null}
    </>
  );
}
