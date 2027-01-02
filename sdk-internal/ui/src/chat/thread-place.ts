import { context } from 'nsh';

/** Where a reader of a `ChatThread` is: the message at its top, and how far
 * into it. */
export type ThreadPlace = { key: string; offset: number };

/**
 * Where a shell UI keeps that (`@hatch/ui/surfaces`), for a thread it builds
 * again around the same messages, as on a display that folds: it opens there
 * instead of at the newest message. `null` while the reader is at the end.
 * Never set in an App.
 */
export const ThreadPlaceContext = context<{ place: ThreadPlace | null } | null>(
  null,
);
