/**
 * Why a Desk widget is not showing, with a way to try again, in the room a
 * widget card has: a card one row tall still shows the button, which a
 * compact `EmptyState` leaves out.
 */
import { t } from 'nsh/i18n';
import { View } from 'nsh';
import {
  Button,
  Icon,
  IconAlertTriangle,
  IconRefresh,
  Stack,
  Text,
} from '@hatch/ui';
import { DeskModeContext } from './desk-mode';

export function WidgetProblem(props: {
  title: string;
  description?: string;
  onRetry?: () => void;
  /** The App it is of: on a desk a widget that failed is said so in one way,
   * whatever the reason. */
  app?: string;
}) {
  const windows = DeskModeContext();
  const failed = () => windows() && props.app !== undefined;
  return windows() ? (
    <View class="flex-1 items-center justify-center gap-1 self-stretch rounded-(--radius-lg) border-2 border-dashed border-hairline bg-muted px-3 py-2">
      <View class="size-7.5 items-center justify-center rounded-(--radius-sm) bg-danger-tint">
        <Icon icon={IconAlertTriangle} tone="danger" />
      </View>
      <Text align="center" weight="bold">
        {failed() ? t('web.dashboard.widget.errorTitle') : props.title}
      </Text>
      {failed() || props.description ? (
        <Text size="sm" tone="muted" align="center">
          {failed()
            ? t('web.dashboard.widget.errorBody', { app: props.app ?? '' })
            : (props.description ?? '')}
        </Text>
      ) : null}
      {props.onRetry ? (
        <Button
          label={t('web.common.tryAgain')}
          icon={IconRefresh}
          size="sm"
          onPress={props.onRetry}
        />
      ) : null}
    </View>
  ) : (
    <Stack gap="xs" align="center" justify="center" grow>
      <Text size="sm" tone="muted" align="center">
        {props.title}
      </Text>
      {props.description ? (
        <Text size="sm" tone="muted" align="center">
          {props.description}
        </Text>
      ) : null}
      {props.onRetry ? (
        <Button
          label={t('app.retry')}
          kind="subtle"
          size="sm"
          onPress={props.onRetry}
        />
      ) : null}
    </Stack>
  );
}
