/** The RPC API an App offers and the documents it publishes, as groups of
 * its page. */
import { View, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Badge,
  Each,
  IconButton,
  IconCopy,
  If,
  Skeleton,
  Tooltip,
} from '@hatch/ui';
import { docsRequests, shortName } from '../../../core/app-docs';
import type {
  ApiField,
  ApiMethod,
  ApiReference,
  ApiService,
} from '../../../core/app-docs';
import { createRead } from '../../read';
import type { Screens } from '../../screens';
import { Group, GroupCard, Segments } from '../kit';
import {
  CliCommand,
  Code,
  PartHeading,
  Table,
  Unfold,
  Words,
  copierOf,
} from '../parts';
import { Failure } from './data';
import type { SectionProps } from './shared';

type DocsProps = SectionProps & { Markdown: Screens['AppMarkdown'] };

function Fields(props: {
  of: DocsProps;
  title: string;
  fields: readonly ApiField[] | undefined;
}) {
  return (
    <>
      <Words size="xs" strong>
        {props.title}
      </Words>
      <If when={props.fields}>
        {(fields) => (
          <If
            when={fields().length > 0}
            else={
              <Words size="xs" tone="muted">
                {t('web.api.noFields')}
              </Words>
            }
          >
            <Table
              label={props.title}
              rows={fields()}
              rowKey={(field) => field.name}
              columns={[{ key: 'name' }, { key: 'type', grow: 2.4 }]}
              cell={(field, column) =>
                column === 'name' ? (
                  <Words size="xs" strong mono>
                    {field().name}
                  </Words>
                ) : (
                  <View class="gap-0.5 self-stretch">
                    <View class="flex-row flex-wrap items-center gap-1">
                      <Words size="xs" tone="muted" mono>
                        {field().type}
                      </Words>
                      <If when={field().optional}>
                        <Badge label={t('web.api.optional')} />
                      </If>
                      <If when={field().oneof}>
                        {(name) => (
                          <Badge label={t('web.api.oneof', { name: name() })} />
                        )}
                      </If>
                      <If when={field().deprecated}>
                        <Badge tone="danger" label={t('web.api.deprecated')} />
                      </If>
                    </View>
                    <If when={field().description}>
                      {(text) => (
                        <props.of.Markdown ctx={props.of.ctx} text={text()} />
                      )}
                    </If>
                  </View>
                )
              }
            />
          </If>
        )}
      </If>
    </>
  );
}

function MethodMarks(props: { method: () => ApiMethod }) {
  const { method } = props;
  return (
    <>
      <If when={method().deprecated}>
        <Badge tone="danger" label={t('web.api.deprecated')} />
      </If>
      <If when={method().repeatable}>
        {(why) => (
          <Tooltip label={t('web.api.safeToRetry')}>
            <Badge
              tone="success"
              label={
                why() === 'no_side_effects'
                  ? t('web.api.noSideEffects')
                  : t('web.api.idempotent')
              }
            />
          </Tooltip>
        )}
      </If>
    </>
  );
}

function Message(props: { name: string; streams: boolean }) {
  return (
    <>
      <If when={props.streams}>
        <Badge tone="info" label={t('web.api.stream')} />
      </If>
      <Words size="xs" tone="muted" mono cut>
        {shortName(props.name)}
      </Words>
    </>
  );
}

function Service(props: {
  of: DocsProps;
  service: () => ApiService;
  api: () => ApiReference;
}) {
  const { service, api } = props;
  const row = (method: () => ApiMethod) => {
    const details = () => method().description !== null || api().messages;
    return (
      <View class="-mt-px gap-1.5 border-t border-hairline px-3 py-1.5">
        <If
          when={details()}
          else={
            <View class="min-h-6 flex-row flex-wrap items-center gap-1.5">
              <Words strong mono>
                {method().name}
              </Words>
              <MethodMarks method={method} />
              <Words size="xs" tone="muted" mono>
                {`${shortName(method().input)} → ${shortName(method().output)}`}
              </Words>
            </View>
          }
        >
          <Unfold
            label={method().name}
            mono
            strong
            name={(open) =>
              open
                ? t('web.api.hideMethod', { name: method().name })
                : t('web.api.showMethod', { name: method().name })
            }
            aside={
              <View class="min-w-0 flex-1 flex-row items-center justify-between gap-2">
                <View class="flex-row gap-1.5">
                  <MethodMarks method={method} />
                </View>
                <View class="min-w-0 shrink flex-row items-center gap-1.5">
                  <Message
                    name={method().input}
                    streams={method().streams.input}
                  />
                  <Words size="xs" tone="muted">
                    →
                  </Words>
                  <Message
                    name={method().output}
                    streams={method().streams.output}
                  />
                </View>
              </View>
            }
          >
            {() => (
              <View class="gap-2.5 pb-1 pl-5">
                <If when={method().description}>
                  {(text) => (
                    <props.of.Markdown ctx={props.of.ctx} text={text()} />
                  )}
                </If>
                <If when={api().messages}>
                  {(messages) => (
                    <>
                      <Fields
                        of={props.of}
                        title={t('web.api.request', { type: method().input })}
                        fields={messages().get(method().input)}
                      />
                      <Fields
                        of={props.of}
                        title={t('web.api.response', { type: method().output })}
                        fields={messages().get(method().output)}
                      />
                    </>
                  )}
                </If>
              </View>
            )}
          </Unfold>
        </If>
      </View>
    );
  };
  return (
    <View class="gap-1.5">
      <PartHeading
        title={service().name}
        mono
        meta={
          <Words size="xs" tone="muted">
            {service().methods.length === 1
              ? t('web.api.methods.one', { count: 1 })
              : t('web.api.methods.other', { count: service().methods.length })}
          </Words>
        }
      />
      <If when={service().description}>
        {(text) => <props.of.Markdown ctx={props.of.ctx} text={text()} />}
      </If>
      <If
        when={service().methods.length > 0}
        else={
          <Words size="xs" tone="muted">
            {t('web.api.noMethods')}
          </Words>
        }
      >
        <View class="overflow-hidden rounded-(--radius-md) border border-hairline">
          <Each of={service().methods} key={(method) => method.name}>
            {row}
          </Each>
        </View>
      </If>
    </View>
  );
}

