/** Promise helpers for loads the screens share. */

/** `load`, run once at a time, and never older than the call: a call
 * while it runs gets a run that starts once it ends (calls meanwhile share
 * that one), so what changed before the call is in its answer. */
export function oneAtATime<T>(load: () => Promise<T>): () => Promise<T> {
  /** The newest run, started or waiting: a call goes after it. */
  let last: Promise<T> | null = null;
  /** The run waiting for `last` to end, which new calls share. */
  let waiting: Promise<T> | null = null;
  return () => {
    if (waiting) return waiting;
    const before = last;
    const run: Promise<T> = before
      ? before.then(ended, ended).then(() => {
          // `last` stays this run, so no call starts beside it.
          if (waiting === run) waiting = null;
          return load();
        })
      : load();
    if (before) waiting = run;
    last = run;
    const done = () => {
      if (last === run) last = null;
    };
    run.then(done, done);
    return run;
  };
}

const ended = () => undefined;

/** Work in flight by key (an App's open, Show again or close):
 * `after(key)` resolves once all the work `track` gave for the key so far
 * has settled, however it ended, and at once when there is none. */
export function inFlight(): {
  track: (key: string, work: Promise<unknown>) => void;
  after: (key: string) => Promise<void>;
  /** Whether any work is still out. */
  busy: () => boolean;
  /** The keys whose work is still out. */
  keys: () => string[];
} {
  const pending = new Map<string, Promise<void>>();
  return {
    track(key, work) {
      // After the key's earlier work too, and out of the map before
      // `after` resolves: work run then sees it done.
      const settled: Promise<void> = Promise.all([
        pending.get(key),
        work.then(ended, ended),
      ]).then(() => {
        if (pending.get(key) === settled) pending.delete(key);
      });
      pending.set(key, settled);
    },
    after: (key) => pending.get(key) ?? Promise.resolve(),
    busy: () => pending.size > 0,
    keys: () => [...pending.keys()],
  };
}

/** Calls of `load` whose answers never go back in time: an answer counts
 * unless one from a call started after it already did, so reads that keep
 * overlapping still show each newer answer as it comes. A failure counts
 * only for the newest call; a later call answers for an earlier one. */
export function newestAnswers<T>(
  load: () => Promise<T>,
): () => Promise<T | null> {
  let started = 0;
  let shown = 0;
  return async () => {
    const ticket = ++started;
    try {
      const value = await load();
      if (ticket < shown) return null;
      shown = ticket;
      return value;
    } catch (error) {
      if (ticket !== started || ticket < shown) return null;
      throw error;
    }
  };
}

/** `load`, shared by the calls made while it runs. A later call loads
 * again, so it sees what changed since (the instance's default model,
 * which an administrator may switch or disable). */
export function sharedWhileRunning<T>(
  load: () => Promise<T>,
): () => Promise<T> {
  let running: Promise<T> | null = null;
  return () =>
    (running ??= load().finally(() => {
      running = null;
    }));
}
