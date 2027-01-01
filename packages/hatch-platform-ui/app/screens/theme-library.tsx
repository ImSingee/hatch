/** The themes everyone on the instance shares: picking one is the user's own
 * choice, making, editing and deleting one changes it for all. */
import { untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Button,
  Icon,
  IconCheck,
  IconCopy,
  IconPencil,
  IconPlus,
  IconTrash,
  List,
  ListItem,
  Menu,
  Row,
  Toast,
  signal,
} from '@hatch/ui';
import type { MenuEntry } from '@hatch/ui';
import type { ThemeChoice } from '../core/account';
import { UiError } from '../core/errors';
import type { ThemeDocument } from '../core/theme-document';
import type { Ctx } from './context';
import { DeskModeContext } from './desk-mode';
import { ThemeOptions } from './desk/theme-options';
import { OnDesk } from './OnDesk';
import { ReadPart } from './ReadPart';
import { createRead } from './read';
import { ThemeEditor } from './theme-editor';
import type { ThemeDraft } from './theme-editor';
import { themeOption } from './theme-parts';
import { followThemes } from './theme-state';
import type { ThemeState } from './theme-state';
import { ThemePicture } from './ThemePicture';
import { createRowWork } from './work';

/** A copy to make a theme of; names are unique, whatever their case, so it
 * takes the first free one. */
function copyOf(
  theme: ThemeChoice & { document: ThemeDocument },
  themes: readonly ThemeChoice[],
): ThemeDocument {
  const taken = new Set(themes.map((one) => one.name.toLowerCase()));
  let name = t('appearance.copyName', { name: theme.name });
  for (let number = 2; taken.has(name.toLowerCase()); number++)
    name = t('appearance.copyNameNumbered', { name: theme.name, number });
  return { ...theme.document, name };
}

const editable = (
  theme: ThemeChoice | null | undefined,
): theme is ThemeChoice & { document: ThemeDocument } =>
  Boolean(theme?.document);

export function ThemeLibrary(props: {
  ctx: Ctx;
  theme: ThemeState;
  onPick: (theme: string) => void;
}) {
  const { ctx, theme } = props;
  const windows = DeskModeContext();
  const { instance } = ctx;
  const read = createRead(ctx, (stop) => instance.themes(stop));
  followThemes(ctx, read);
  const work = createRowWork();
  const draft = signal<ThemeDraft | null>(null);
  const own = () => theme.value()?.theme ?? null;

  /** The theme itself may have changed, and so may what Apps draw. */
  const changed = () => {
    ctx.host.themeChanged?.();
    ctx.appThemes.changed();
  };
  const copy = (from: ThemeChoice | null) => {
    if (editable(from))
      draft.set({
        id: null,
        document: copyOf(from, untracked(read.value) ?? []),
      });
  };
  const remove = async (one: ThemeChoice) => {
    const failed = t('appearance.deleteFailed', { name: one.name });
    if (
      !(await AlertDialog.confirm({
        title: t('appearance.deleteTitle', { name: one.name }),
        description: t('appearance.deleteBody'),
        confirmLabel: t('appearance.delete'),
        destructive: true,
      }))
    )
      return;
    await work.run(one.id, failed, async () => {
      try {
        await instance.deleteTheme(one.id);
      } catch (error) {
        if (!(error instanceof UiError && error.code === 'theme_used_by_app'))
          throw error;
        const apps = (await instance.themedApps())
          .filter((app) => app.theme === one.id)
          .map((app) => app.name);
        if (apps.length === 0) throw error;
        Toast.error(
          failed,
          t('appearance.usedByApps', { apps: apps.join(', ') }),
        );
        return;
      } finally {
        changed();
      }
    });
  };
  const actions = (one: ThemeChoice): MenuEntry[] => {
    const custom = one.source === 'custom';
    const active = own()?.id === one.id;
    return [
      ...(custom && editable(one)
        ? [
            {
              icon: IconPencil,
              label: t('appearance.edit'),
              onSelect: () => draft.set({ id: one.id, document: one.document }),
            },
          ]
        : []),
      {
        icon: IconCopy,
        label: t('appearance.duplicate'),
        disabled: !editable(one),
        onSelect: () => copy(one),
      },
      ...(custom
        ? [
            {
              icon: IconTrash,
              label: active
                ? t('appearance.deleteActive')
                : t('appearance.delete'),
              destructive: true,
              disabled: active,
              onSelect: () => void remove(one),
            },
          ]
        : []),
    ];
  };

  return (
    <>
      <ReadPart
        title={t('appearance.theme')}
        description={t('appearance.themeDescription')}
        actions={
          <Button
            label={t('appearance.new')}
            icon={IconPlus}
            size={windows() ? undefined : 'sm'}
            disabled={read.value() === null || !editable(own())}
            onPress={() => copy(untracked(own))}
          />
        }
        read={read}
        failedTitle={t('appearance.themesFailed')}
      >
        {(themes) => (
          <OnDesk
            desk={() => (
              <ThemeOptions
                label={t('appearance.theme')}
                cards={themes().map((one) => ({ key: one.id, theme: one }))}
                chosen={own()?.id ?? ''}
                disabled={theme.saving()}
                onChoose={props.onPick}
                more={(card) => (
                  <Menu
                    label={t('appearance.actions', {
                      name: card().theme.name,
                    })}
                    items={actions(card().theme)}
                  />
                )}
              />
            )}
            else={() => (
              <List
                items={themes()}
                getKey={(one) => one.id}
                renderItem={(one) => (
                  <ListItem
                    title={one().name}
                    description={themeOption(one()).description}
                    disabled={work.busy(one().id)}
                    control={
                      <Row gap="sm" align="center">
                        {own()?.id === one().id ? (
                          <Icon
                            icon={IconCheck}
                            tone="accent"
                            label={t('me.chosen')}
                          />
                        ) : null}
                        {one().document ? (
                          <ThemePicture
                            size="sm"
                            document={one().document as ThemeDocument}
                          />
                        ) : null}
                        <Menu
                          label={t('appearance.actions', { name: one().name })}
                          items={actions(one())}
                        />
                      </Row>
                    }
                    chevron={false}
                    menu={actions(one())}
                    // One that needs fixing cannot be picked, but edited.
                    onPress={
                      one().valid && !theme.saving()
                        ? () => props.onPick(one().id)
                        : undefined
                    }
                  />
                )}
              />
            )}
          />
        )}
      </ReadPart>
      <ThemeEditor
        ctx={ctx}
        draft={draft()}
        themes={read.value() ?? []}
        used={draft()?.id != null && draft()?.id === own()?.id}
        onClose={() => draft.set(null)}
        onSaved={() => {
          draft.set(null);
          changed();
        }}
      />
    </>
  );
}
