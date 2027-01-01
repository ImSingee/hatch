/** Makes a theme, or changes one for everyone who uses it. The instance checks
 * it on Save, and what it finds shows at the fields. */
import { View, effect, untracked } from 'nsh';
import type { JSX, ViewRef } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Button,
  Card,
  Dialog,
  Each,
  Grid,
  If,
  NumberField,
  RadioGroup,
  Select,
  Stack,
  Text,
  TextField,
  signal,
} from '@hatch/ui';
import type { ThemeChoice } from '../core/account';
import { UiError } from '../core/errors';
import type { UiErrorCode } from '../core/errors';
import {
  MAX_THEME_NAME,
  MAX_THEME_RADIUS,
  THEME_COLORS,
} from '../core/theme-document';
import type {
  ThemeAppearance,
  ThemeDocument,
  ThemeFont,
  ThemeProblem,
} from '../core/theme-document';
import { ColorField } from './ColorField';
import { errorText } from './context';
import type { Ctx } from './context';
import { Choice } from './desk/Choice';
import { DeskModeContext } from './desk-mode';
import { Words } from './desk/parts';
import { OnDesk } from './OnDesk';
import { ThemePicture } from './ThemePicture';
import { colorName, problemText } from './theme-words';

/** What the editor opens with; `id: null`: a new theme. */
export type ThemeDraft = { id: string | null; document: ThemeDocument };

/** The theme whose colours an appearance starts from. */
const PRESET: Record<ThemeAppearance, string> = {
  light: 'desk',
  dark: 'desk-dark',
};
/** The face of the device; the others are the ones Hatch brings. */
const SYSTEM_FONT = 'system';

/** Why the theme was not saved. It comes at the end of a long form, so it is
 * brought into view, once: the user goes on from there. */
function Rejected(props: { children: JSX.Element }) {
  const note = signal<ViewRef | null>(null);
  const shown = signal(false);
  return (
    <View
      ref={(ref) => note.set(ref)}
      role="alert"
      onLayout={() => {
        if (shown()) return;
        shown.set(true);
        note()?.reveal({ vertical: 'nearest', animated: false });
      }}
    >
      <Card padding="md">
        <Stack gap="xs" align="stretch">
          <Text weight="strong" tone="danger">
            {t('appearance.editor.rejected')}
          </Text>
          {props.children}
        </Stack>
      </Card>
    </View>
  );
}

