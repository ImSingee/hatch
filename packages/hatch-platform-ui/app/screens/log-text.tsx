/** A log: a long one in part, the whole of it to copy. */
import { locale } from 'nsh';
import { t } from 'nsh/i18n';
import { Button, If, Row, Stack } from '@hatch/ui';
import { StepText } from '@hatch/ui/surfaces';
import { boundedText } from '../core/steps';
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
  const shown = () => boundedText(props.text);
  return (
    <Stack gap="sm" align="stretch">
      <StepText
        label={props.label}
        text={props.text === '' ? (props.empty ?? '') : shown().start}
        muted={props.text === ''}
        gap={
          shown().hidden > 0
            ? t('chat.step.hidden', {
                count: new Intl.NumberFormat(locale()).format(shown().hidden),
              })
            : undefined
        }
        end={shown().end}
        follow={props.follow}
      />
      <If when={copy !== null && props.text !== ''}>
        <Row>
          <Button
            size="sm"
            label={t('appDeployments.copyLog')}
            onPress={() => copy?.(props.text)}
          />
        </Row>
      </If>
    </Stack>
  );
}
