/** App icons as `data:` URLs an `Avatar` shows, read a few at a time: the
 * Apps and the Desk screens show them. */
import { signal, untracked } from 'nsh';
import type { AppSummary } from '../core/apps';
import type { Instance } from '../core/instance';

/** Icons are read this many at a time. */
const ICON_READS = 4;

export function createIcons(instance: Pick<Instance, 'appIcon'>) {
  /** By icon path; `null` once one failed. */
  const icons = signal<Readonly<Record<string, string | null>>>({});
  const queue: string[] = [];
  let readers = 0;
  let disposed = false;
  return {
    icons,
    /** Reads the icons of `list` not read yet. */
    read(list: readonly Pick<AppSummary, 'iconPath'>[]) {
      const known = untracked(icons);
      for (const app of list)
        if (
          app.iconPath &&
          !Object.hasOwn(known, app.iconPath) &&
          !queue.includes(app.iconPath)
        )
          queue.push(app.iconPath);
      while (readers < ICON_READS && queue.length > 0) {
        readers++;
        void (async () => {
          for (let path = queue.shift(); path; path = queue.shift()) {
            const icon = await instance.appIcon(path, 64).catch(() => null);
            if (disposed) return;
            icons.set({ ...untracked(icons), [path]: icon });
          }
          readers--;
        })();
      }
    },
    dispose() {
      disposed = true;
      queue.length = 0;
    },
  };
}
