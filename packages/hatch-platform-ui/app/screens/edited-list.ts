/**
 * A list of the instance's that the user changes here and that also changes
 * elsewhere, such as the dashboards and the pinned Apps. A change shows at
 * once; the instance gets the changes one after another, in the order they
 * were made; a refused one just drops out. A read that overlaps a change may
 * hold the list from before it, and is left out: the change reads the list
 * again once it is over.
 */
import { signal, untracked } from 'nsh';
import { isCancelled } from '../core/errors';
import { oneAtATime } from '../core/promises';

type Entry = { id: string };

/** The list with `id` just before or after `other`; as it is without both. */
function placed<T extends Entry>(
  list: T[],
  id: string,
  side: 'before' | 'after',
  other: string,
): T[] {
  const moved = list.find((entry) => entry.id === id);
  const rest = list.filter((entry) => entry.id !== id);
  const at = rest.findIndex((entry) => entry.id === other);
  if (!moved || at < 0) return list;
  const to = side === 'before' ? at : at + 1;
  return [...rest.slice(0, to), moved, ...rest.slice(to)];
}

const sameOrder = (a: readonly Entry[], b: readonly Entry[]) =>
  a.every((entry, at) => entry.id === b[at]?.id);

export function createEditedList<T extends Entry>(options: {
  read: () => Promise<T[]>;
  /** Stores a move: `id` went just before or after `other`, which makes
   * `order`. */
  move: (
    id: string,
    side: 'before' | 'after',
    other: string,
    order: string[],
  ) => Promise<unknown>;
}) {
  /** A change of the list, as it shows. */
  type Edit = (list: T[]) => T[];
  /** The list as the instance last said, and the changes made here that it
   * has not answered yet, in order. */
  const lists = signal<{ confirmed: T[]; edits: readonly Edit[] }>({
    confirmed: [],
    edits: [],
  });
  /** The list as it shows, with those changes made. */
  const items = (): T[] => {
    const { confirmed, edits } = lists();
    return edits.reduce((list, edit) => edit(list), confirmed);
  };
  const loading = signal(true);
  const loaded = signal(false);
  const failed = signal<unknown>(null);
  let disposed = false;

  /** Counts the start and the end of every change made here. */
  let changes = 0;
  /** The last change, over or not: the next one waits for it. */
  let changing: Promise<unknown> = Promise.resolve();

  /** Puts in what the instance said. */
  const confirm = (edit: Edit) => {
    const { confirmed, edits } = untracked(lists);
    lists.set({ confirmed: edit(confirmed), edits });
  };

  const read = oneAtATime(() => {
    const before = changes;
    return options
      .read()
      .then((list) => {
        if (disposed || before !== changes) return;
        if (untracked(lists).edits.length > 0) return;
        confirm(() => list);
        loaded.set(true);
        failed.set(null);
      })
      .catch((error) => {
        if (!disposed && !isCancelled(error)) failed.set(error);
      })
      .finally(() => loading.set(false));
  });

  /** Makes a change. `run` asks the instance, with the list as it said it is
   * by then; `shown` makes the change on the list until the answer, and
   * `answered` puts the answer in (else `shown` stays). */
  const change = <A>(
    run: (confirmed: T[]) => Promise<A>,
    {
      shown = (list) => list,
      answered = shown,
    }: {
      shown?: Edit;
      answered?: (list: T[], value: A) => T[];
    },
  ): Promise<A> => {
    // An edit of its own, to be told from another of the same kind.
    const edit: Edit = (list) => shown(list);
    const { confirmed, edits } = untracked(lists);
    changes += 1;
    lists.set({ confirmed, edits: [...edits, edit] });
    const over = (said: Edit) => {
      const now = untracked(lists);
      changes += 1;
      if (disposed) return;
      // At once: a change is never on show twice, or not at all.
      lists.set({
        confirmed: said(now.confirmed),
        edits: now.edits.filter((entry) => entry !== edit),
      });
      void read();
    };
    const work = changing
      .then(() => run(untracked(lists).confirmed))
      .then(
        (value) => {
          over((list) => answered(list, value));
          return value;
        },
        (error) => {
          over((list) => list);
          throw error;
        },
      );
    changing = work.catch(() => undefined);
    return work;
  };

  return {
    items,
    /** Until the first read is over. */
    loading,
    /** Whether the list was read. */
    loaded,
    /** Why the last read failed. */
    failed,
    read,
    change,
    confirm,
    /** The list as the instance last said. */
    confirmed: () => lists().confirmed,
    /** Tells whether a change started or ended since. */
    changes: () => changes,

    /** Moves an entry beside the one the user saw there: nowhere, if that one
     * is gone by the time the instance is asked. */
    async place(
      id: string,
      side: 'before' | 'after',
      other: string,
    ): Promise<void> {
      const shown: Edit = (now) => placed(now, id, side, other);
      if (untracked(() => sameOrder(shown(items()), items()))) return;
      await change(
        async (confirmed) => {
          const order = shown(confirmed);
          if (!sameOrder(order, confirmed))
            await options.move(
              id,
              side,
              other,
              order.map((entry) => entry.id),
            );
        },
        { shown },
      );
    },

    dispose() {
      disposed = true;
    },
  };
}
