/** What a page's rows ask the instance for: one thing at a time per row, and a
 * failure is a toast. */
import { signal, untracked } from 'nsh';
import { Toast } from '@hatch/ui';
import { errorText, isCancelled } from './context';

export type RowWork = {
  busy: (id: string) => boolean;
  run: (
    id: string,
    failedTitle: string,
    work: () => Promise<void>,
  ) => Promise<void>;
};

export function createRowWork(): RowWork {
  const busy = signal<ReadonlySet<string>>(new Set());
  return {
    busy: (id) => busy().has(id),
    async run(id, failedTitle, work) {
      if (untracked(busy).has(id)) return;
      busy.set(new Set([...untracked(busy), id]));
      try {
        await work();
      } catch (error) {
        if (!isCancelled(error)) Toast.error(failedTitle, errorText(error));
      } finally {
        busy.set(new Set([...untracked(busy)].filter((one) => one !== id)));
      }
    },
  };
}
