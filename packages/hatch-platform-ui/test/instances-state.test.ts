/**
 * The instance picker's list against a host whose answers the test holds:
 * the orderings an NSH test cannot reach, since each of its steps waits
 * until the app is quiet. The newest list read decides what shows; while
 * the host switches to an instance the others wait and that one cannot be
 * removed; an instance being removed cannot be chosen, until its own
 * removal answers.
 */
import { describe, expect, it, vi } from 'vitest';
import type { HostInstances } from '../app/host/api';
import type {
  InstancesListResponse,
  InstancesSelectResponse,
  SavedInstance,
} from '../app/host/contract';
import { createInstanceList } from '../app/screens/instances-state';

vi.mock('nsh', () => ({
  signal<T>(initial: T) {
    let value = initial;
    const read = () => value;
    read.set = (next: T) => {
      value = next;
    };
    return read;
  },
}));

const A = 'https://a.example.test';
const B = 'https://b.example.test';
const C = 'https://c.example.test';
const AVERY = { id: 'u1', name: 'Avery Example', email: 'avery@example.test' };

type Held<T> = { promise: Promise<T>; answer: (value: T) => void };

function held<T>(): Held<T> {
  let answer: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    answer = resolve;
  });
  return { promise, answer };
}

/** A saved instance signed in as Avery. */
const signedIn = (origin: string): SavedInstance => ({
  origin,
  user: AVERY,
  expired: false,
});

const listOf = (...origins: string[]): InstancesListResponse => ({
  instances: origins.map(signedIn),
  current: origins[0] ?? null,
});

/** A host whose `list`, `select` and `remove` answers wait for the test. */
function host() {
  const lists: Held<InstancesListResponse>[] = [];
  const selects: { origin: string; held: Held<InstancesSelectResponse> }[] = [];
  const removals: { origin: string; held: Held<boolean> }[] = [];
  const instances = {
    list: () => {
      const read = held<InstancesListResponse>();
      lists.push(read);
      return read.promise;
    },
    select: (origin: string) => {
      const answer = held<InstancesSelectResponse>();
      selects.push({ origin, held: answer });
      return answer.promise;
    },
    remove: (origin: string) => {
      const answer = held<boolean>();
      removals.push({ origin, held: answer });
      return answer.promise;
    },
  } as unknown as HostInstances;
  return { instances, lists, selects, removals };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the instance list', () => {
  it('shows the newest list when an older read answers last', async () => {
    const { instances, lists } = host();
    const list = createInstanceList(instances);
    const older = list.load();
    const newer = list.load();
    lists[1].answer(listOf(A));
    expect(await newer).toEqual(listOf(A));
    // From before a removal: it would bring the removed instance back.
    lists[0].answer(listOf(A, B));
    expect(await older).toBeNull();
    expect(list.saved()).toEqual(listOf(A));
  });

  it('keeps the newest read failure over a list an older read brings', async () => {
    const { instances, lists } = host();
    const list = createInstanceList(instances);
    const older = list.load();
    const newer = list.load();
    lists[1].answer(Promise.reject(new Error('busy')) as never);
    await newer;
    expect(list.failed()).toEqual(new Error('busy'));
    // Newer than what shows, but older than the read that failed: it shows,
    // under the card that says the list may be out of date.
    lists[0].answer(listOf(A, B));
    await older;
    expect(list.saved()).toEqual(listOf(A, B));
    expect(list.failed()).toEqual(new Error('busy'));
    // Reading again clears the card.
    const again = list.load();
    expect(list.failed()).toBeNull();
    lists[2].answer(listOf(A));
    await again;
  });

  it('keeps the others waiting while it switches, and the one it switches to', async () => {
    const { instances, selects, removals } = host();
    const list = createInstanceList(instances);
    const switched = list.select(signedIn(A));
    expect(selects.map((call) => call.origin)).toEqual([A]);
    expect(list.waits(B)).toBe(true);
    expect(list.waits(A)).toBe(false);
    expect(list.removable(A)).toBe(false);
    expect(list.removable(B)).toBe(true);
    // Neither another switch nor removing it reaches the host meanwhile.
    expect(await list.select(signedIn(B))).toEqual({
      kind: 'busy',
    });
    expect(await list.remove(A)).toEqual({ kind: 'busy' });
    expect(selects).toHaveLength(1);
    expect(removals).toEqual([]);
    // A host that keeps this engine beneath the instance: the list works
    // again.
    selects[0].held.answer({ selected: true });
    expect(await switched).toEqual({ kind: 'switched' });
    expect(list.waits(B)).toBe(false);
    expect(list.removable(A)).toBe(true);
    void list.select(signedIn(A));
    expect(selects).toHaveLength(2);
  });

  it('keeps each instance being removed from being chosen until its own removal answers', async () => {
    const { instances, lists, selects, removals } = host();
    const list = createInstanceList(instances);
    const first = list.remove(B);
    const second = list.remove(C);
    expect(removals.map((call) => call.origin)).toEqual([B, C]);
    expect(list.waits(B)).toBe(true);
    expect(list.waits(C)).toBe(true);
    expect(list.removable(B)).toBe(false);
    expect(await list.remove(B)).toEqual({ kind: 'busy' });
    expect(removals).toHaveLength(2);
    // The first removal answering leaves the other waiting.
    removals[0].held.answer(true);
    expect(await first).toEqual({ kind: 'removed' });
    expect(list.waits(B)).toBe(false);
    expect(list.waits(C)).toBe(true);
    expect(await list.select(signedIn(C))).toEqual({
      kind: 'busy',
    });
    expect(selects).toEqual([]);
    removals[1].held.answer(true);
    expect(await second).toEqual({ kind: 'removed' });
    expect(list.waits(C)).toBe(false);
    // Each removal reads the list again.
    await settle();
    expect(lists).toHaveLength(2);
  });
});
