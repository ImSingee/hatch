import { View } from 'nsh';
import { t } from 'nsh/i18n';
import { Button, Card, Row, Text } from '@hatch/ui';

/** A read that failed over what is still shown (an older read, or the
 * rest of the page): what failed, why, and Retry. */
export function RetryNote(props: {
  title: string;
  description: string;
  onRetry: () => void;
}) {
  return (
    <Card padding="sm">
      <Row gap="sm" justify="between" wrap>
        {/* The words take what the button leaves and wrap; too narrow for
            them, the button goes under. */}
        <View class="min-w-48 flex-1">
          <Text size="sm" weight="strong">
            {props.title}
          </Text>
          <Text size="sm" tone="muted">
            {props.description}
          </Text>
        </View>
        <Button size="sm" label={t('app.retry')} onPress={props.onRetry} />
      </Row>
    </Card>
  );
}
