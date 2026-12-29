/**
 * Something the user edits and then saves: what they typed until it is saved,
 * and what became of saving it (`SaveLine` shows both). A read that answers
 * meanwhile does not take their words away. In a browser it asks before the
 * page goes with an edit not saved yet. Made while the page is.
 */
import { cleanup, signal, untracked } from 'nsh';
import { Toast } from '@hatch/ui';
import { errorText } from './context';
import type { Ctx } from './context';

export type Setting<T> = {
  /** What the field shows: the user's own, else what is saved; `null` until
   * that is read. */
  value: () => T | null;
  edit: (value: T) => void;
  /** It differs from what is saved. */
  changed: () => boolean;
  saving: () => boolean;
  /** Just saved, and not edited since. */
  saved: () => boolean;
  /** Why it could not be saved, until it is edited or saved again. */
  failed: () => unknown;
  save: () => Promise<void>;
};

export function createSetting<T>(
  ctx: Pick<Ctx, 'holdsUnsaved'>,
  options: {
    /** What the instance has; `null` until it is read. */
    saved: () => T | null;
    /** Saves it; `saved` answers it once this resolves. */
    save: (value: T) => Promise<void>;
    /** For a failure the user has left the page of. */
    failedTitle: () => string;
    same?: (one: T, other: T) => boolean;
  },
): Setting<T> {
  const same = options.same ?? Object.is;
  /** Boxed: the value itself may be `null`. */
  const edited = signal<{ value: T } | null>(null);
  const saving = signal(false);
  const saved = signal(false);
  const failed = signal<unknown>(null);
  let left = false;
  cleanup(() => {
    left = true;
  });
  const value = () => {
    const own = edited();
    return own ? own.value : options.saved();
  };
  const changed = () => {
    const own = edited();
    const kept = options.saved();
    return own !== null && kept !== null && !same(own.value, kept);
  };
  ctx.holdsUnsaved(changed);
  return {
    value,
    edit(next) {
      edited.set({ value: next });
      saved.set(false);
      failed.set(null);
    },
    changed,
    saving,
    saved,
    failed,
    async save() {
      const own = untracked(edited);
      if (!own || untracked(saving) || !untracked(changed)) return;
      saving.set(true);
      saved.set(false);
      failed.set(null);
      try {
        await options.save(own.value);
        // Edited while it was saved: that is not saved yet.
        if (untracked(edited) === own) {
          edited.set(null);
          saved.set(true);
        }
      } catch (error) {
        if (left) Toast.error(options.failedTitle(), errorText(error));
        else failed.set(error);
      } finally {
        saving.set(false);
      }
    },
  };
}
