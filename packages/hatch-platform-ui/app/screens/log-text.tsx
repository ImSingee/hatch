/** A log: a long one without its middle until the user asks for all of it,
 * and the whole of it to copy. */
import { signal } from 'nsh';
import { t } from 'nsh/i18n';
import { Button, If, Row, Stack } from '@hatch/ui';
import { StepText } from '@hatch/ui/surfaces';
import { createBounded } from './bounded-text';
import { copier } from './copy';
import type { Ctx } from './ctx';

export function LogText(props: {
  ctx: Ctx;
  label: string;
  text: string;
  /** Said when there is none. */
  empty?: string;
  /** It still grows. */
  follow?: boolean;
}) {
  const copy = copier(props.ctx.host);
  const all = signal(false);
  const { shown, gap, onEnd } = createBounded(() => props.text, all);
  return (
    <Stack gap="sm" align="stretch">
      <StepText
        label={props.label}
        text={props.text === '' ? (props.empty ?? '') : shown().start}
        muted={props.text === ''}
        gap={gap()}
        end={shown().end}
        follow={props.follow}
        onEnd={onEnd}
      />
      <If when={shown().hidden > 0 || (copy !== null && props.text !== '')}>
        <Row gap="sm" wrap>
          <If when={shown().hidden > 0}>
            <Button
              size="sm"
              label={t('tasks.showAll')}
              onPress={() => all.set(true)}
            />
          </If>
          <If when={copy !== null && props.text !== ''}>
            <Button
              size="sm"
              label={t('appDeployments.copyLog')}
              onPress={() => copy?.(props.text)}
            />
          </If>
        </Row>
      </If>
    </Stack>
  );
}
