/** An App's backend, what it may reach, its databases and its files, on its
 * management page. */
import { signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Button,
  Card,
  IconTable,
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
import { changeErrorText } from './managed-app';
import type { ManagedApp } from './managed-app';
import { createRead } from './read';
import { ReadBody } from './ReadPart';

/** A backend starts on a request, and again by itself, with no event that
 * says so. */
const READ_AGAIN_MS = 2000;

type Backend = NonNullable<AppManage['backend']>;

export function AppBackendPart(props: {
  managed: ManagedApp;
  app: () => AppManage;
  backend: () => Backend;
}) {
  const archived = () => props.app().status === 'archived';
  return (
    <Section
      title={t('appDetails.backend.title')}
      description={
        props.backend().mode === 'long-running'
          ? t('appDetails.backend.longRunning')
          : t('appDetails.backend.serverless')
      }
    >
      <Stack gap="lg" align="stretch">
        <If
          when={props.app().compatibility !== null && !archived()}
          else={
            <Text tone="muted">
              {archived()
                ? t('appDetails.backend.archived')
                : t('appDetails.backend.notDeployed')}
            </Text>
          }
        >
          <Running managed={props.managed} app={props.app} />
        </If>
        <Access backend={props.backend} />
      </Stack>
    </Section>
  );
}

/** What the backend is doing. Only for an App that can run: the instance
 * refuses the others. */
function Running(props: { managed: ManagedApp; app: () => AppManage }) {
  const { ctx } = props.managed;
  const { id } = untracked(props.app);
  const read = createRead(ctx, (stop) => ctx.instance.backend(id, stop), {
    every: () => READ_AGAIN_MS,
  });
  const actions = createBackendActions(ctx, read.follow);
  return (
    <ReadBody read={read} failedTitle={t('appDetails.backend.loadFailed')}>
      {(backend) => (
        <Stack gap="lg" align="stretch">
          <BackendButtons backend={backend} actions={actions} />
          <BackendFacts backend={backend} />
        </Stack>
      )}
    </ReadBody>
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
        failure={changeErrorText}
      />
    </Section>
  );
}

/** The App's Data Tables, on a page of their own; those its live version does
 * not use cannot be read, only deleted. */
export function AppDataTablesPart(props: {
  managed: ManagedApp;
  app: () => AppManage;
  onOpen: () => void;
}) {
  const { requests, changed } = props.managed;
  const { app } = props;
  const deleting = signal(false);
  const remove = async () => {
    // Also after a failure: they may have been deleted elsewhere.
    await requests.removeDataTables(untracked(app).id).finally(changed);
    Toast.success(t('appDetails.dataTables.deleted'));
  };
  return (
    <Section title={t('appDetails.dataTables.title')}>
      <If
        when={!app().dataTables.on}
        else={
          <List>
            <ListItem
              icon={IconTable}
              title={t('appDetails.dataTables.open')}
              description={t('appDetails.dataTables.openDescription')}
              onPress={props.onOpen}
            />
          </List>
        }
      >
        <Stack gap="md" align="stretch">
          <List>
            <ListItem
              title={t('appDetails.dataTables.keptTitle')}
              description={t('appDetails.dataTables.kept')}
              wrap
              badge={{ label: t('appDetails.off'), tone: 'neutral', dot: true }}
            />
          </List>
          <Row>
            <Button
              label={t('appDetails.dataTables.delete')}
              icon={IconTrash}
              kind="danger-tint"
              onPress={() => deleting.set(true)}
            />
          </Row>
        </Stack>
      </If>
      <AskText
        open={deleting()}
        onClose={() => deleting.set(false)}
        title={t('appDetails.dataTables.deleteTitle')}
        description={t('appDetails.dataTables.deleteDescription', {
          name: app().name,
        })}
        label={t('appDetails.typeName', { name: app().name })}
        hint={t('appDetails.dataTables.again')}
        ready={(text) => text === app().name.trim()}
        action={t('appDetails.dataTables.delete')}
        destructive
        onAnswer={remove}
        failure={changeErrorText}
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
