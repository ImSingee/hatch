/** Promise helpers for loads the screens share. */

/** `load`, run once at a time, and never older than the call: a call
 * while it runs gets a run that starts once it ends (calls meanwhile share
 * that one), so what changed before the call is in its answer. */
export function oneAtATime<T>(load: () => Promise<T>): () => Promise<T> {
  let running: Promise<T> | null = null;
  let next: Promise<T> | null = null;
  const start = () => {
    const run: Promise<T> = load().finally(() => {
      if (running === run) running = null;
    });
    running = run;
    return run;
  };
  return () => {
    if (!running) return start();
    next ??= running
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => {
        next = null;
        return start();
      });
    return next;
  };
}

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
