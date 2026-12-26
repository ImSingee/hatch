/**
 * The theme of one App on its page, as the web's Manage page has it: the
 * same as Hatch, one of the library, and an accent of the App's own over
 * either. Only for Apps the host draws; one that draws its own pages takes
 * no theme.
 */
import { cleanup, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Button,
  IconPalette,
  If,
  List,
  ListItem,
  Section,
  Sheet,
  Skeleton,
  Stack,
  Text,
  Toast,
  signal,
} from '@hatch/ui';
import type {
  AppThemeChange,
  AppThemeSettings,
  ThemeChoice,
  ThemeSettings,
} from '../core/account';
import type { AppSummary } from '../core/apps';
import { UiError } from '../core/errors';
import { oneAtATime } from '../core/promises';
import type { Ctx } from './context';
import { errorText, isCancelled } from './context';
import { RetryNote } from './notification-parts';
import {
  SwatchList,
  accentName,
  accentOption,
  themeOption,
} from './theme-parts';

/** The row of "the same as Hatch"; no theme and no accent has this name. */
const FOLLOW = '';

export function AppThemeSection(props: { ctx: Ctx; app: AppSummary }) {
  const { ctx } = props;
  const appId = untracked(() => props.app.id);
  const controller = new AbortController();
  cleanup(() => controller.abort());
  const own = signal<AppThemeSettings | null>(null);
  const user = signal<ThemeSettings | null>(null);
  const library = signal<ThemeChoice[] | null>(null);
  const failed = signal<unknown>(null);
  const saving = signal(false);
  const open = signal(false);
  /** Counts saves: a read that began before one answers with the past. */
  const saves = signal(0);

  const read = oneAtATime(async () => {
    const since = untracked(saves);
    failed.set(null);
    try {
      const [theirs, hatch, themes] = await Promise.all([
        ctx.instance.appTheme(appId, controller.signal),
        ctx.instance.themeSettings(controller.signal),
        ctx.instance.themes(controller.signal),
      ]);
      if (since === untracked(saves)) own.set(theirs);
      user.set(hatch);
      library.set(themes);
    } catch (error) {
      if (!isCancelled(error)) failed.set(error);
    }
  });
  void read();
  cleanup(ctx.onPageLeft(() => void read()));

  const save = async (change: AppThemeChange) => {
    if (untracked(saving)) return;
    saving.set(true);
    try {
      const settings = await ctx.appThemes.change(appId, change);
      saves.set(untracked(saves) + 1);
      own.set(settings);
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(t('me.appearance.saveFailed'), errorText(error));
    } finally {
      saving.set(false);
    }
  };

  /** What the App draws, in words. */
  const summary = () => {
    const now = own();
    if (!now) return undefined;
    const parts = [
      now.chosenTheme?.name,
      now.chosenAccent ? accentName(now.chosenAccent) : null,
    ].filter(Boolean);
    return parts.length ? parts.join(' · ') : t('appDetails.theme.follow');
  };
  const themes = () => {
    const hatch = user()?.theme;
    return [
      {
        value: FOLLOW,
        title: t('appDetails.theme.follow'),
        description: hatch?.name,
        color: hatch?.primary ?? '#000000',
      },
      ...(library() ?? []).map(themeOption),
    ];
  };
  const accents = () => {
    const hatch = user();
    const theirs = own();
    return [
      theirs?.chosenTheme?.valid
        ? {
            value: FOLLOW,
            title: t('me.appearance.themeColour'),
            color: theirs.chosenTheme.primary,
          }
        : {
            value: FOLLOW,
            title: t('appDetails.theme.follow'),
            color:
              hatch?.accents.find((accent) => accent.name === hatch.accent)
                ?.color ??
              hatch?.theme?.primary ??
              '#000000',
          },
      ...(hatch?.accents ?? []).map(accentOption),
    ];
  };

  /** An instance older than the Apps' own themes. */
  const missing = () => {
    const error = failed();
    return error instanceof UiError && error.code === 'not_found';
  };

  return (
    <If when={!missing()}>
      <Section title={t('appDetails.theme.title')}>
        <If when={failed()}>
          {(error) => (
            <RetryNote
              title={t('me.appearance.readFailed')}
              description={errorText(error())}
              onRetry={() => void read()}
            />
          )}
        </If>
        <List>
          <ListItem
            icon={IconPalette}
            title={t('me.appearance.theme')}
            value={summary()}
            disabled={own() === null}
            onPress={() => open.set(true)}
          />
        </List>
        <Sheet
          open={open()}
          onOpenChange={(next) => open.set(next)}
          title={t('appDetails.theme.sheet', { name: props.app.name })}
          description={t('appDetails.theme.description')}
        >
          <If when={own()} else={<Skeleton lines={4} />}>
            {(now) => (
              <Stack gap="xl" align="stretch">
                <Section title={t('me.appearance.theme')}>
                  <If when={now().chosenTheme?.valid === false}>
                    <Text size="sm" tone="muted">
                      {t('appDetails.theme.invalid', {
                        name: now().chosenTheme?.name ?? '',
                      })}
                    </Text>
                  </If>
                  <SwatchList
                    options={themes()}
                    chosen={now().chosenTheme?.id ?? FOLLOW}
                    disabled={saving()}
                    onPick={(theme) => void save({ theme: theme || null })}
                  />
                </Section>
                <Section
                  title={t('me.appearance.accent')}
                  description={t('appDetails.theme.accentDescription')}
                >
                  <If
                    when={
                      now().chosenAccent !== '' &&
                      now().chosenAccent !== now().accent
                    }
                  >
                    <Text size="sm" tone="muted">
                      {t('appDetails.theme.accentNotDrawn', {
                        accent: accentName(now().chosenAccent),
                        theme: now().theme?.name ?? '',
                      })}
                    </Text>
                  </If>
                  <SwatchList
                    options={accents()}
                    chosen={now().chosenAccent}
                    disabled={saving()}
                    onPick={(accent) => void save({ accent: accent || null })}
                  />
                </Section>
                <If
                  when={now().chosenTheme !== null || now().chosenAccent !== ''}
                >
                  <Button
                    label={t('appDetails.theme.reset')}
                    disabled={saving()}
                    onPress={() => void save('reset')}
                  />
                </If>
              </Stack>
            )}
          </If>
        </Sheet>
      </Section>
    </If>
  );
}
