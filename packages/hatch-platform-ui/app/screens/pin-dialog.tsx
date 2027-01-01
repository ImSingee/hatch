/**
 * Changing a pin: its name, and the page of its App it opens (`hatch pin
 * update`). An App can have several pins, each a page of its own.
 */
import { signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import { Button, Dialog, Stack, Text, TextField, Toast } from '@hatch/ui';
import { pinRoute } from '../core/desk';
import type { PinnedApp } from '../core/desk';
import { errorText } from './context';
import type { PinsState } from './pins-state';

/** The longest name the public API takes, and the longest page it keeps. */
const MAX_LABEL = 500;
const MAX_ROUTE = 512;

export function createPinDialog(state: PinsState): {
  edit: (pin: PinnedApp) => void;
  /** The dialog itself: place it once on the page. */
  dialog: () => JSX.Element;
} {
  /** The pin as it was when the dialog opened. */
  const editing = signal<PinnedApp | null>(null);
  const label = signal('');
  const route = signal('');
  const saving = signal(false);
  /** Removed elsewhere meanwhile. */
  const gone = () => {
    const pin = editing();
    const pins = state.pins();
    return (
      pin !== null &&
      pins !== null &&
      !pins.some((entry) => entry.id === pin.id)
    );
  };
  const ready = () => label().trim() !== '' && !gone();

  const save = async () => {
    const pin = untracked(editing);
    if (!pin || untracked(saving) || !untracked(ready)) return;
    const name = untracked(label).trim();
    const page = pinRoute(untracked(route));
    // Only what was changed here: the rest may have changed elsewhere.
    const values = {
      ...(name === pin.label ? {} : { label: name }),
      ...(page === pin.route ? {} : { route: page }),
    };
    saving.set(true);
    try {
      if (Object.keys(values).length > 0) await state.updatePin(pin.id, values);
      Toast.success(t('web.dock.pinUpdated'));
      // Closed meanwhile, another one may be open: that one stays.
      if (untracked(editing) === pin) editing.set(null);
    } catch (error) {
      Toast.error(t('desk.pins.editFailed'), errorText(error));
    } finally {
      saving.set(false);
    }
  };

  return {
    edit: (pin) => {
      label.set(pin.label);
      route.set(pin.route);
      editing.set(pin);
    },
    dialog: () => (
      <Dialog
        open={editing() !== null}
        onOpenChange={(open) => {
          if (!open) editing.set(null);
        }}
        title={t('web.dock.editPin')}
        actions={
          <Button
            label={t('web.common.save')}
            kind="primary"
            loading={saving()}
            disabled={!ready()}
            onPress={() => void save()}
          />
        }
      >
        {gone() ? (
          <Text>{t('web.dock.pinGone')}</Text>
        ) : (
          <Stack>
            <TextField
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- a dialog's first field
              autoFocus
              label={t('web.dock.pinName')}
              value={label()}
              onChange={(value) => label.set(value)}
              onSubmit={() => void save()}
              maxLength={MAX_LABEL}
            />
            <TextField
              label={t('web.dock.entryPoint')}
              description={t('web.dock.entryPointDescription')}
              placeholder="/settings"
              value={route()}
              onChange={(value) => route.set(value)}
              onSubmit={() => void save()}
              maxLength={MAX_ROUTE}
            />
          </Stack>
        )}
      </Dialog>
    ),
  };
}
