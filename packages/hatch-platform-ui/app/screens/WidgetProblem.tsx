/**
 * Why a Desk widget is not showing, with a way to try again, in the room a
 * widget card has: a card one row tall still shows the button, which a
 * compact `EmptyState` leaves out.
 */
import { t } from 'nsh/i18n';
import { Button, Stack, Text } from '@hatch/ui';

export function WidgetProblem(props: {
  title: string;
  description?: string;
  onRetry?: () => void;
}) {
  return (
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
