/** The documents an App publishes for those who call it, and a page for each. */
import { untracked } from 'nsh';
import { t } from 'nsh/i18n';
import { EmptyState, IconFileText, If, List, ListItem } from '@hatch/ui';
import { docsRequests } from '../core/app-docs';
import { AppCommand } from './app-command';
import { AppMarkdown } from './app-markdown';
import type { PartPageProps } from './AppPart';
import { createRead } from './read';
import { ReadPage } from './ReadPage';

export function AppDocs(props: PartPageProps) {
  const { ctx, appId, open } = props;
  const docs = createRead(ctx, docsRequests(ctx.instance, appId).docs);
  return (
    <ReadPage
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
    </ReadPage>
  );
}

export function AppDocument(props: PartPageProps & { item: string }) {
  const { ctx, appId, slug } = props;
  const docId = untracked(() => props.item);
  const doc = createRead(ctx, (stop) =>
    docsRequests(ctx.instance, appId).doc(docId, stop),
  );
  return (
    <ReadPage
      title={doc.value()?.title ?? t('appDocs.title')}
      description={doc.value()?.description ?? undefined}
      read={doc}
      failedTitle={t('appDocs.documentFailed')}
    >
      {(shown) => (
        <>
          <AppMarkdown ctx={ctx} text={shown().content} />
          <AppCommand
            ctx={ctx}
            command={`hatch app docs get ${slug} ${docId}`}
          />
        </>
      )}
    </ReadPage>
  );
}
