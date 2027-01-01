/**
 * Settings, Appearance: the user's accent and theme, which every client and
 * their Apps draw, and the library of themes. The web's page of the same
 * address; the names in the Dock only matter on a desk, and elsewhere Me shows
 * the language itself.
 */
import { View, signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import { If, Skeleton, Stack, Switch, Text, Toast } from '@hatch/ui';
import { LANGUAGES } from '../core/account';
import type { Language, ThemeChange } from '../core/account';
import { errorText, isCancelled } from './context';
import type { Ctx } from './context';
import { LANGUAGE_NAMES } from './language-names';
import type { LanguageState } from './language-state';
import { OnDesk } from './OnDesk';
import { DeskModeContext } from './desk-mode';
import { GroupCard, Segments } from './desk/kit';
import { Words } from './desk/parts';
import {
  CardHeading,
  SettingsPageFrame,
  SettingsSection,
} from './desk/settings';
import { AccentOptions } from './desk/theme-options';
import { RetryNote } from './RetryNote';
import { ThemeLibrary } from './theme-library';
import { SwatchList, accentOption } from './theme-parts';
import type { ThemeState } from './theme-state';

export function Appearance(props: {
  ctx: Ctx;
  theme: ThemeState;
  language: LanguageState;
}) {
  const { theme } = props;
  const windows = DeskModeContext();
  const failed = () => theme.failed() !== null && !theme.asked();
  // Outlives the page: a failure shows wherever the user went.
  const save = (change: ThemeChange) =>
    void theme.save(change).catch((error) => {
      if (!isCancelled(error))
        Toast.error(t('appearance.saveFailed'), errorText(error));
    });
  const accent = () => (
    <SettingsSection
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
              <OnDesk
                desk={() => (
                  <AccentOptions
                    label={t('appearance.accent')}
                    accents={settings().accents}
                    none={{
                      label: t('web.appearance.accent.theme'),
                      color: settings().theme?.primary ?? '#000000',
                    }}
                    chosen={settings().accent}
                    disabled={theme.saving()}
                    onChoose={(accent) => save({ accent })}
                  />
                )}
                else={() => (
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
                )}
              />
            </>
          )}
        </If>
      </Stack>
    </SettingsSection>
  );
  const library = () => (
    <ThemeLibrary
      ctx={props.ctx}
      theme={theme}
      onPick={(id) => save({ theme: id })}
    />
  );
  return (
    <SettingsPageFrame
      title={t('appearance.title')}
      description={windows() ? t('web.appearance.description') : undefined}
    >
      <OnDesk
        desk={() => (
          <>
            {library()}
            {accent()}
            <If when={theme.value()}>
              {(settings) => (
                <SettingLine
                  title={t('web.appearance.dockLabels.title')}
                  description={t('web.appearance.dockLabels.description')}
                >
                  <Switch
                    label={t('web.appearance.dockLabels.title')}
                    labelHidden
                    checked={settings().dockLabels}
                    disabled={theme.saving()}
                    onChange={(dockLabels) => save({ dockLabels })}
                  />
                </SettingLine>
              )}
            </If>
            <LanguageLine language={props.language} />
          </>
        )}
        else={() => (
          <Stack gap="xl" align="stretch">
            {accent()}
            {library()}
          </Stack>
        )}
      />
    </SettingsPageFrame>
  );
}

/** A card of one thing to set, its control at the end. */
function SettingLine(props: {
  title: string;
  description: string;
  /** Under the description. */
  note?: string;
  children?: JSX.Element;
}) {
  return (
    <GroupCard padded>
      <View class="flex-row flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
        <View class="min-w-0 flex-1" style={{ flexBasis: 240 }}>
          <CardHeading title={props.title} description={props.description} />
          <If when={props.note}>
            <Words tone="muted">{props.note}</Words>
          </If>
        </View>
        {props.children}
      </View>
    </GroupCard>
  );
}

function LanguageLine(props: { language: LanguageState }) {
  const { language } = props;
  const saving = signal<Language | null>(null);
  const pick = async (next: Language) => {
    if (untracked(saving)) return;
    saving.set(next);
    try {
      await language.set(next);
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(t('web.appearance.language.saveFailed'));
    } finally {
      saving.set(null);
    }
  };
  return (
    <SettingLine
      title={t('web.appearance.language.title')}
      description={t('web.appearance.language.description')}
      note={
        language.language() === null && !saving()
          ? t('web.appearance.language.notSaved')
          : undefined
      }
    >
      <Segments<Language | ''>
        label={t('web.appearance.language.title')}
        value={saving() ?? language.language() ?? ''}
        onChange={(next) => {
          if (next) void pick(next);
        }}
        items={LANGUAGES.map((id) => ({ id, label: LANGUAGE_NAMES[id] }))}
      />
    </SettingLine>
  );
}
