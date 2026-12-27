import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import {
  EmptyState,
  IconAlertTriangle,
  IconButton,
  IconRefresh,
  If,
  Page,
  Skeleton,
  Stack,
} from '@hatch/ui';
import type { PageWidth } from '@hatch/ui';
import { errorText } from './context';
import type { Read } from './read';
import { RetryNote } from './RetryNote';

/**
 * A page of what one read answers (`createRead`): placeholders until it
 * does, the failure with Retry when it does not, and a note over the last
 * answer when a later read failed.
 */
export function ReadPage<T>(props: {
  title: string;
  description?: string;
  width?: PageWidth;
  read: Read<T>;
  /** Buttons before the refresh button. */
  actions?: JSX.Element;
  /** "Could not load the backends." */
  failedTitle: string;
  /** Made once; `value` follows the reads. */
  children: (value: () => T) => JSX.Element;
}) {
  const { read } = props;
  const again = () => void read.refresh();
  return (
    <Page
      title={props.title}
      description={props.description}
      width={props.width ?? 'narrow'}
      onRefresh={read.refresh}
      actions={
        <>
          {props.actions}
          <IconButton
            icon={IconRefresh}
            label={t('app.refresh')}
            disabled={read.asked()}
            onPress={again}
          />
        </>
      }
    >
      <If
        when={read.value() !== null}
        else={
          <If
            when={read.failed() !== null && !read.asked()}
            else={
              <Stack gap="md">
                <Skeleton lines={3} />
                <Skeleton lines={3} />
              </Stack>
            }
          >
            <EmptyState
              icon={IconAlertTriangle}
              title={props.failedTitle}
              description={errorText(read.failed())}
              action={{ label: t('app.retry'), onPress: again }}
            />
          </If>
        }
      >
        {(_shown) => (
          <Stack gap="xl" align="stretch">
            <If when={read.failed() !== null}>
              <RetryNote
                title={t('app.refreshFailed')}
                description={errorText(read.failed())}
                onRetry={again}
              />
            </If>
            {props.children(() => read.value() as T)}
          </Stack>
        )}
      </If>
    </Page>
  );
}
