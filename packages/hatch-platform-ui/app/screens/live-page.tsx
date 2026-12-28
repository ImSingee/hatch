/** A page of what an App's live version says of itself. */
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import { EmptyState, If } from '@hatch/ui';
import type { IconData } from '@hatch/ui';
import type { NothingLive } from '../core/app-docs';
import type { Read } from './read';
import { ReadPage } from './ReadPage';

/** `ReadPage`, which says why there is nothing where the App has no live
 * version, or one without an API: asking again would not change it. */
export function LivePage<T extends object>(props: {
  title: string;
  description?: string;
  read: Read<T | NothingLive>;
  failedTitle: string;
  icon: IconData;
  children: (value: () => T) => JSX.Element;
}) {
  return (
    <ReadPage
      title={props.title}
      description={props.description}
      read={props.read}
      failedTitle={props.failedTitle}
    >
      {(answer) => {
        const live = () => {
          const now = answer();
          return typeof now === 'string' ? null : now;
        };
        return (
          <If
            when={live()}
            else={
              <EmptyState
                icon={props.icon}
                title={
                  answer() === 'noApi' ? t('appApi.none') : t('appDocs.notLive')
                }
              />
            }
          >
            {(shown) => props.children(shown)}
          </If>
        );
      }}
    </ReadPage>
  );
}

/** What was read, or `null` where there is nothing. */
export const liveValue = <T extends object>(
  read: Read<T | NothingLive>,
): T | null => {
  const now = read.value();
  return typeof now === 'string' ? null : now;
};
