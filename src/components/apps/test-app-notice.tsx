import { Alert, Text } from '@mantine/core';
import { IconFlask } from '@tabler/icons-react';
import { useI18n } from '~i18n';

/** What a test App is of, and when it is deleted. */
export function TestAppNotice({
  test,
}: {
  test: { source: { name: string }; expiresAt: string } | null;
}) {
  const { t, locale } = useI18n();
  if (!test) return null;
  return (
    <Alert
      color="gray"
      variant="light"
      icon={<IconFlask size={18} />}
      title={t('testApp.title')}
    >
      <Text size="sm">
        {t('testApp.body', {
          name: test.source.name,
          time: new Intl.DateTimeFormat(locale, {
            dateStyle: 'medium',
            timeStyle: 'short',
          }).format(new Date(test.expiresAt)),
        })}
      </Text>
    </Alert>
  );
}
