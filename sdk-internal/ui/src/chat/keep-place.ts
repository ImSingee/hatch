import { context } from 'nsh';

/** Makes a change that a press in a row asked for, such as opening it. A
 * thread at its end would stay there as the row grows, and take the pressed
 * line up, out of view: with this it keeps its place, and the row grows
 * down, in a thread shorter than its space too. `folds`: the change folds
 * the whole message from a button under it, so its beginning comes back into
 * view where it was above. */
export const KeepPlaceContext = context<
  (change: () => void, folds?: boolean) => void
>((change) => change());
