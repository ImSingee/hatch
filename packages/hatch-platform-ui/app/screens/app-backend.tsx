/** An App's backend, what it may reach, its database and its files, on its
 * management page. */
import { signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Button,
  Card,
  IconTrash,
  If,
  List,
  ListItem,
  Row,
  Section,
  Stack,
  Text,
  Toast,
} from '@hatch/ui';
import type { AppManage, NetworkAccess } from '../core/app-manage';
import { AskText } from './AskText';
import {
  BackendButtons,
  BackendFacts,
  createBackendActions,
} from './backend-parts';
import { errorText } from './context';
import type { ManagedApp } from './managed-app';
import { createRead } from './read';
import { ReadPart } from './ReadPart';

/** A backend starts on a request, and again by itself, with no event that
 * says so. */
const READ_AGAIN_MS = 2000;

type Backend = NonNullable<AppManage['backend']>;

export function AppBackendPart(props: {
  managed: ManagedApp;
  app: () => AppManage;
  backend: () => Backend;
}) {
  const { ctx } = props.managed;
  const { id } = untracked(props.app);
  const read = createRead(ctx, (stop) => ctx.instance.backends(stop), {
    every: () => READ_AGAIN_MS,
  });
  const actions = createBackendActions(ctx, read.follow);
  return (
    <ReadPart
      title={t('appDetails.backend.title')}
      description={
        props.backend().mode === 'long-running'
          ? t('appDetails.backend.longRunning')
          : t('appDetails.backend.serverless')
      }
      read={read}
      failedTitle={t('appDetails.backend.loadFailed')}
    >
      {(all) => (
        <Stack gap="lg" align="stretch">
          <If
            when={all().find((one) => one.id === id)}
            else={
              <Text tone="muted">{t('appDetails.backend.notDeployed')}</Text>
            }
          >
            {(backend) => (
              <>
                <BackendButtons backend={backend} actions={actions} />
                <BackendFacts backend={backend} />
              </>
            )}
          </If>
          <Access backend={props.backend} />
        </Stack>
      )}
    </ReadPart>
  );
}

const networkText = (network: NetworkAccess) =>
  network.mode === 'blocked'
    ? t('appDetails.network.blocked')
    : network.mode === 'restricted'
      ? t('appDetails.network.restricted')
      : network.undeclared
        ? t('appDetails.network.undeclared')
        : t('appDetails.network.unrestricted');

/** The network and the permissions the live deployment declares. */
function Access(props: { backend: () => Backend }) {
  const network = () => props.backend().network;
  const permissions = () => props.backend().permissions;
  return (
    <>
      <Stack gap="xs">
        <Text weight="strong">{t('appDetails.network.title')}</Text>
        <If
          when={network()}
          else={<Text tone="muted">{t('appDetails.backend.notDeployed')}</Text>}
        >
          {(access) => (
            <>
              <Text>{networkText(access())}</Text>
              <If when={access().destinations.length > 0}>
                <Text mono size="sm" selectable>
                  {access().destinations.join('\n')}
                </Text>
              </If>
              <Text size="sm" tone="muted">
                {t('appDetails.network.coverage')}
              </Text>
            </>
          )}
        </If>
      </Stack>
      <Stack gap="xs" align="stretch">
        <Text weight="strong">{t('appDetails.permissions.title')}</Text>
        <If
          when={permissions()}
          else={<Text tone="muted">{t('appDetails.backend.notDeployed')}</Text>}
        >
          {(access) => (
            <If
              when={access().flags.length > 0}
              else={
                <Text tone="muted">{t('appDetails.permissions.none')}</Text>
              }
            >
              <Text mono size="sm" selectable>
                {access().flags.join('\n')}
              </Text>
              <If when={access().hostAccess}>
                <Card padding="md">
                  <Stack gap="xs">
                    <Text weight="strong" tone="danger">
                      {t('appDetails.permissions.host')}
                    </Text>
                    <Text size="sm">
                      {t('appDetails.permissions.hostDescription')}
                    </Text>
                  </Stack>
                </Card>
              </If>
            </If>
          )}
        </If>
      </Stack>
    </>
  );
}

/** The App's database; one its live version does not use can be deleted. */
export function AppDatabasePart(props: {
  managed: ManagedApp;
  app: () => AppManage;
}) {
  const { requests, changed } = props.managed;
  const { app } = props;
  const database = () => app().database;
  const deleting = signal(false);
  const remove = async () => {
    // Also after a failure: it may have been deleted elsewhere.
    await requests.removeDatabase(untracked(app).id).finally(changed);
    Toast.success(t('appDetails.database.deleted'));
  };
  return (
    <Section title={t('appDetails.database.title')}>
      <Stack gap="md" align="stretch">
        <List>
          <ListItem
            title={database().name ?? t('appDetails.database.none')}
            description={
              !database().on
                ? t('appDetails.database.kept')
                : database().name
                  ? t('appDetails.database.own')
                  : t('appDetails.database.comes')
            }
            wrap
            badge={
              database().on
                ? { label: t('appDetails.on'), tone: 'success', dot: true }
                : { label: t('appDetails.off'), tone: 'neutral', dot: true }
            }
          />
        </List>
        <If when={!database().on && database().name !== null}>
          <Row>
            <Button
              label={t('appDetails.database.delete')}
              icon={IconTrash}
              kind="danger-tint"
              onPress={() => deleting.set(true)}
            />
          </Row>
        </If>
      </Stack>
      <AskText
        open={deleting()}
        onClose={() => deleting.set(false)}
        title={t('appDetails.database.deleteTitle')}
        description={t('appDetails.database.deleteDescription', {
          name: app().name,
        })}
        label={t('appDetails.typeName', { name: app().name })}
        hint={t('appDetails.database.again')}
        ready={(text) => text === app().name.trim()}
        action={t('appDetails.database.delete')}
        destructive
        onAnswer={remove}
        failure={errorText}
      />
    </Section>
  );
}

export function AppStoragePart() {
  return (
    <Section title={t('appDetails.storage.title')}>
      <Text>{t('appDetails.storage.description')}</Text>
    </Section>
  );
}