export function ApiGroup(props: DocsProps) {
  const { ctx, app } = props;
  const read = createRead(
    ctx,
    docsRequests(ctx.instance, untracked(app).id).api,
  );
  props.managed.also(() => void read.follow());
  const copy = copierOf(ctx, () => t('web.api.protoCopied'));
  const api = () => {
    const now = read.value();
    return typeof now === 'string' ? null : now;
  };
  return (
    <Group title={t('web.api.title')}>
      <GroupCard padded>
        <If when={read.failed()}>
          {(error) => (
            <Failure
              error={error()}
              asked={read.asked()}
              retry={() => void read.refresh()}
            />
          )}
        </If>
        <If
          when={read.value()}
          else={
            <If when={!read.failed()}>
              <Skeleton lines={3} />
            </If>
          }
        >
          {(now) => (
            <If
              when={(api()?.services.length ?? 0) > 0 ? api() : null}
              else={
                <Words tone="muted">
                  {now() === 'notLive'
                    ? t('web.api.notDeployed')
                    : t('web.api.noServices')}
                </Words>
              }
            >
              {(shown) => (
                <View class="gap-4.5">
                  <View class="gap-1">
                    <Words tone="muted">{t('web.api.servicesIntro')}</Words>
                    <CliCommand
                      ctx={ctx}
                      command={`hatch app docs rpc ${app().slug}`}
                    />
                    <If when={shown().messages === null}>
                      <Words size="xs" tone="muted">
                        {t('web.api.incomplete')}
                      </Words>
                    </If>
                  </View>
                  <Each of={shown().services} key={(service) => service.name}>
                    {(service) => (
                      <Service of={props} service={service} api={shown} />
                    )}
                  </Each>
                  <If when={shown().files.length > 0}>
                    <View class="gap-1.5">
                      <PartHeading title={t('web.api.protoSource')} />
                      <Each of={shown().files} key={(file) => file.path}>
                        {(file) => (
                          <Unfold
                            label={file().path}
                            mono
                            name={(open) =>
                              open
                                ? t('web.api.hideFile', { path: file().path })
                                : t('web.api.showFile', { path: file().path })
                            }
                            aside={
                              copy ? (
                                <IconButton
                                  size="sm"
                                  icon={IconCopy}
                                  label={t('web.api.copyFile', {
                                    path: file().path,
                                  })}
                                  onPress={() => copy(untracked(file).content)}
                                />
                              ) : undefined
                            }
                          >
                            {() => <Code text={file().content} tall={480} />}
                          </Unfold>
                        )}
                      </Each>
                    </View>
                  </If>
                </View>
              )}
            </If>
          )}
        </If>
      </GroupCard>
    </Group>
  );
}

export function DocsGroup(props: DocsProps & { item?: string }) {
  const { ctx, app } = props;
  const requests = docsRequests(ctx.instance, untracked(app).id);
  const read = createRead(ctx, requests.docs);
  props.managed.also(() => void read.follow());
  const docs = () => {
    const now = read.value();
    return typeof now === 'string' || now === null ? [] : now;
  };
  const picked = signal<string | null>(untracked(() => props.item) ?? null);
  const active = () => docs().find(({ id }) => id === picked()) ?? docs()[0];
  const body = (id: string) => {
    const doc = createRead(ctx, (stop) => requests.doc(id, stop));
    props.managed.also(() => void doc.follow());
    const content = () => {
      const now = doc.value();
      return typeof now === 'string' || now === null ? null : now.content;
    };
    return (
      <If
        when={content()}
        else={
          <If
            when={doc.failed() ?? typeof doc.value() === 'string'}
            else={<Skeleton lines={4} />}
          >
            <Words tone="danger">{t('web.appDocs.loadFailed')}</Words>
          </If>
        }
      >
        {(text) => <props.Markdown ctx={ctx} text={text()} />}
      </If>
    );
  };
  return (
    <If when={active()}>
      {(doc) => (
        <Group
          title={t('web.appDocs.title')}
          meta={
            docs().length === 1
              ? t('web.appDocs.published.one', { count: 1 })
              : t('web.appDocs.published.other', { count: docs().length })
          }
          note={t('web.appDocs.note')}
        >
          <GroupCard padded>
            <Segments
              label={t('web.appDocs.selector')}
              value={doc().id}
              onChange={(id) => picked.set(id)}
              items={docs().map(({ id, title }) => ({ id, label: title }))}
            />
            <View class="gap-1">
              <If when={doc().description}>
                {(text) => <Words tone="muted">{text()}</Words>}
              </If>
              <CliCommand
                ctx={ctx}
                command={`hatch app docs get ${app().slug} ${doc().id}`}
              />
            </View>
            <Each of={[doc().id]} key={(id) => id}>
              {(id) => untracked(() => body(id()))}
            </Each>
          </GroupCard>
        </Group>
      )}
    </If>
  );
}
