/**
 * Making a dashboard, and changing its name or description: the dialogs the
 * Desk and its Dashboards page share. The instance trims what is typed and
 * keeps up to the lengths below.
 */
import { signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import { Button, Dialog, TextArea, TextField, Toast } from '@hatch/ui';
import type { DashboardSummary } from '../core/desk';
import { errorText } from './context';
import type { DeskState } from './desk-state';

/** The longest name and description the public API takes. */
const MAX_NAME = 500;
const MAX_DESCRIPTION = 4000;

type Editing =
  | { kind: 'create'; done?: (made: DashboardSummary) => void }
  | { kind: 'rename' | 'describe'; id: string };

export type DashboardDialogs = {
  /** Asks for the new dashboard's name, makes it, then calls `done`. */
  create: (done?: (made: DashboardSummary) => void) => void;
  rename: (dashboard: DashboardSummary) => void;
  describe: (dashboard: DashboardSummary) => void;
  /** The dialog itself: place it once on the page. */
  dialog: () => JSX.Element;
};

export function createDashboardDialogs(
  desk: DeskState,
  /** After a new name or description is kept. */
  changed?: (what: 'rename' | 'describe') => void,
): DashboardDialogs {
  const editing = signal<Editing | null>(null);
  const text = signal('');
  const saving = signal(false);
  const start = (next: Editing, value: string) => {
    text.set(value);
    editing.set(next);
  };
  /** What the open dialog edits; the last one while it closes, so its
   * words do not change on the way out. */
  let last: Editing['kind'] = 'create';
  const kind = () => (last = editing()?.kind ?? last);
  const ready = () => kind() === 'describe' || text().trim() !== '';

  const save = async () => {
    const now = untracked(editing);
    const value = untracked(text).trim();
    if (!now || untracked(saving) || !untracked(ready)) return;
    saving.set(true);
    try {
      if (now.kind === 'create') {
        const made = await desk.create(value);
        now.done?.(made);
      } else {
        await desk.update(
          now.id,
          now.kind === 'rename' ? { name: value } : { description: value },
        );
        changed?.(now.kind);
      }
      // Closed meanwhile, another one may be open: that one stays.
      if (untracked(editing) === now) editing.set(null);
    } catch (error) {
      Toast.error(
        now.kind === 'create'
          ? t('dashboards.createFailed')
          : now.kind === 'rename'
            ? t('dashboards.renameFailed')
            : t('dashboards.describeFailed'),
        errorText(error),
      );
    } finally {
      saving.set(false);
    }
  };

  return {
    create: (done) => start({ kind: 'create', done }, ''),
    rename: ({ id, name }) => start({ kind: 'rename', id }, name),
    describe: ({ id, description }) =>
      start({ kind: 'describe', id }, description ?? ''),
    dialog: () => (
      <Dialog
        open={editing() !== null}
        onOpenChange={(open) => {
          if (!open) editing.set(null);
        }}
        title={
          kind() === 'create'
            ? t('dashboards.new')
            : kind() === 'rename'
              ? t('dashboards.renameTitle')
              : t('dashboards.describe')
        }
        // The dialog closes itself, so this is its only action.
        actions={
          <Button
            label={
              kind() === 'create'
                ? t('dashboards.create')
                : t('dashboards.save')
            }
            kind="primary"
            loading={saving()}
            disabled={!ready()}
            onPress={() => void save()}
          />
        }
      >
        {kind() === 'describe' ? (
          <TextArea
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- a dialog's first field
            autoFocus
            label={t('dashboards.descriptionLabel')}
            placeholder={t('dashboards.descriptionPlaceholder')}
            value={text()}
            onChange={(value) => text.set(value)}
            maxLength={MAX_DESCRIPTION}
          />
        ) : (
          <TextField
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- a dialog's first field
            autoFocus
            label={t('dashboards.nameLabel')}
            value={text()}
            onChange={(value) => text.set(value)}
            onSubmit={() => void save()}
            maxLength={MAX_NAME}
          />
        )}
      </Dialog>
    ),
  };
}
