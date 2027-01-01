/**
 * The pinned Apps, and the Apps they name (for their icons, and for pinning
 * one): one state for the sidebar and the Desk, so a change made in one shows
 * in the other at once. From the public API the CLI uses (`hatch pin`).
 */
import { signal, untracked } from 'nsh';
import type { AppSummary } from '../core/apps';
import { shownPins } from '../core/desk';
import type { DeskChange, PinnedApp } from '../core/desk';
import { UiError, isCancelled } from '../core/errors';
import type { Instance } from '../core/instance';
import { oneAtATime } from '../core/promises';
import { createEditedList } from './edited-list';
import { createIcons } from './icons';

export type PinsState = ReturnType<typeof createPins>;

export function createPins(instance: Instance) {
  /** The pins, with those of archived Apps: they keep their place. */
  const allPins = createEditedList<PinnedApp>({
    read: () => instance.listPins(),
    move: (_id, _side, _other, order) => instance.reorderPins(order),
  });
  /** The pins that show; `null` until they are read. */
  const pins = () => (allPins.loaded() ? shownPins(allPins.items()) : null);
  const apps = signal<AppSummary[]>([]);
  /** Whether the Apps were read: until then none can be pinned. */
  const appsRead = signal(false);
  const appsFailed = signal<unknown>(null);
  const iconReader = createIcons(instance);
  /** Whether something shows Apps that are not pinned. */
  let everyIcon = false;
  /** Whether the pins were read, or are being read. */
  let started = false;
  let disposed = false;

  const readIcons = () => {
    if (disposed) return;
    const pinned = new Set(untracked(pins)?.map((pin) => pin.appId));
    iconReader.read(
      untracked(apps).filter((app) => everyIcon || pinned.has(app.id)),
    );
  };

  const readPins = () => {
    started = true;
    return allPins.read().then(() => {
      if (!untracked(allPins.loaded)) started = false;
      readIcons();
    });
  };

  const readApps = oneAtATime(() =>
    instance
      .listApps()
      .then((list) => {
        if (disposed) return;
        apps.set(list);
        appsRead.set(true);
        appsFailed.set(null);
        readIcons();
      })
      // The pins show their monograms without the list.
      .catch((error) => {
        if (!disposed && !isCancelled(error)) appsFailed.set(error);
      }),
  );

  /** Reads the Apps when a pin that shows names one not read yet: it has no
   * icon else. */
  const readNamed = async () => {
    const known = new Set(untracked(apps).map((app) => app.id));
    if (!disposed && untracked(pins)?.some((entry) => !known.has(entry.appId)))
      await readApps();
  };

  const pin = (appId: string, again: boolean) =>
    allPins.change(() => instance.pinApp(appId, { again }), {
      answered: (list, made) => [
        ...list.filter((entry) => entry.id !== made.id),
        made,
      ],
    });

  return {
    pins,
    pinsFailed: allPins.failed,
    apps,
    appsRead,
    appsFailed,
    icons: iconReader.icons,
    readPins,
    readApps,

    /** Reads the pins, and their icons, unless something did. */
    async start() {
      if (started) return;
      await readPins();
      await readNamed();
    },

    /** Reads the icons of all Apps from now on, not only of the pinned. */
    readEveryIcon() {
      everyIcon = true;
      readIcons();
    },

    /** Reads the Apps and the pins again, to pin one. */
    readToPin: () => Promise.all([readApps(), readPins()]),

    /** Pins the App at its home, unless it is pinned. */
    pin: (appId: string) => pin(appId, false),

    /** Pins the App once more, to give the pin a name or a page of its own;
     * answers the pin. */
    pinAgain: (appId: string) => pin(appId, true),

    /** Changes a pin's name, the page it opens (`''` its App's home), or
     * both. */
    updatePin: (id: string, values: { label?: string; route?: string }) =>
      allPins.change(() => instance.updatePin(id, values), {
        answered: (list, saved) =>
          list.map((entry) => (entry.id === id ? saved : entry)),
      }),

    /** Moves a pin one place back (-1) or on (1) among those that show. */
    movePin(id: string, by: -1 | 1): Promise<void> {
      const list = untracked(pins) ?? [];
      const other = list[list.findIndex((entry) => entry.id === id) + by];
      return other
        ? allPins.place(id, by < 0 ? 'before' : 'after', other.id)
        : Promise.resolve();
    },

    /** Moves a pin just before or after another. */
    placePin: allPins.place,

    /** Removes a pin; one that is gone already is as wanted. */
    unpin: (id: string) =>
      allPins.change(
        () =>
          instance.unpin(id).catch((error: unknown) => {
            if (!(error instanceof UiError && error.code === 'not_found'))
              throw error;
          }),
        { shown: (list) => list.filter((entry) => entry.id !== id) },
      ),

    /** Reads again what changed elsewhere, as the platform's events say. */
    changed(what: DeskChange) {
      if (what === 'dashboards') return;
      const read = readPins();
      void (what === 'pins' ? read.then(readNamed) : readApps());
    },

    /** Signed out, or another user or instance. */
    dispose() {
      disposed = true;
      allPins.dispose();
      iconReader.dispose();
    },
  };
}
