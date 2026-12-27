import type { JSX } from 'nsh';
import { If, Section, Skeleton, Stack } from '@hatch/ui';
import { errorText } from './context';
import type { Read } from './read';
import { RetryNote } from './RetryNote';

/**
 * One part of a page with a read of its own (`createRead`): placeholders until
 * it answers, and the failure with Retry, in place of the part or over its
 * last answer. The rest of the page does not wait for it.
 */
export function ReadPart<T>(props: {
  title: string;
  description?: string;
  actions?: JSX.Element;
  read: Read<T>;
  /** "Could not load the passkeys." */
  failedTitle: string;
  /** Made once; `value` follows the reads. */
  children: (value: () => T) => JSX.Element;
}) {
  const { read } = props;
  const failed = () => read.failed() !== null && !read.asked();
  return (
    <Section
      title={props.title}
      description={props.description}
      actions={props.actions}
    >
      <Stack gap="md" align="stretch">
        <If when={failed()}>
          <RetryNote
            title={props.failedTitle}
            description={errorText(read.failed())}
            onRetry={() => void read.refresh()}
          />
        </If>
        <If
          when={read.value() !== null}
          else={
            <If when={!failed()}>
              <Skeleton lines={2} />
            </If>
          }
        >
          {(_shown) => props.children(() => read.value() as T)}
        </If>
      </Stack>
    </Section>
  );
}
