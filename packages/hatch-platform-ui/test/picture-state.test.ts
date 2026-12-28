/**
 * A picture of the instance, whose answers the test holds: the one shown is
 * the one the page names last, however late another's answer comes.
 */
import { expect, it, vi } from 'vitest';
import { createPicture } from '../app/screens/picture-state';

const effects: (() => void)[] = [];
vi.mock('nsh', () => ({
  signal<T>(initial: T) {
    let value = initial;
    const read = () => value;
    read.set = (next: T) => {
      value = next;
    };
    return read;
  },
  untracked: <T>(read: () => T) => read(),
  cleanup: () => undefined,
  effect(run: () => void) {
    effects.push(run);
    run();
  },
}));

it('keeps the picture whose path is back before the answer for another came', async () => {
  let path = '/a';
  const answers = new Map<string, (image: string) => void>();
  const load = vi.fn<(at: string) => Promise<string | null>>(
    (at) => new Promise<string | null>((resolve) => answers.set(at, resolve)),
  );
  const picture = createPicture(() => path, load);
  const go = (to: string) => {
    path = to;
    for (const run of effects) run();
  };
  const answer = async (at: string) => {
    answers.get(at)!(`data:${at}`);
    await new Promise((resolve) => setTimeout(resolve));
  };
  await answer('/a');
  expect(picture()).toBe('data:/a');
  go('/b');
  go('/a');
  await answer('/b');
  expect(picture()).toBe('data:/a');
  // It was not taken for one that is read already.
  go('/b');
  await answer('/b');
  expect(picture()).toBe('data:/b');
  expect(load.mock.calls.map(([at]) => at)).toEqual(['/a', '/b', '/b']);
});
