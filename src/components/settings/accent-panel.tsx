import { Alert, Stack, Text } from '@mantine/core';
import { IconInfoCircle } from '@tabler/icons-react';
import {
  useMutation,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query';
import { useI18n } from '~i18n';
import { themeQueryOptions } from '~queries/theme';
import { setThemeAccentFn } from '~server/theme';
import type { AccentName } from '~ui/theme';
import { AccentOptions } from './accent-options';

/** Choose the user's accent; their theme follows once it is saved. */
export function AccentPanel({ userId }: { userId: string }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const { data: theme } = useSuspenseQuery(themeQueryOptions(userId));
  const save = useMutation({
    mutationFn: (accent: AccentName | null) =>
      setThemeAccentFn({ data: accent }),
    onSuccess: (saved) =>
      queryClient.setQueryData(themeQueryOptions(saved.userId).queryKey, saved),
  });
  const selected = save.isPending ? save.variables : theme.accent;
  const ownPrimary = theme.theme.primary;
  // A custom theme whose own primary the chosen accent hides.
  const overridden =
    theme.accentOverridesPrimary && theme.theme.source === 'custom'
      ? theme.theme
      : null;
  return (
    <div>
      <Stack gap="sm">
        <Stack gap={2}>
          <Text fw={700} id="accent-label">
            {t('appearance.accent.title')}
          </Text>
          <Text size="sm" c="dimmed">
            {t('appearance.accent.description')}
          </Text>
        </Stack>
        {overridden ? (
          <Alert
            variant="light"
            color="gray"
            icon={<IconInfoCircle size={18} aria-hidden />}
          >
            {t('appearance.accent.overrides', { name: overridden.name })}
          </Alert>
        ) : null}
        <AccentOptions
          group="accent"
          labelledBy="accent-label"
          accents={theme.accents}
          none={{ label: t('appearance.accent.theme'), color: ownPrimary }}
          selected={selected}
          disabled={save.isPending}
          onChoose={save.mutate}
        />
      </Stack>
    </div>
  );
}
