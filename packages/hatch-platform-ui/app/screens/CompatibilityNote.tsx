import { t } from 'nsh/i18n';
import { Button, Card, If, Row, Stack, Text } from '@hatch/ui';
import type { Compatibility } from '../core/app-manage';

/** Why the App's version does not run on this platform, or soon may not. */
export function CompatibilityNote(props: {
  of: () => Compatibility;
  onAgent: () => void;
}) {
  const kind = () => {
    const { supported, isLatest, version, latest } = props.of();
    if (version > latest) return 'platform';
    if (!supported) return 'app';
    return isLatest ? null : 'available';
  };
  const words = () => {
    const { version, latest, minimum } = props.of();
    switch (kind()) {
      case 'platform':
        return {
          title: t('appDetails.compatibility.platformTitle'),
          text: t('appDetails.compatibility.platform', { version, latest }),
        };
      case 'app':
        return {
          title: t('appDetails.compatibility.appTitle'),
          text: t('appDetails.compatibility.app', { version, minimum }),
        };
      default:
        return {
          title: t('appDetails.compatibility.availableTitle'),
          text: t('appDetails.compatibility.available', { version, latest }),
        };
    }
  };
  return (
    <If when={kind() !== null}>
      <Card padding="md">
        <Row gap="sm" justify="between" wrap>
          <Stack gap="xs" grow>
            <Text
              weight="strong"
              tone={kind() === 'available' ? undefined : 'danger'}
            >
              {words().title}
            </Text>
            <Text size="sm">{words().text}</Text>
          </Stack>
          <If when={kind() !== 'platform'}>
            <Button
              label={t('appDetails.compatibility.agent')}
              onPress={props.onAgent}
            />
          </If>
        </Row>
      </Card>
    </If>
  );
}
