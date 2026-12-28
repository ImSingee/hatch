/** The documents an App publishes for those who call it, and a page for each. */
import { untracked } from 'nsh';
import { t } from 'nsh/i18n';
import { EmptyState, IconFileText, If, List, ListItem } from '@hatch/ui';
import { docsRequests } from '../core/app-docs';
import { AppCommand } from './app-command';
import type { PartPageProps } from './AppPart';
import { LivePage, liveValue } from './live-page';
import { createRead } from './read';

export function AppDocs(props: PartPageProps) {
  const { ctx, appId, open } = props;
  const docs = createRead(ctx, docsRequests(ctx.instance, appId).docs);
  return (
    <LivePage
      icon={IconFileText}
      title={t('appDocs.title')}
      description={t('appDocs.description')}
      read={docs}
      failedTitle={t('appDocs.loadFailed')}
    >
      {(shown) => (
        <If
          when={shown().length > 0}
          else={<EmptyState icon={IconFileText} title={t('appDocs.none')} />}
        >
          <List
            items={shown()}
            getKey={(doc) => doc.id}
            renderItem={(doc) => (
              <ListItem
                icon={IconFileText}
                title={doc().title}
                description={doc().description ?? undefined}
                wrap
                onPress={() => open('docs', doc().id)}
              />
            )}
          />
        </If>
      )}
    </LivePage>
  );
}

export function AppDocument(props: PartPageProps & { item: string }) {
  const { ctx, appId, slug } = props;
  const docId = untracked(() => props.item);
  const doc = createRead(ctx, (stop) =>
    docsRequests(ctx.instance, appId).doc(docId, stop),
  );
  return (
    <LivePage
      icon={IconFileText}
      title={liveValue(doc)?.title ?? t('appDocs.title')}
      description={liveValue(doc)?.description ?? undefined}
      read={doc}
      failedTitle={t('appDocs.documentFailed')}
    >
      {(shown) => (
        <>
          <props.Markdown ctx={ctx} text={shown().content} />
          <AppCommand
            ctx={ctx}
            command={`hatch app docs get ${slug} ${docId}`}
          />
        </>
      )}
    </LivePage>
  );
}
