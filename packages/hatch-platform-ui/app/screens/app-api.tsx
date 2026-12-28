/** The RPC API an App offers, from its proto: its services, a page for each
 * method with the fields it takes and answers, and the proto files. */
import { untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Badge,
  EmptyState,
  Each,
  IconCode,
  IconFileText,
  If,
  List,
  ListItem,
  Row,
  Section,
  Stack,
  Text,
} from '@hatch/ui';
import type { BadgeProps } from '@hatch/ui';
import { docsRequests, shortName } from '../core/app-docs';
import type { ApiField, ApiMethod, ApiReference } from '../core/app-docs';
import { AppCommand } from './app-command';
import type { PartPageProps } from './AppPart';
import { LivePage, liveValue } from './live-page';
import { LogText } from './log-text';
import { createRead } from './read';

/** What one page under the API is about: `Service/Method`, or a file. */
const FILE = 'file:';

const typeText = (name: string, streams: boolean) =>
  streams ? t('appApi.stream', { type: shortName(name) }) : shortName(name);

const callText = ({ input, output, streams }: ApiMethod) =>
  `${typeText(input, streams.input)} → ${typeText(output, streams.output)}`;

function methodBadge(method: ApiMethod): BadgeProps | undefined {
  if (method.deprecated)
    return { label: t('appApi.deprecated'), tone: 'danger' };
  switch (method.repeatable) {
    case 'no_side_effects':
      return { label: t('appApi.noSideEffects'), tone: 'success' };
    case 'idempotent':
      return { label: t('appApi.idempotent'), tone: 'success' };
    default:
      return undefined;
  }
}

export function AppApi(props: PartPageProps) {
  const { ctx, appId, slug, open } = props;
  const api = createRead(ctx, docsRequests(ctx.instance, appId).api);
  return (
    <LivePage
      icon={IconCode}
      title={t('appApi.title')}
      description={t('appApi.description')}
      read={api}
      failedTitle={t('appApi.loadFailed')}
    >
      {(shown) => (
        <>
          <If when={shown().messages === null}>
            <Text size="sm" tone="muted">
              {t('appApi.incomplete')}
            </Text>
          </If>
          <Each of={shown().services} key={(service) => service.name}>
            {(service) => (
              <Section title={service().name}>
                <Stack gap="md" align="stretch">
                  <If when={service().description}>
                    {(text) => <props.Markdown ctx={ctx} text={text()} />}
                  </If>
                  <List
                    items={service().methods}
                    getKey={(method) => method.name}
                    empty={t('appApi.noMethods')}
                    renderItem={(method) => (
                      <ListItem
                        title={method().name}
                        description={callText(method())}
                        wrap
                        badge={methodBadge(method())}
                        onPress={() =>
                          open('api', `${service().name}/${method().name}`)
                        }
                      />
                    )}
                  />
                </Stack>
              </Section>
            )}
          </Each>
          <If when={shown().files.length > 0}>
            <Section title={t('appApi.files')}>
              <List
                items={shown().files}
                getKey={(file) => file.path}
                renderItem={(file) => (
                  <ListItem
                    icon={IconFileText}
                    title={file().path}
                    onPress={() => open('api', `${FILE}${file().path}`)}
                  />
                )}
              />
            </Section>
          </If>
          <AppCommand ctx={ctx} command={`hatch app docs rpc ${slug}`} />
        </>
      )}
    </LivePage>
  );
}

export function AppApiItem(props: PartPageProps & { item: string }) {
  const { ctx, appId } = props;
  const item = untracked(() => props.item);
  const api = createRead(ctx, docsRequests(ctx.instance, appId).api);
  const path = item.startsWith(FILE) ? item.slice(FILE.length) : null;
  const file = () =>
    liveValue(api)?.files.find((one) => one.path === path) ?? null;
  const method = () => {
    const [service, name] = item.split('/');
    return (
      liveValue(api)
        ?.services.find((one) => one.name === service)
        ?.methods.find((one) => one.name === name) ?? null
    );
  };
  return (
    <LivePage
      icon={IconCode}
      title={path ?? item.slice(item.indexOf('/') + 1)}
      description={path === null ? item.slice(0, item.indexOf('/')) : undefined}
      read={api}
      failedTitle={t('appApi.loadFailed')}
    >
      {(shown) => (
        <If
          when={path === null ? method() : null}
          else={
            <If
              when={file()}
              else={<EmptyState icon={IconCode} title={t('appApi.gone')} />}
            >
              {(found) => (
                <LogText
                  ctx={ctx}
                  label={t('appApi.source')}
                  text={found().content}
                />
              )}
            </If>
          }
        >
          {(found) => (
            <MethodBody
              ctx={ctx}
              Markdown={props.Markdown}
              api={shown}
              method={found}
            />
          )}
        </If>
      )}
    </LivePage>
  );
}

function MethodBody(
  props: Pick<PartPageProps, 'ctx' | 'Markdown'> & {
    api: () => ApiReference;
    method: () => ApiMethod;
  },
) {
  const { ctx, api, method } = props;
  return (
    <>
      <If when={methodBadge(method())}>
        {(badge) => (
          <Row gap="sm" align="center" wrap>
            <Badge {...badge()} />
            <If when={method().repeatable !== null}>
              <Text size="sm" tone="muted">
                {t('appApi.safeToRetry')}
              </Text>
            </If>
          </Row>
        )}
      </If>
      <If when={method().description}>
        {(text) => <props.Markdown ctx={ctx} text={text()} />}
      </If>
      <If when={api().messages === null}>
        <Text size="sm" tone="muted">
          {t('appApi.fieldsUnknown')}
        </Text>
      </If>
      <Fields
        ctx={ctx}
        Markdown={props.Markdown}
        title={t('appApi.request', { type: method().input })}
        fields={api().messages?.get(method().input) ?? null}
      />
      <Fields
        ctx={ctx}
        Markdown={props.Markdown}
        title={t('appApi.response', { type: method().output })}
        fields={api().messages?.get(method().output) ?? null}
      />
    </>
  );
}

const fieldText = (field: ApiField) =>
  [
    field.type,
    field.optional ? t('appApi.optional') : null,
    field.oneof === null ? null : t('appApi.oneof', { name: field.oneof }),
  ]
    .filter(Boolean)
    .join(' · ');

/** `null`: a message of Google's, which the reference does not list, or of a
 * version whose fields were not kept. */
function Fields(
  props: Pick<PartPageProps, 'ctx' | 'Markdown'> & {
    title: string;
    fields: ApiField[] | null;
  },
) {
  return (
    <Section title={props.title}>
      <If when={props.fields}>
        {(fields) => (
          <If
            when={fields().length > 0}
            else={
              <Text size="sm" tone="muted">
                {t('appApi.noFields')}
              </Text>
            }
          >
            <Stack gap="lg" align="stretch">
              <Each of={fields()} key={(field) => field.name}>
                {(field) => (
                  <Stack gap="xs" align="stretch">
                    <Row gap="sm" align="center" wrap>
                      <Text weight="strong" selectable>
                        {field().name}
                      </Text>
                      <If when={field().deprecated}>
                        <Badge label={t('appApi.deprecated')} tone="danger" />
                      </If>
                    </Row>
                    <Text size="sm" tone="muted" selectable>
                      {fieldText(field())}
                    </Text>
                    <If when={field().description}>
                      {(text) => (
                        <props.Markdown ctx={props.ctx} text={text()} />
                      )}
                    </If>
                  </Stack>
                )}
              </Each>
            </Stack>
          </If>
        )}
      </If>
    </Section>
  );
}
