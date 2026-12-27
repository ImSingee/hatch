/**
 * Settings, Appearance: the user's accent and theme, which every client and
 * their Apps draw, and the library of themes. The web's page of the same
 * address, but for the language, which Me shows itself, and the names in the
 * dock, which only the web's React Desk has.
 */
import { t } from 'nsh/i18n';
import { If, Page, Section, Skeleton, Stack, Text, Toast } from '@hatch/ui';
import { errorText, isCancelled } from './context';
import type { Ctx } from './context';
import { RetryNote } from './RetryNote';
import { ThemeLibrary } from './theme-library';
import { SwatchList, accentOption } from './theme-parts';
import type { ThemeState } from './theme-state';

export function Appearance(props: { ctx: Ctx; theme: ThemeState }) {
  const { theme } = props;
  const failed = () => theme.failed() !== null && !theme.asked();
  // Outlives the page: a failure shows wherever the user went.
  const save = (change: { theme: string } | { accent: string }) =>
    void theme.save(change).catch((error) => {
      if (!isCancelled(error))
        Toast.error(t('appearance.saveFailed'), errorText(error));
    });
  return (
    <Page title={t('appearance.title')} width="narrow">
      <Stack gap="xl" align="stretch">
        <Section
          title={t('appearance.accent')}
          description={t('appearance.accentDescription')}
        >
          <Stack gap="md" align="stretch">
            <If when={failed()}>
              <RetryNote
                title={t('appearance.readFailed')}
                description={errorText(theme.failed())}
                onRetry={() => void theme.refresh()}
              />
            </If>
            <If
              when={theme.value()}
              else={
                <If when={!failed()}>
                  <Skeleton />
                </If>
              }
            >
              {(settings) => (
                <>
                  <SwatchList
                    options={[
                      ...settings().accents.map(accentOption),
                      {
                        value: '',
                        title: t('appearance.themeColour'),
                        color: settings().theme?.primary ?? '#000000',
                      },
                    ]}
                    chosen={settings().accent}
                    disabled={theme.saving()}
                    onPick={(accent) => save({ accent })}
                  />
                  <If
                    when={
                      settings().accentOverridesPrimary &&
                      settings().theme?.source === 'custom'
                    }
                  >
                    <Text size="sm" tone="muted">
                      {t('appearance.accentOverrides', {
                        name: settings().theme?.name ?? '',
                      })}
                    </Text>
                  </If>
                </>
              )}
            </If>
          </Stack>
        </Section>
        <ThemeLibrary
          ctx={props.ctx}
          theme={theme}
          onPick={(id) => save({ theme: id })}
        />
      </Stack>
    </Page>
  );
}
