/**
 * The instance picker's list, beside its layout as the Apps screen's state
 * is (`apps-state.ts`): the host's list as the newest read has it, and the
 * instances the host is switching to or removing, which wait meanwhile.
 * The page (`Instances.tsx`) shows what comes of a switch or a removal:
 * toasts, the confirmation and the sign-in page.
 */
import { signal } from 'nsh';
import { isCancelled } from '../core/errors';
import { newestAnswers } from '../core/promises';
import type { HostInstances } from '../host/api';
import type { InstancesListResponse, SavedInstance } from '../host/contract';

/** What came of choosing an instance. */
export type SelectOutcome =
  /** Another switch, or this instance's removal, is under way. */
  | { kind: 'busy' }
  /** No session there, or one that ended: sign in first. */
  | { kind: 'signIn' }
  /** Switched; the host may stop this engine before this is read. */
  | { kind: 'switched' }
  /** The host answered that it did not switch. */
  | { kind: 'notSwitched'; message: string | null }
  /** The host could not be asked; nothing to say when cancelled. */
  | { kind: 'failed'; error: unknown };

/** What came of removing an instance. */
export type RemoveOutcome =
  /** It is being switched to, or removed already. */
  { kind: 'busy' } | { kind: 'removed' } | { kind: 'failed'; error: unknown };

export type InstanceList = {
  /** The host's list, once read. */
  saved: () => InstancesListResponse | null;
  /** Why the newest read failed, until the next read starts. */
  failed: () => unknown;
  /** Reads the list again: the list it applied, else `null` (a read that
   * failed, or an answer older than one already shown). */
  load: () => Promise<InstancesListResponse | null>;
  /** The instance cannot be chosen: the host is switching to another, or
   * removing it. */
  waits: (origin: string) => boolean;
  /** The instance can be removed: it is not the one the host is switching
   * to, nor removed already. */
  removable: (origin: string) => boolean;
  select: (instance: SavedInstance) => Promise<SelectOutcome>;
  /** Removes it after the user confirmed, then reads the list again. */
  remove: (origin: string) => Promise<RemoveOutcome>;
  /** The page is gone: answers that come later change nothing. */
  dispose: () => void;
};

export function createInstanceList(instances: HostInstances): InstanceList {
  const saved = signal<InstancesListResponse | null>(null);
  const failed = signal<unknown>(null);
  /** The instance the host is switching to: the others wait. */
  const switching = signal<string | null>(null);
  /** The instances the host is removing, each until its own answer. */
  const removing = signal<ReadonlySet<string>>(new Set());
  let alive = true;

  /** The host's list; an answer older than one shown is dropped, so
   * overlapping reads never bring back a removed instance. A failure
   * counts only for the newest read: the card it shows stays over a list
   * an older read brought, which may be out of date. */
  const readList = newestAnswers(() => instances.list());
  const load = async () => {
    failed.set(null);
    try {
      const list = await readList();
      if (!alive || !list) return null;
      saved.set(list);
      return list;
    } catch (error) {
      if (alive && !isCancelled(error)) failed.set(error);
      return null;
    }
  };

  const unmark = (origin: string) => {
    const next = new Set(removing());
    next.delete(origin);
    removing.set(next);
  };

  return {
    saved,
    failed,
    load,
    waits: (origin) =>
      (switching() !== null && switching() !== origin) ||
      removing().has(origin),
    removable: (origin) => switching() !== origin && !removing().has(origin),
    async select(instance) {
      const { origin } = instance;
      if (switching() !== null || removing().has(origin))
        return { kind: 'busy' };
      if (!instance.user || instance.expired) return { kind: 'signIn' };
      switching.set(origin);
      try {
        const answer = await instances.select(origin);
        if ('error' in answer) {
          if (answer.error.code === 'signed_out') return { kind: 'signIn' };
          void load();
          return { kind: 'notSwitched', message: answer.error.message };
        }
        // Switched: the host stops this engine, or keeps it beneath the
        // instance it shows, where the list must work again.
        return answer.selected
          ? { kind: 'switched' }
          : { kind: 'notSwitched', message: null };
      } catch (error) {
        return { kind: 'failed', error };
      } finally {
        switching.set(null);
      }
    },
    async remove(origin) {
      if (switching() === origin || removing().has(origin))
        return { kind: 'busy' };
      // The host signs out there first: the row waits for it.
      removing.set(new Set(removing()).add(origin));
      try {
        await instances.remove(origin);
        return { kind: 'removed' };
      } catch (error) {
        return { kind: 'failed', error };
      } finally {
        unmark(origin);
        void load();
      }
    },
    dispose() {
      alive = false;
    },
  };
}
