import { Alert, Button, Stack, Text } from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { IconInfoCircle } from '@tabler/icons-react';
import { useId } from 'react';
import { authClient } from '~auth/client';
import {
  ACCENT_LABELS,
  AccentOptions,
} from '~components/settings/accent-options';
import { ThemeOption } from '~components/settings/theme-option';
import classes from '~components/settings/theme-option.module.css';
import { GroupBlock, GroupCard, Section } from '~components/page/page';
import { useErrorText, useI18n } from '~i18n';
import {
  appThemesQueryOptions,
  themeQueryOptions,
  themesQueryOptions,
} from '~queries/theme';
import {
  resetAppThemeFn,
  setAppThemeFn,
  type WebAppThemes,
  type WebTheme,
} from '~server/theme';
import type { ThemeEntry } from '~server/theme-settings';
import type { AccentName } from '~ui/theme';

/** The radio value of "follow the platform theme"; no theme id has a dot. */
const FOLLOW = 'platform.theme';

type Change = { theme?: string | null; accent?: AccentName | null };

/**
 * The theme one `native` App draws for the signed-in user: theirs (the
 * default), one of the library, and an accent of the App's own over either.
 */
export function AppThemeSection({ appId }: { appId: string }) {
  const { t } = useI18n();
  const userId = authClient.useSession().data?.user.id;
  return (
    <Section id="theme" title={t('appManage.section.theme')}>
      <GroupCard>
        {userId ? (
          <AppThemeSettings
            key={`${userId}:${appId}`}
            userId={userId}
            appId={appId}
          />
        ) : null}
      </GroupCard>
    </Section>
  );
}

function AppThemeSettings({
  userId,
  appId,
}: {
  userId: string;
  appId: string;
}) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const platform = useQuery(themeQueryOptions(userId));
  const library = useQuery(themesQueryOptions);
  const themes = useQuery(appThemesQueryOptions(userId));
  if (platform.data && library.data && themes.data)
    return (
      <AppThemeChoice
        appId={appId}
        platform={platform.data}
        library={library.data}
        themes={themes.data}
      />
    );
  const error = platform.error ?? library.error ?? themes.error;
  return (
    <GroupBlock>
      {error ? (
        <Text size="sm" c="red" role="alert">
          {errorText(error, 'error.generic')}
        </Text>
      ) : (
        <Text size="sm" c="dimmed">
          {t('common.loading')}
        </Text>
      )}
    </GroupBlock>
  );
}

function AppThemeChoice({
  appId,
  platform,
  library,
  themes,
}: {
  appId: string;
  platform: WebTheme;
  library: ThemeEntry[];
  themes: WebAppThemes;
}) {
  const { t } = useI18n();
  const id = useId();
  const queryClient = useQueryClient();
  const own = themes.apps.find((entry) => entry.app.id === appId);
  // Every failure is toasted, translated, by the app-wide mutation handler.
  const save = useMutation({
    mutationFn: (change: Change | 'reset') =>
      change === 'reset'
        ? resetAppThemeFn({ data: appId })
        : setAppThemeFn({ data: { appId, ...change } }),
    onSuccess: (saved) =>
      queryClient.setQueryData(
        appThemesQueryOptions(saved.userId).queryKey,
        saved,
      ),
  });
  const pending: Change = save.isPending
    ? save.variables === 'reset'
      ? { theme: null, accent: null }
      : save.variables
    : {};
  const theme =
    pending.theme === undefined
      ? (own?.chosenTheme?.id ?? null)
      : pending.theme;
  const accent =
    pending.accent === undefined ? (own?.chosenAccent ?? null) : pending.accent;
  const platformAccent = platform.accents.find(
    ({ name }) => name === platform.accent,
  );

  return (
    <>
      <GroupBlock>
        <Stack gap="sm">
          <Stack gap={2}>
            <Text fw={700} id={`${id}-theme`}>
              {t('appTheme.theme.title')}
            </Text>
            <Text size="sm" c="dimmed">
              {t('appTheme.theme.description')}
            </Text>
          </Stack>
          {own?.chosenTheme?.valid === false ? (
            <Alert
              variant="light"
              color="gray"
              icon={<IconInfoCircle size={18} aria-hidden />}
            >
              {t('appTheme.theme.invalid', { name: own.chosenTheme.name })}
            </Alert>
          ) : null}
          <div
            role="radiogroup"
            aria-labelledby={`${id}-theme`}
            className={classes.options}
          >
            <ThemeOption
              group={`${id}-theme`}
              value={FOLLOW}
              name={t('appTheme.theme.follow')}
              theme={platform.theme}
              checked={theme === null}
              disabled={save.isPending}
              onChoose={() => save.mutate({ theme: null })}
            />
            {library.map((entry) => (
              <ThemeOption
                key={entry.id}
                group={`${id}-theme`}
                value={entry.id}
                name={entry.name}
                theme={entry}
                checked={theme === entry.id}
                disabled={save.isPending || !entry.valid}
                onChoose={() => save.mutate({ theme: entry.id })}
              />
            ))}
          </div>
        </Stack>
      </GroupBlock>
      <GroupBlock>
        <Stack gap="sm">
          <Stack gap={2}>
            <Text fw={700} id={`${id}-accent`}>
              {t('appearance.accent.title')}
            </Text>
            <Text size="sm" c="dimmed">
              {t('appTheme.accent.description')}
            </Text>
          </Stack>
          {own?.chosenAccent && own.accent !== own.chosenAccent ? (
            <Alert
              variant="light"
              color="gray"
              icon={<IconInfoCircle size={18} aria-hidden />}
            >
              {t('appTheme.accent.notDrawn', {
                accent: t(ACCENT_LABELS[own.chosenAccent]),
                theme: own.theme.name,
              })}
            </Alert>
          ) : null}
          <AccentOptions
            group={`${id}-accent`}
            labelledBy={`${id}-accent`}
            accents={platform.accents}
            none={
              own?.chosenTheme?.valid
                ? {
                    label: t('appearance.accent.theme'),
                    color: own.theme.primary,
                  }
                : {
                    label: t('appTheme.accent.follow'),
                    color: platformAccent?.color ?? platform.theme.primary,
                  }
            }
            selected={accent}
            disabled={save.isPending}
            onChoose={(next) => save.mutate({ accent: next })}
          />
          {own ? (
            <div>
              <Button
                size="xs"
                variant="default"
                disabled={save.isPending}
                onClick={() => save.mutate('reset')}
              >
                {t('appTheme.reset')}
              </Button>
            </div>
          ) : null}
        </Stack>
      </GroupBlock>
    </>
  );
}