export function ThemeEditor(props: {
  ctx: Ctx;
  /** `null`: closed. */
  draft: ThemeDraft | null;
  /** The library: Hatch's own themes hold the colours to start from and name
   * the fonts it brings. */
  themes: readonly ThemeChoice[];
  /** The user draws this theme, with their accent over it. */
  used: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const windows = DeskModeContext();
  const { instance } = props.ctx;
  /** What was opened: it stays while the window closes. */
  const opened = signal<ThemeDraft | null>(null);
  const edited = signal<ThemeDocument | null>(null);
  const problems = signal<readonly ThemeProblem[]>([]);
  const failed = signal<unknown>(null);
  const saving = signal(false);
  effect(() => {
    const { draft } = props;
    if (!draft) return;
    untracked(() => {
      opened.set(draft);
      edited.set(null);
      problems.set([]);
      failed.set(null);
    });
  });
  const refused = (code: UiErrorCode) => {
    const error = failed();
    return error instanceof UiError && error.code === code;
  };
  const nameTaken = () => refused('theme_name_taken');
  const change = (part: Partial<ThemeDocument>, ...paths: string[]) => {
    const now = untracked(edited) ?? untracked(opened)?.document;
    if (!now) return;
    edited.set({ ...now, ...part });
    problems.set(
      untracked(problems).filter((problem) => !paths.includes(problem.path)),
    );
    // A name that is taken stays so, whatever else changes.
    if (paths.includes('name') || !untracked(nameTaken)) failed.set(null);
  };
  const wrong = (path: string) => {
    const problem = problems().find((one) => one.path === path);
    return problem ? problemText(problem) : undefined;
  };
  const presetOf = (appearance: ThemeAppearance) =>
    props.themes.find((theme) => theme.id === PRESET[appearance])?.document;
  const fonts = (font: ThemeFont, now: string) =>
    [
      ...new Set([presetOf('light')?.fonts[font] ?? '', SYSTEM_FONT, now]),
    ].flatMap((value) =>
      value
        ? [
            {
              value,
              label:
                value === SYSTEM_FONT
                  ? t('appearance.editor.fontSystem')
                  : value,
            },
          ]
        : [],
    );
  const pickAppearance = (appearance: ThemeAppearance) => {
    // Colours that read on a light ground do not on a dark one.
    const colors = untracked(() => presetOf(appearance))?.colors;
    change(
      { appearance, ...(colors ? { colors } : {}) },
      'appearance',
      '',
      ...THEME_COLORS.map((color) => `colors.${color}`),
    );
  };
  const save = async () => {
    const draft = untracked(opened);
    if (!draft || untracked(saving)) return;
    const document = untracked(edited) ?? draft.document;
    saving.set(true);
    problems.set([]);
    failed.set(null);
    try {
      const found = await instance.checkTheme(
        document,
        untracked(() => props.used),
      );
      if (found.length > 0) {
        problems.set(found);
        return;
      }
      if (draft.id === null) await instance.createTheme(document);
      else await instance.updateTheme(draft.id, document);
      props.onSaved();
    } catch (error) {
      // The instance draws the theme under the user's accent, though this
      // page did not know that it does: ask again what is wrong with it.
      const found =
        error instanceof UiError && error.code === 'theme_invalid'
          ? await instance.checkTheme(document, true).catch(() => [])
          : [];
      if (found.length > 0) problems.set(found);
      else failed.set(error);
    } finally {
      saving.set(false);
    }
  };

  const fields = (document: () => ThemeDocument) => {
    const name = () => (
      <TextField
        label={t('appearance.editor.name')}
        maxLength={MAX_THEME_NAME}
        value={document().name}
        onChange={(value) => change({ name: value }, 'name')}
        error={nameTaken() ? errorText(failed()) : wrong('name')}
      />
    );
    const colors = () => (
      <Each of={THEME_COLORS}>
        {(color) => (
          <ColorField
            label={colorName(color())}
            value={document().colors[color()]}
            onChange={(value) =>
              change(
                {
                  colors: { ...untracked(document).colors, [color()]: value },
                },
                `colors.${color()}`,
              )
            }
            error={wrong(`colors.${color()}`)}
          />
        )}
      </Each>
    );
    const shape = () => (
      <>
        <NumberField
          label={t('appearance.editor.radius')}
          unit={windows() ? 'px' : t('appearance.editor.radiusUnit')}
          min={0}
          max={MAX_THEME_RADIUS}
          value={document().radius}
          onChange={(radius) => change({ radius }, 'radius')}
          error={wrong('radius')}
        />
        <Select
          label={t('appearance.editor.fontSans')}
          options={fonts('sans', document().fonts.sans)}
          value={document().fonts.sans}
          onChange={(sans) =>
            sans &&
            change(
              { fonts: { ...untracked(document).fonts, sans } },
              'fonts.sans',
            )
          }
          error={wrong('fonts.sans')}
        />
        <Select
          label={t('appearance.editor.fontMono')}
          options={fonts('mono', document().fonts.mono)}
          value={document().fonts.mono}
          onChange={(mono) =>
            mono &&
            change(
              { fonts: { ...untracked(document).fonts, mono } },
              'fonts.mono',
            )
          }
          error={wrong('fonts.mono')}
        />
      </>
    );
    const appearances = () =>
      [
        { value: 'light', label: t('appearance.light') },
        { value: 'dark', label: t('appearance.dark') },
      ] as const;
    return (
      <Stack gap={windows() ? 'md' : 'lg'} align="stretch">
        <OnDesk
          desk={() => (
            <>
              <View class="flex-row items-start gap-5 self-stretch">
                <View class="min-w-0 flex-1 gap-3">
                  {name()}
                  <View class="gap-1">
                    <Choice
                      label={t('appearance.editor.appearance')}
                      options={appearances()}
                      value={document().appearance}
                      onChange={pickAppearance}
                    />
                    <Words size="xs" tone="muted">
                      {t('appearance.editor.appearanceHint')}
                    </Words>
                  </View>
                </View>
                <View class="w-22 shrink-0">
                  <ThemePicture size="md" document={document()} />
                </View>
              </View>
              <Grid columns={2} gap="md">
                {colors()}
              </Grid>
              <Grid columns={3} gap="md">
                {shape()}
              </Grid>
            </>
          )}
          else={() => (
            <>
              <ThemePicture size="lg" document={document()} />
              {name()}
              <RadioGroup
                label={t('appearance.editor.appearance')}
                description={t('appearance.editor.appearanceHint')}
                direction="row"
                options={[...appearances()]}
                value={document().appearance}
                onChange={(value) => pickAppearance(value as ThemeAppearance)}
                error={wrong('appearance')}
              />
              <Grid columns={2} gap="md">
                {colors()}
                {shape()}
              </Grid>
            </>
          )}
        />
        <If when={problems().length > 0 || failed()}>
          <Rejected>
            <Each of={problems()}>
              {(problem) => <Text size="sm">{problemText(problem())}</Text>}
            </Each>
            <If when={failed()}>
              {(error) => <Text size="sm">{errorText(error())}</Text>}
            </If>
          </Rejected>
        </If>
      </Stack>
    );
  };

  return (
    <Dialog
      open={props.draft !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      size="lg"
      // A press beside the window would lose what was changed.
      locked={edited() !== null || saving()}
      title={
        opened()?.id === null
          ? t('appearance.editor.newTitle')
          : t('appearance.editor.editTitle')
      }
      actions={
        <>
          <Button
            label={t('appearance.editor.cancel')}
            disabled={saving()}
            onPress={props.onClose}
          />
          <Button
            kind="primary"
            label={t('appearance.editor.save')}
            loading={saving()}
            onPress={() => void save()}
          />
        </>
      }
    >
      <If when={edited() ?? opened()?.document}>{fields}</If>
    </Dialog>
  );
}
