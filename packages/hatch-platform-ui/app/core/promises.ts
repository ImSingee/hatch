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

/** Calls of `load` of which only the newest counts: a call that a later
 * one started after answers `null`, and its failure is dropped, since what
 * it read may be older than the later call's answer. */
export function newestOnly<T>(load: () => Promise<T>): () => Promise<T | null> {
  let latest = 0;
  return async () => {
    const ticket = ++latest;
    try {
      const value = await load();
      return ticket === latest ? value : null;
    } catch (error) {
      if (ticket !== latest) return null;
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
